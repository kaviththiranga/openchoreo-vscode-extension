// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Completions for OpenChoreo YAML: keys and values from the CRD schemas,
 * sections whose schema comes from another resource (parameters, environment
 * configs), names of resources from the cluster and the same file, CEL inside
 * `${…}`, and scaffolds for new documents.
 */
import { CompletionItem, CompletionItemKind, InsertTextFormat, MarkupKind, Position, TextEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { JsonSchema, CrdSchemaMap } from '../schemas/schemaLoader';
import { OPENCHOREO_CRD_KINDS } from '../validation/crdDetector';
import { getCelCompletions } from './cel';
import { BINDING_KINDS, conditionCompletions, EXPRESSION_PATH } from './authzConditions';
import { dynamicContext, type CompletionData, type Context, type ResourceSchemaCache } from './context';
import { readCursor, type Cursor } from './cursor';
import { nodeAt, normalize, type Node, type Schema } from './schemaWalk';

export type { ResourceDetails } from './schemaWalk';
export type { CompletionData, ResourceSchemaCache } from './context';

const API_VERSION = 'openchoreo.dev/v1alpha1';

/** Common labels and annotations offered as keys in metadata.labels / metadata.annotations. */
const COMMON_KEYS: Record<'labels' | 'annotations', Array<{ key: string; doc: string }>> = {
  labels: [
    { key: 'openchoreo.dev/name', doc: 'The resource name, as OpenChoreo samples label it.' },
    { key: 'openchoreo.dev/project', doc: 'The project the resource belongs to.' },
    { key: 'openchoreo.dev/component', doc: 'The component the resource belongs to.' },
    { key: 'openchoreo.dev/environment', doc: 'The environment the resource belongs to.' },
    { key: 'app.kubernetes.io/name', doc: 'Kubernetes recommended label: the application name.' },
    { key: 'app.kubernetes.io/part-of', doc: 'Kubernetes recommended label: the higher-level application.' },
    { key: 'app.kubernetes.io/managed-by', doc: 'Kubernetes recommended label: the tool managing the resource.' },
  ],
  annotations: [
    { key: 'openchoreo.dev/display-name', doc: 'The name shown in the portal and the sidebar.' },
    { key: 'openchoreo.dev/description', doc: 'A description shown in the portal.' },
  ],
};

export function getCompletionItems(
  document: TextDocument,
  position: Position,
  schema: JsonSchema | null,
  resourceNames: Record<string, string[]> = {},
  crdKind?: string,
  resourceSchemas: ResourceSchemaCache = {},
  data: CompletionData = {},
): CompletionItem[] {
  const text = document.getText();
  const lines = text.split('\n');

  // Inside a ${...} CEL expression (which may span lines).
  const cel = getCelCompletions(document, document.offsetAt(position), crdKind);
  if (cel) return cel;

  const cursor = readCursor(lines, position.line, position.character);
  const range = { start: Position.create(position.line, cursor.start), end: position };
  const edit = (newText: string) => TextEdit.replace(range, newText);

  // A new document: scaffolds, or apiVersion / kind to start one.
  if (!/^\s*(apiVersion|kind)\s*:/m.test(text)) {
    return cursor.mode === 'key' && cursor.path.length === 0 ? [...scaffolds(data.schemas, edit), ...bootstrap(text, edit)] : [];
  }
  if (cursor.mode === 'value' && cursor.path.length === 1) {
    if (cursor.key === 'kind') return OPENCHOREO_CRD_KINDS.map((k) => ({ label: k, kind: CompletionItemKind.EnumMember, detail: 'OpenChoreo kind', textEdit: edit(k) }));
    if (cursor.key === 'apiVersion') return [{ label: API_VERSION, kind: CompletionItemKind.Value, detail: 'OpenChoreo API version', textEdit: edit(API_VERSION) }];
  }
  if (!schema) return cursor.mode === 'key' && cursor.path.length === 0 ? bootstrap(text, edit) : [];

  const ctx = dynamicContext(document, position, crdKind ?? '', resourceNames, resourceSchemas, data);
  const root: Node = { schema: schema as Schema, root: schema as Schema };

  if (cursor.mode === 'key') {
    if (cursor.path.length === 2 && cursor.path[0] === 'metadata' && (cursor.path[1] === 'labels' || cursor.path[1] === 'annotations')) {
      return commonKeys(cursor.path[1], cursor, edit);
    }
    const node = nodeAt(root, cursor.path, ctx.dynamic);
    if (!node) return [];
    const n = normalize(node).schema;
    // At the level of a list: start a new item.
    if (n.type === 'array' && n.items) return keyItems(normalize({ ...node, schema: n.items }), [], edit, '- ', ctx);
    return keyItems(node, cursor.siblings.map((s) => s.key), edit, '', ctx, cursor.path.length === 0);
  }

  // A role binding condition: its whole value is CEL over the actions' attributes.
  if (cursor.mode === 'value' && BINDING_KINDS.includes(ctx.kind) && EXPRESSION_PATH.test(cursor.path.join('.'))) {
    const condition = ctx.dynamic.itemAt(cursor.path.slice(0, -1));
    const actions = Array.isArray(condition?.actions) ? condition.actions.filter((a): a is string => typeof a === 'string') : [];
    return conditionCompletions(cursor.prefix, actions, ctx.names, (from, newText) =>
      TextEdit.replace({ start: Position.create(position.line, cursor.start + from), end: position }, newText));
  }

  const node = nodeAt(root, cursor.path, ctx.dynamic);
  if (cursor.mode === 'item') {
    const listed = listedItems(cursor, ctx, edit);
    if (listed.length) return listed;
    if (!node) return [];
    const n = normalize(node);
    return n.schema.properties ? keyItems(n, [], edit, '', ctx) : valueItems(n, cursor, ctx, edit);
  }
  const values = node ? valueItems(normalize(node), cursor, ctx, edit) : [];
  const scoped = scopedValues(cursor, ctx, edit);
  // Scoped names replace the schema's unscoped list of the same kind.
  if (scoped.length) return [...scoped, ...values.filter((v) => v.kind !== CompletionItemKind.Reference && !scoped.some((o) => o.label === v.label))];
  return values;
}

// ---------------------------------------------------------------------------
// Keys

type Edit = (text: string) => TextEdit;

function keyItems(node: Node, existing: string[], edit: Edit, prefix: string, ctx: Context, root = false): CompletionItem[] {
  const { schema } = normalize(node);
  const required = new Set(schema.required ?? []);
  const items: CompletionItem[] = [];
  // A resource's status is the server's: not at the document root, nor at a template's top level.
  const resource = root || (!!schema.properties?.apiVersion && !!schema.properties?.kind);
  for (const [key, prop] of Object.entries(schema.properties ?? {})) {
    if (existing.includes(key)) continue;
    if (resource && key === 'status') continue;
    const p = normalize({ ...node, schema: prop });
    items.push({
      label: key,
      kind: CompletionItemKind.Property,
      detail: typeLabel(p.schema) + (required.has(key) ? ' (required)' : ''),
      documentation: docOf(p.schema, node.source),
      insertTextFormat: InsertTextFormat.Snippet,
      textEdit: edit(prefix + keySnippet(key, p, ctx)),
      sortText: `${required.has(key) ? 0 : 1}${key}`,
    });
  }
  return items;
}

function commonKeys(section: 'labels' | 'annotations', cursor: Cursor, edit: Edit): CompletionItem[] {
  const existing = cursor.siblings.map((s) => s.key);
  return COMMON_KEYS[section].filter((k) => !existing.includes(k.key)).map((k) => ({
    label: k.key,
    kind: CompletionItemKind.Property,
    detail: section === 'labels' ? 'Common label' : 'Common annotation',
    documentation: k.doc,
    insertTextFormat: InsertTextFormat.Snippet,
    textEdit: edit(`${k.key}: $0`),
  }));
}

const escapeSnippet = (s: string) => s.replace(/[$}\\|,]/g, '\\$&');
const choice = (values: unknown[]) => `\${1|${values.map((v) => escapeSnippet(String(v))).join(',')}|}`;

/**
 * The text a key inserts. Objects open a block, lists start an item, booleans
 * and enums offer a choice, and references ({kind, name}) fill in both. The
 * editor indents later lines like the cursor's line.
 */
function keySnippet(key: string, node: Node, ctx: Context): string {
  const s = node.schema;
  if (s.const !== undefined) return `${key}: ${s.const}`;
  if (s.enum?.length) return `${key}: ${choice(s.enum)}`;
  if (s.type === 'boolean') return `${key}: \${1|true,false|}`;
  if (s.type === 'array') return `${key}:\n  - $0`;
  if (s.type === 'object' || s.properties || s.additionalProperties) {
    const props = s.properties ?? {};
    // A {kind, name} reference: fill in both (the kind decides which names are valid) and any
    // other required scalar. Other objects open an empty block.
    const isRef = !!props.kind && !!props.name;
    const required = [...new Set(['kind', 'name', ...(s.required ?? [])])].filter((r) => props[r]);
    const scalar = (r: string) => { const t = normalize({ ...node, schema: props[r] }).schema; return t.type !== 'object' && t.type !== 'array' && !t.properties; };
    if (isRef && required.length <= 3 && required.every(scalar)) {
      const body = required.map((r, i) => {
        const t = normalize({ ...node, schema: props[r] }).schema;
        if (t.enum?.length) return `  ${r}: \${${i + 1}|${t.enum.map((v) => escapeSnippet(String(v))).join(',')}|}`;
        // Offer the names as a choice only for a single-kind reference: with two kinds the
        // names depend on the kind picked first, which the name's own completions follow.
        const ref = t['x-openchoreo-ref'];
        const names = ref && !ref.includes('+') ? refNames(ref, ctx) : [];
        return names.length && names.length <= 20 ? `  ${r}: \${${i + 1}|${names.map(escapeSnippet).join(',')}|}` : `  ${r}: $${i + 1}`;
      });
      return `${key}:\n${body.join('\n')}`;
    }
    return `${key}:\n  $0`;
  }
  if (typeof s.pattern === 'string' && s.pattern.startsWith('^\\$\\{')) return `${key}: \\\${$1}`;
  if (s.default !== undefined && typeof s.default !== 'object') return `${key}: \${1:${escapeSnippet(String(s.default))}}`;
  return `${key}: $0`;
}

function typeLabel(s: Schema): string {
  if (s.enum?.length) return s.enum.map(String).join(' | ');
  if (s.type === 'array') return `${s.items ? typeLabel(s.items) : 'any'}[]`;
  if (s.type === 'object' && !s.properties && s.additionalProperties && typeof s.additionalProperties === 'object') return `map of ${typeLabel(s.additionalProperties)}`;
  return s.type ?? (s.properties ? 'object' : 'any');
}

function docOf(s: Schema, source?: string): { kind: 'markdown'; value: string } | undefined {
  const parts: string[] = [];
  if (s.description) parts.push(s.description);
  if (s.default !== undefined) parts.push(`Default: \`${JSON.stringify(s.default)}\``);
  if (s['x-openchoreo-ref']) parts.push(`References a ${s['x-openchoreo-ref'].split('+').join(' or ')}.`);
  if (source) parts.push(`*From ${source}*`);
  return parts.length ? { kind: MarkupKind.Markdown, value: parts.join('\n\n') } : undefined;
}

// ---------------------------------------------------------------------------
// Values

/** Names of the referenced kinds, `A+B` for either. */
function refNames(ref: string, ctx: Context, only?: string): string[] {
  const kinds = ref.split('+').filter((k) => !only || k === only);
  return kinds.flatMap((k) => ctx.names[k] ?? []);
}

function valueItems(node: Node, cursor: Cursor, ctx: Context, edit: Edit): CompletionItem[] {
  const s = node.schema;
  const items: CompletionItem[] = [];
  const add = (label: string, kind: CompletionItemKind, detail?: string, documentation?: string, sortText?: string) => {
    if (!items.some((i) => i.label === label)) items.push({ label, kind, detail, documentation, textEdit: edit(label), sortText });
  };

  // Resource names, narrowed to the kind next to the name when one is set.
  const ref = s['x-openchoreo-ref'];
  if (ref) {
    const declared = cursor.siblings.find((sib) => sib.key === 'kind')?.value.replace(/^["']|["']$/g, '');
    const kinds = ref.split('+');
    const only = declared && kinds.includes(declared) ? declared : undefined;
    for (const k of kinds.filter((k) => !only || k === only)) {
      for (const name of ctx.names[k] ?? []) add(name, CompletionItemKind.Reference, k, undefined, `0${name}`);
    }
  }
  // A workflow parameter holding the repository credentials names a SecretReference.
  if (s['x-openchoreo-component-parameter-repository-secret-ref']) {
    for (const name of ctx.names.SecretReference ?? []) add(name, CompletionItemKind.Reference, 'SecretReference', undefined, `0${name}`);
  }
  if (s.const !== undefined) add(String(s.const), CompletionItemKind.Value, 'Required value');
  for (const v of s.enum ?? []) add(String(v), CompletionItemKind.EnumMember, s.default === v ? 'Default' : 'Enum value');
  if (s.type === 'boolean') { add('true', CompletionItemKind.Value); add('false', CompletionItemKind.Value); }
  if (s.default !== undefined && typeof s.default !== 'object') add(String(s.default), CompletionItemKind.Value, 'Default value');
  // Fields that take a CEL expression.
  if (typeof s.pattern === 'string' && s.pattern.startsWith('^\\$\\{') && !cursor.prefix) {
    items.push({ label: '${…}', kind: CompletionItemKind.Snippet, detail: 'CEL expression', insertTextFormat: InsertTextFormat.Snippet, textEdit: edit('\\${$1}') });
  }
  return items;
}

const get = (obj: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);

/** Values whose list depends on another field: releases of the binding's component, endpoints of a dependency, … */
const SCOPED: Array<{ kinds: string[]; path: RegExp; ref: string; label: string; scope: (doc: Record<string, unknown>, cursor: Cursor) => unknown; fallback?: boolean }> = [
  { kinds: ['ReleaseBinding'], path: /^spec\.releaseName$/, ref: 'ComponentRelease', label: 'ComponentRelease', scope: (d) => get(d, 'spec', 'owner', 'componentName') },
  { kinds: ['ProjectReleaseBinding'], path: /^spec\.projectRelease$/, ref: 'ProjectRelease', label: 'ProjectRelease', scope: (d) => get(d, 'spec', 'owner', 'projectName') },
  { kinds: ['ResourceReleaseBinding'], path: /^spec\.resourceRelease$/, ref: 'ResourceRelease', label: 'ResourceRelease', scope: (d) => get(d, 'spec', 'owner', 'resourceName') },
  { kinds: ['ReleaseBinding', 'Workload'], path: /^spec\.owner\.componentName$/, ref: 'Component', label: 'Component', scope: (d) => get(d, 'spec', 'owner', 'projectName'), fallback: true },
  { kinds: ['ResourceReleaseBinding'], path: /^spec\.owner\.resourceName$/, ref: 'Resource', label: 'Resource', scope: (d) => get(d, 'spec', 'owner', 'projectName'), fallback: true },
  { kinds: ['AuthzRoleBinding'], path: /^spec\.roleMappings\.\[\]\.scope\.component$/, ref: 'Component', label: 'Component', scope: (_d, c) => sibling(c, 'project'), fallback: true },
  { kinds: ['Workload'], path: /^spec\.dependencies\.endpoints\.\[\]\.name$/, ref: 'WorkloadEndpoint', label: 'endpoint', scope: (_d, c) => sibling(c, 'component') },
  // OpenChoreo 1.4: release lines and endpoints.
  { kinds: ['ReleaseBinding', 'Workload', 'ComponentRelease'], path: /^spec\.owner\.releaseLine$/, ref: 'ReleaseLine', label: 'ReleaseLine', scope: (d) => get(d, 'spec', 'owner', 'componentName') },
  { kinds: ['ReleaseLine', 'Endpoint'], path: /^spec\.owner\.componentName$/, ref: 'Component', label: 'Component', scope: (d) => get(d, 'spec', 'owner', 'projectName'), fallback: true },
  { kinds: ['Endpoint'], path: /^spec\.owner\.releaseLineName$/, ref: 'ReleaseLine', label: 'ReleaseLine', scope: (d) => get(d, 'spec', 'owner', 'componentName') },
  { kinds: ['Endpoint'], path: /^spec\.backendRefs\.\[\]\.component\.endpoint$/, ref: 'WorkloadEndpoint', label: 'endpoint', scope: (_d, c) => sibling(c, 'name') },
  { kinds: ['Endpoint'], path: /^spec\.backendRefs\.\[\]\.component\.releaseLine$/, ref: 'ReleaseLine', label: 'ReleaseLine', scope: (_d, c) => sibling(c, 'name') },
  { kinds: ['Endpoint'], path: /^spec\.backendRefs\.\[\]\.component\.name$/, ref: 'Component', label: 'Component', scope: (d) => get(d, 'spec', 'owner', 'projectName'), fallback: true },
  { kinds: ['EndpointRelease', 'EndpointReleaseBinding'], path: /^spec\.owner\.endpointName$/, ref: 'Endpoint', label: 'Endpoint', scope: (d) => get(d, 'spec', 'owner', 'projectName'), fallback: true },
  { kinds: ['EndpointReleaseBinding'], path: /^spec\.endpointRelease$/, ref: 'EndpointRelease', label: 'EndpointRelease', scope: (d) => get(d, 'spec', 'owner', 'endpointName') },
  { kinds: ['Workload', 'ReleaseBinding'], path: /secretKeyRef\.key$/, ref: 'SecretReferenceKey', label: 'SecretReference key', scope: (_d, c) => sibling(c, 'name') },
];

const sibling = (c: Cursor, key: string) => c.siblings.find((s) => s.key === key)?.value.replace(/^["']|["']$/g, '') || undefined;

function scopedValues(cursor: Cursor, ctx: Context, edit: Edit): CompletionItem[] {
  const path = cursor.path.join('.');
  const rule = SCOPED.find((r) => r.kinds.includes(ctx.kind) && r.path.test(path));
  if (!rule) return [];
  const scope = rule.scope(ctx.doc, cursor);
  let names = typeof scope === 'string' && scope ? ctx.names[`${rule.ref}:${scope}`] : undefined;
  let detail = typeof scope === 'string' && scope ? `${rule.label} (${scope})` : rule.label;
  if (!names) {
    // Without the scope: every known name (all components, or the releases of every component).
    names = rule.fallback ? ctx.names[rule.ref] : Object.entries(ctx.names).filter(([k]) => k.startsWith(`${rule.ref}:`)).flatMap(([, v]) => v);
    detail = rule.label;
  }
  return [...new Set(names ?? [])].map((name) => ({ label: name, kind: CompletionItemKind.Reference, detail, textEdit: edit(name), sortText: `0${name}` }));
}

/** `*` and `<resource>:*` patterns over a list of `<resource>:<verb>` actions. */
const wildcards = (actions: string[]) => ['*', ...new Set(actions.map((a) => a.split(':')[0]).map((r) => `${r}:*`))];

/** Scalar lists whose items name something from the cluster. */
const LISTED: Array<{ kinds: string[]; path: RegExp; ref: string; label: string; extra?: (names: string[]) => string[] }> = [
  { kinds: ['AuthzRole', 'ClusterAuthzRole'], path: /^spec\.actions\.\[\]$/, ref: 'AuthzAction', label: 'action', extra: wildcards },
  { kinds: ['AuthzRoleBinding', 'ClusterAuthzRoleBinding'], path: /^spec\.roleMappings\.\[\]\.conditions\.\[\]\.actions\.\[\]$/, ref: 'AuthzAction', label: 'action', extra: wildcards },
];

function listedItems(cursor: Cursor, ctx: Context, edit: Edit): CompletionItem[] {
  const rule = LISTED.find((r) => r.kinds.includes(ctx.kind) && r.path.test(cursor.path.join('.')));
  const names = rule ? ctx.names[rule.ref] : undefined;
  if (!rule || !names?.length) return [];
  return [
    ...names.map((name) => ({ label: name, kind: CompletionItemKind.Reference, detail: rule.label, textEdit: edit(name), sortText: `0${name}` })),
    ...(rule.extra?.(names) ?? []).map((name) => ({ label: name, kind: CompletionItemKind.Value, detail: 'wildcard', textEdit: edit(name), sortText: `1${name}` })),
  ];
}

// ---------------------------------------------------------------------------
// New documents

function bootstrap(text: string, edit: Edit): CompletionItem[] {
  const items: CompletionItem[] = [];
  if (!/^apiVersion\s*:/m.test(text)) {
    items.push({ label: 'apiVersion', kind: CompletionItemKind.Property, detail: 'string', insertTextFormat: InsertTextFormat.Snippet, textEdit: edit(`apiVersion: ${API_VERSION}`) });
  }
  if (!/^kind\s*:/m.test(text)) {
    items.push({ label: 'kind', kind: CompletionItemKind.Property, detail: 'string', insertTextFormat: InsertTextFormat.Snippet, textEdit: edit(`kind: \${1|${OPENCHOREO_CRD_KINDS.join(',')}|}`) });
  }
  return items;
}

/** Kinds users create by hand; the rest (releases, rendered output, runs) are made by OpenChoreo. */
const GENERATED = new Set(['ComponentRelease', 'ProjectRelease', 'ResourceRelease', 'RenderedRelease']);

/** A scaffold per kind: apiVersion, kind, metadata and the required spec fields. */
function scaffolds(schemas: CrdSchemaMap | undefined, edit: Edit): CompletionItem[] {
  const kinds = OPENCHOREO_CRD_KINDS.filter((k) => !GENERATED.has(k));
  return kinds.map((kind) => {
    const schema = schemas?.[kind] as Schema | undefined;
    const namespaced = !!schema?.properties?.metadata?.properties?.namespace;
    const spec = schema?.properties?.spec;
    let tab = 2;
    const lines = [`apiVersion: ${API_VERSION}`, `kind: ${kind}`, 'metadata:', `  name: \${1:my-${kind.toLowerCase()}}`];
    if (namespaced) lines.push('  namespace: ${2:default}');
    if (spec) {
      lines.push('spec:');
      const root: Node = { schema: spec, root: schema! };
      const required = normalize(root).schema.required ?? [];
      for (const key of required) {
        const prop = normalize({ ...root, schema: normalize(root).schema.properties?.[key] ?? {} }).schema;
        tab++;
        if (prop.enum?.length) lines.push(`  ${key}: \${${tab}|${prop.enum.map((v) => escapeSnippet(String(v))).join(',')}|}`);
        else if (prop.type === 'object' || prop.properties) {
          lines.push(`  ${key}:`);
          for (const sub of prop.required ?? []) lines.push(`    ${sub}: \${${tab++}}`);
          if (!prop.required?.length) lines.push(`    \${${tab}}`);
        } else if (prop.type === 'array') lines.push(`  ${key}:`, `    - \${${tab}}`);
        else lines.push(`  ${key}: \${${tab}}`);
      }
      if (!required.length) lines.push('  $0');
    }
    return {
      label: `oc-${kind.toLowerCase()}`,
      kind: CompletionItemKind.Snippet,
      detail: `OpenChoreo ${kind}`,
      documentation: (schema?.description as string | undefined) ?? `Scaffold a new ${kind}.`,
      insertTextFormat: InsertTextFormat.Snippet,
      textEdit: edit(lines.join('\n')),
      sortText: `0${kind}`,
    };
  });
}
