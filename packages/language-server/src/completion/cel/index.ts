// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Completions inside `${…}` CEL expressions of OpenChoreo templates: the
 * variables of the template's context (from the kind and where the expression
 * sits), their fields, the helper macros, comprehension and forEach variables,
 * map keys in `x['…']`, and the CEL functions and methods for each type.
 */
import { CompletionItem, CompletionItemKind, InsertTextFormat, MarkupKind, TextEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { isMap, isSeq, parseDocument, type Node as YamlNode, type YAMLMap } from 'yaml';
import { GLOBALS, KEYWORDS, METHODS, NAMESPACES, PLATFORM_LABELS, type Callable } from './catalog';
import { analyze, celRegionAt, chainBefore, tokenize, type Analysis, type Segment } from './scan';
import {
  contextVariables, DYN, elementOf, evaluate, fieldsOf, forEachItem, hasContext, label, macrosOf, OC_FUNCTIONS,
  receiverKind, valueOf, type CelType, type SchemaSources, type Variable,
} from './types';

/** The CEL context a kind's templates render with. */
export const CONTEXT_BY_KIND: Record<string, string> = {
  ComponentType: 'component', ClusterComponentType: 'component',
  Trait: 'trait', ClusterTrait: 'trait',
  ResourceType: 'resource', ClusterResourceType: 'resource',
  ProjectType: 'project', ClusterProjectType: 'project',
  Workflow: 'workflow', ClusterWorkflow: 'workflow',
  EndpointType: 'endpoint', ClusterEndpointType: 'endpoint',
};

export { celRegionAt };

/**
 * Completions for the CEL expression at `offset`, or undefined when the
 * offset is not inside one. `document` holds the YAML document (other
 * documents of the file blanked out).
 */
export function getCelCompletions(document: TextDocument, offset: number, kind: string | undefined): CompletionItem[] | undefined {
  const text = document.getText();
  const region = celRegionAt(text, offset);
  if (!region) return undefined;
  const vars = celVariables(text, region.start, kind);
  if (!vars) return [];

  const { target, bindings } = analyze(region.prefix);
  if (!target) return [];
  const scope = withBindings(vars, bindings);

  const range = { start: document.positionAt(region.start + target.from), end: document.positionAt(offset) };
  const edit = (text: string) => TextEdit.replace(range, text);
  if (target.mode === 'top') return topLevel(scope, vars, edit);
  const receiver = evaluate(target.chain, scope);
  if (target.mode === 'member') return members(receiver, target.chain, edit);
  return keys(receiver, target.chain, edit);
}

/**
 * The variables an expression starting at `start` (just after its `${`) sees:
 * the kind's context, plus forEach variables, `resource`, `applied` and
 * `externalRefs` where they apply. Undefined for kinds that are not templates.
 */
export function celVariables(text: string, start: number, kind: string | undefined): Record<string, Variable> | undefined {
  const context = kind ? CONTEXT_BY_KIND[kind] : undefined;
  if (!context || !hasContext(context)) return undefined;
  const { root, ancestors } = locate(text, start - 2);
  const spec = root?.spec as Record<string, unknown> | undefined;
  const schemas: SchemaSources = {
    parameters: openAPIV3Schema(spec?.parameters),
    environmentConfigs: openAPIV3Schema(spec?.environmentConfigs),
  };
  const vars: Record<string, Variable> = contextVariables(context, schemas);
  addScopedVariables(vars, context, spec, ancestors);
  return vars;
}

/** Where a forEach variable used at `start` is declared: the [start, end) of its `var:` value. */
export function forEachDeclaration(text: string, start: number, name: string): [number, number] | undefined {
  const { ancestors } = locate(text, start - 2);
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const item = ancestors[i].node;
    if (!isMap(item)) continue;
    const pair = (item as YAMLMap).items.find((p) => (p.key as { value?: unknown })?.value === 'var');
    const value = pair?.value as YamlNode | null | undefined;
    if (value && (value as { value?: unknown }).value === name && value.range) return [value.range[0], value.range[1]];
  }
  return undefined;
}

/** The variables plus the comprehension variables the cursor is inside. */
export function withBindings(vars: Record<string, Variable>, bindings: Analysis['bindings']): Record<string, Variable> {
  const scope: Record<string, Variable> = { ...vars };
  for (const binding of bindings) {
    const receiver = evaluate(binding.receiver, scope);
    const [first, second] = binding.names;
    if (second !== undefined) {
      scope[first] = { type: receiver.k === 'list' ? { k: 'prim', name: 'int' } : { k: 'prim', name: 'string' }, doc: receiver.k === 'list' ? 'Index of the element.' : 'Key of the entry.' };
      scope[second] = { type: valueOf(receiver), doc: receiver.k === 'list' ? 'The element.' : 'The value of the entry.' };
    } else {
      const type = binding.method.startsWith('opt') ? (receiver.k === 'optional' ? receiver.inner : DYN) : elementOf(receiver);
      scope[first] = { type, doc: `Bound by ${binding.method}().` };
    }
  }
  return scope;
}

/** The schema an `openAPIV3Schema` section holds, if any. */
function openAPIV3Schema(section: unknown): Record<string, unknown> | undefined {
  const schema = (section as { openAPIV3Schema?: unknown } | undefined)?.openAPIV3Schema;
  return schema && typeof schema === 'object' ? (schema as Record<string, unknown>) : undefined;
}

interface Ancestor { key: string | number; node: YamlNode; parent: YamlNode }

/** The parsed document and the chain of nodes containing `offset`, root first. */
function locate(text: string, offset: number): { root: Record<string, unknown> | undefined; ancestors: Ancestor[] } {
  try {
    const doc = parseDocument(text);
    const ancestors: Ancestor[] = [];
    let node = doc.contents as YamlNode | null;
    while (node) {
      let next: Ancestor | undefined;
      if (isMap(node)) {
        for (const pair of node.items) {
          const value = pair.value as YamlNode | null;
          if (value?.range && offset >= value.range[0] && offset <= value.range[2]) {
            next = { key: String((pair.key as { value?: unknown })?.value ?? ''), node: value, parent: node };
          }
        }
      } else if (isSeq(node)) {
        node.items.forEach((item, i) => {
          const value = item as YamlNode;
          if (value?.range && offset >= value.range[0] && offset <= value.range[2]) next = { key: i, node: value, parent: node! };
        });
      }
      if (!next) break;
      ancestors.push(next);
      node = next.node;
    }
    const root = doc.toJS({ maxAliasCount: 50 }) as Record<string, unknown> | null;
    return { root: root && typeof root === 'object' ? root : undefined, ancestors };
  } catch {
    return { root: undefined, ancestors: [] };
  }
}

/** Variables that exist only in some places: forEach variables, `resource`, `applied`, externalRefs keys. */
function addScopedVariables(vars: Record<string, Variable>, context: string, spec: Record<string, unknown> | undefined, ancestors: Ancestor[]): void {
  const keys = ancestors.map((a) => a.key);
  const ids = (list: unknown) => Array.isArray(list)
    ? list.flatMap((e) => (e && typeof e === 'object' && typeof (e as { id?: unknown }).id === 'string' ? [{ name: (e as { id: string }).id }] : []))
    : [];

  if (context === 'workflow') {
    vars.externalRefs = {
      type: { k: 'map', value: { k: 'record', name: 'ExternalRef', fields: { spec: { type: DYN, doc: 'The spec of the referenced resource.' } } }, keys: ids(spec?.externalRefs) },
      doc: vars.externalRefs?.doc,
    };
  }
  // Post-render validations and trait patch targets see each rendered resource.
  const inPatchWhere = keys.includes('patches') && keys.includes('target') && keys[keys.length - 1] === 'where';
  if ((context === 'component' || context === 'trait') && (keys.includes('postRenderValidations') || inPatchWhere)) {
    vars.resource = { type: { k: 'map', value: DYN }, doc: 'The rendered Kubernetes resource being checked.' };
  }
  // Outputs and readyWhen see what was applied, by resource id.
  if (context === 'resource' && (keys.includes('outputs') || keys[keys.length - 1] === 'readyWhen')) {
    vars.applied = {
      type: { k: 'map', value: { k: 'record', name: 'Applied', fields: { status: { type: DYN, doc: 'The status the data plane reported for the resource.' } } }, keys: ids(spec?.resources) },
      doc: "Resources applied by this ResourceType, by id: applied['<id>'].status.",
    };
  }
  // A forEach item's template sees its loop variable.
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const item = ancestors[i].node;
    if (!isMap(item)) continue;
    const name = (item as YAMLMap).get('var');
    const forEach = (item as YAMLMap).get('forEach');
    if (typeof name !== 'string' || typeof forEach !== 'string' || ancestors[i + 1]?.key === 'forEach') continue;
    const expr = /^\s*\$\{([\s\S]*)\}\s*$/.exec(forEach)?.[1] ?? '';
    const tokens = tokenize(expr);
    const type = forEachItem(evaluate(chainBefore(tokens, tokens.length - 1), vars));
    vars[name] = { type, doc: `forEach variable: each item of \`${forEach.trim()}\`.` };
    break;
  }
}

type Edit = (text: string) => TextEdit;

function topLevel(scope: Record<string, Variable>, context: Record<string, Variable>, edit: Edit): CompletionItem[] {
  const items: CompletionItem[] = Object.entries(scope).map(([name, v]) => ({
    label: name,
    kind: CompletionItemKind.Variable,
    detail: label(v.type),
    documentation: v.doc ? { kind: MarkupKind.Markdown, value: v.doc } : undefined,
    textEdit: edit(name),
    sortText: `${name in context ? '1' : '0'}${name}`,
  }));
  for (const fn of OC_FUNCTIONS) {
    items.push({
      label: fn.name,
      kind: CompletionItemKind.Function,
      detail: `${fn.name}(${fn.args})`,
      documentation: { kind: MarkupKind.Markdown, value: fn.doc },
      insertTextFormat: InsertTextFormat.Snippet,
      textEdit: edit(fn.name === 'oc_omit' ? 'oc_omit()' : `${fn.name}(\${1})`),
      sortText: `2${fn.name}`,
    });
  }
  for (const fn of GLOBALS) items.push(callable(fn, CompletionItemKind.Function, edit, '3'));
  for (const [name, ns] of Object.entries(NAMESPACES)) {
    items.push({ label: name, kind: CompletionItemKind.Module, detail: ns.doc, textEdit: edit(name), sortText: `4${name}` });
  }
  for (const kw of KEYWORDS) items.push({ label: kw, kind: CompletionItemKind.Keyword, textEdit: edit(kw), sortText: `5${kw}` });
  return items;
}

function callable(fn: Callable, kind: CompletionItemKind, edit: Edit, rank: string): CompletionItem {
  return {
    label: fn.name,
    kind,
    detail: fn.returns && !['same', 'elem', 'inner', 'optional-elem'].includes(fn.returns) ? fn.returns : undefined,
    documentation: { kind: MarkupKind.Markdown, value: fn.doc },
    insertTextFormat: InsertTextFormat.Snippet,
    textEdit: edit(fn.name + fn.args),
    sortText: `${rank}${fn.name}`,
  };
}

function members(receiver: CelType, chain: Segment[], edit: Edit): CompletionItem[] {
  if (receiver.k === 'namespace') {
    return NAMESPACES[receiver.name].functions.map((fn) => callable(fn, CompletionItemKind.Function, edit, '0'));
  }
  const items: CompletionItem[] = [];
  const object = receiver.k === 'optional' ? receiver.inner : receiver;
  for (const f of fieldsOf(object)) {
    items.push({
      label: f.name,
      kind: CompletionItemKind.Field,
      detail: label(f.type),
      documentation: f.doc ? { kind: MarkupKind.Markdown, value: f.doc } : undefined,
      textEdit: edit(f.name),
      sortText: `0${f.name}`,
    });
  }
  // Helper macros hang off the context variable itself: configurations.toVolumes().
  if (chain.length === 1 && chain[0].k === 'id') {
    for (const [name, m] of Object.entries(macrosOf(chain[0].name))) {
      items.push({
        label: name,
        kind: CompletionItemKind.Method,
        detail: label(m.type),
        documentation: { kind: MarkupKind.Markdown, value: m.doc ?? `OpenChoreo helper: returns ${label(m.type)}.` },
        insertTextFormat: InsertTextFormat.Snippet,
        textEdit: edit(m.args ? `${name}(\${1:"endpoint"})` : `${name}()`),
        sortText: `0~${name}`,
      });
    }
  }
  const kind = receiverKind(receiver);
  const groups = kind ? [kind] : receiver.k === 'prim' && receiver.name === 'dyn' ? (['list', 'map', 'string', 'optional'] as const) : [];
  const seen = new Set(items.map((i) => i.label));
  for (const group of groups) {
    for (const m of METHODS[group]) {
      if (seen.has(m.name)) continue;
      seen.add(m.name);
      items.push(callable(m, CompletionItemKind.Method, edit, '1'));
    }
  }
  return items;
}

/** Keys inside `x['…']`: known map keys (externalRefs, applied), fields, platform labels. */
function keys(receiver: CelType, chain: Segment[], edit: Edit): CompletionItem[] {
  const last = chain[chain.length - 1];
  const known: Array<{ name: string; doc?: string; detail?: string }> =
    receiver.k === 'map' && receiver.keys ? receiver.keys
    : receiver.k === 'map' && last?.k === 'field' && ['labels', 'podSelectors'].includes(last.name) ? PLATFORM_LABELS.map((name) => ({ name }))
    : fieldsOf(receiver).map((f) => ({ name: f.name, doc: f.doc, detail: label(f.type) }));
  return known.map((k) => ({
    label: k.name,
    kind: CompletionItemKind.Property,
    detail: k.detail,
    documentation: k.doc,
    textEdit: edit(k.name),
  }));
}
