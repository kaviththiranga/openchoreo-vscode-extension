// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * What completions and hovers know beyond the schema: the YAML document as
 * data, resources declared in the file's other documents, and the names,
 * type schemas and details the extension sends from the cluster.
 */
import { Position } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { isMap, isSeq, parseDocument, type Node as YamlNode } from 'yaml';
import type { CrdSchemaMap } from '../schemas/schemaLoader';
import { isolatedDocuments } from '../documents';
import { ITEM, type PathSegment } from './cursor';
import type { DynamicContext, ResourceDetails, Schema } from './schemaWalk';
import { documentNamespace, suggestionNames } from '../validation/referenceScope';

/** Cached resource schemas from the extension (parameters / environmentConfigs openAPIV3Schema by kind and name). */
export type ResourceSchemaCache = Record<string, Record<string, { parameters?: unknown; environmentConfigs?: unknown }>>;

/** Live data and the whole file, for completions that look beyond the schema. */
export interface CompletionData {
  resourceNames?: Record<string, string[]>;
  resourceSchemas?: ResourceSchemaCache;
  /** Components, projects and resources with the references completions follow. */
  details?: ResourceDetails;
  /** Every CRD schema, for scaffolds of new documents. */
  schemas?: CrdSchemaMap;
  /** The whole file, when `document` is one of its YAML documents. */
  file?: TextDocument;
  /** The namespace `resourceNames` were listed for, and what the GitOps repository declares by namespace. */
  scope?: { namespace?: string; repository?: Record<string, Record<string, string[]>> };
}

export interface Context {
  kind: string;
  names: Record<string, string[]>;
  doc: Record<string, unknown>;
  dynamic: DynamicContext;
}

export function dynamicContext(
  document: TextDocument, position: Position, kind: string,
  liveNames: Record<string, string[]>, resourceSchemas: ResourceSchemaCache, data: CompletionData,
): Context {
  const offset = document.offsetAt(position);
  const { parsed, doc } = parsedData(document.getText());

  const file = sameFile(data.file ?? document);
  // Names listed for another namespace than the document's don't apply to it.
  const names: Record<string, string[]> = data.scope
    ? suggestionNames({ cluster: liveNames, clusterNamespace: data.scope.namespace, repository: data.scope.repository }, documentNamespace(document.getText()))
    : { ...liveNames };
  for (const [k, v] of Object.entries(file.names)) names[k] = [...new Set([...(names[k] ?? []), ...v])];
  const details: ResourceDetails = {
    components: { ...data.details?.components, ...file.details.components },
    projects: { ...data.details?.projects, ...file.details.projects },
    resources: { ...data.details?.resources, ...file.details.resources },
    endpoints: { ...data.details?.endpoints, ...file.details.endpoints },
  };

  const sectionOf = (k: string, name: string, section: 'parameters' | 'environmentConfigs') =>
    (file.types[k]?.[name]?.[section] ?? resourceSchemas[k]?.[name]?.[section]) as Schema | undefined;

  const dynamic: DynamicContext = {
    kind,
    doc,
    details,
    itemAt: (path) => itemAt(parsed, path, offset),
    typeSchema: (kinds, name, section) => {
      for (const k of kinds) {
        const s = sectionOf(k, name, section);
        if (s && typeof s === 'object') return { schema: s, root: s, source: `${k} ${name}` };
      }
      return undefined;
    },
    mergedSchemas: (kinds, section) => {
      const properties: Record<string, Schema> = {};
      const defs: Record<string, Schema> = {};
      for (const k of kinds) {
        for (const name of new Set([...Object.keys(resourceSchemas[k] ?? {}), ...Object.keys(file.types[k] ?? {})])) {
          const s = sectionOf(k, name, section);
          if (!s || typeof s !== 'object') continue;
          for (const [p, v] of Object.entries(s.properties ?? {})) properties[p] ??= v;
          Object.assign(defs, s.$defs ?? {});
        }
      }
      if (!Object.keys(properties).length) return undefined;
      const schema: Schema = { type: 'object', properties, $defs: defs };
      return { schema, root: schema, source: `any ${kinds.join(' or ')}` };
    },
  };
  return { kind, names, doc, dynamic };
}

/** The data of the list item on `path` (its last `[]`) that holds the offset. */
export function itemAt(parsed: ReturnType<typeof parseDocument> | undefined, path: PathSegment[], offset: number): Record<string, unknown> | undefined {
  if (!parsed) return undefined;
  const last = path.lastIndexOf(ITEM);
  if (last < 0) return undefined;
  let node = parsed.contents as YamlNode | null;
  for (let i = 0; i <= last && node; i++) {
    const seg = path[i];
    if (seg === ITEM) {
      if (!isSeq(node)) return undefined;
      // The last item starting before the cursor (a half-typed line can sit past its parsed end).
      let found: YamlNode | null = null;
      for (const item of node.items as YamlNode[]) if (item?.range && item.range[0] <= offset) found = item;
      node = found;
    } else {
      node = isMap(node) ? (node.get(seg, true) as YamlNode | null) : null;
    }
  }
  const js = node && isMap(node) ? node.toJS(parsed) : undefined;
  return js && typeof js === 'object' ? (js as Record<string, unknown>) : undefined;
}

interface SameFile {
  names: Record<string, string[]>;
  types: Record<string, Record<string, { parameters?: unknown; environmentConfigs?: unknown }>>;
  details: Required<ResourceDetails>;
}

/** Resources declared in the file's other documents: names, type schemas and references. */
/** The last document parsed, as YAML and as data (inlay hints ask once per list item). */
let lastParse: { text: string; parsed?: ReturnType<typeof parseDocument>; doc: Record<string, unknown> } | undefined;

function parsedData(text: string): { parsed?: ReturnType<typeof parseDocument>; doc: Record<string, unknown> } {
  if (lastParse?.text === text) return lastParse;
  let parsed: ReturnType<typeof parseDocument> | undefined;
  let doc: Record<string, unknown> = {};
  try {
    parsed = parseDocument(text);
    const js = parsed.toJS({ maxAliasCount: 50 });
    if (js && typeof js === 'object') doc = js as Record<string, unknown>;
  } catch { /* half-typed: no data */ }
  lastParse = { text, parsed, doc };
  return lastParse;
}

/** The last file scanned: completions, hovers and inlay hints ask again for the same text. */
let lastScan: { uri: string; text: string; result: SameFile } | undefined;

/** Names of the resources a file's documents declare (in the form references use). */
export function sameFileNames(file: TextDocument): Record<string, string[]> {
  return sameFile(file).names;
}

function sameFile(file: TextDocument): SameFile {
  const text = file.getText();
  if (lastScan?.uri === file.uri && lastScan.text === text) return lastScan.result;
  const result = scanFile(file);
  lastScan = { uri: file.uri, text, result };
  return result;
}

function scanFile(file: TextDocument): SameFile {
  const out: SameFile = { names: {}, types: {}, details: { components: {}, projects: {}, resources: {}, endpoints: {} } };
  const text = file.getText();
  for (const { start, end, kind } of isolatedDocuments(file)) {
    if (!kind) continue;
    let res: Record<string, unknown> | undefined;
    // Only data is needed here, so parse the document's own text, not its blanked copy of the file.
    try { res = parseDocument(text.slice(start, end)).toJS() as Record<string, unknown>; } catch { continue; }
    const name = (res?.metadata as { name?: unknown } | undefined)?.name;
    if (typeof name !== 'string' || !name) continue;
    const spec = (res?.spec ?? {}) as Record<string, unknown>;
    const workloadType = typeof spec.workloadType === 'string' ? spec.workloadType : undefined;
    // References name component types as <workloadType>/<name>.
    const ref = (kind === 'ComponentType' || kind === 'ClusterComponentType') && workloadType ? `${workloadType}/${name}` : name;
    (out.names[kind] ??= []).push(ref);
    const section = (s: unknown) => (s as { openAPIV3Schema?: unknown } | undefined)?.openAPIV3Schema;
    if (spec.parameters !== undefined || spec.environmentConfigs !== undefined) {
      (out.types[kind] ??= {})[name] = { parameters: section(spec.parameters), environmentConfigs: section(spec.environmentConfigs) };
    }
    const owner = (spec.owner ?? {}) as Record<string, unknown>;
    const reference = (v: unknown) => (v && typeof v === 'object' && typeof (v as { name?: unknown }).name === 'string' ? (v as { kind?: string; name: string }) : undefined);
    if (kind === 'Component') {
      out.details.components[name] = {
        project: typeof owner.projectName === 'string' ? owner.projectName : undefined,
        componentType: reference(spec.componentType),
        workflow: reference(spec.workflow),
        traits: Array.isArray(spec.traits) ? spec.traits.filter((t) => reference(t)) as Array<{ kind?: string; name: string; instanceName?: string }> : [],
      };
      if (typeof owner.projectName === 'string') (out.names[`Component:${owner.projectName}`] ??= []).push(name);
    }
    if (kind === 'Project') out.details.projects[name] = { type: reference(spec.type) };
    if (kind === 'Resource') out.details.resources[name] = { project: typeof owner.projectName === 'string' ? owner.projectName : undefined, type: reference(spec.type) };
    if (kind === 'Endpoint') out.details.endpoints[name] = { project: typeof owner.projectName === 'string' ? owner.projectName : undefined, type: reference(spec.type) };
    if (kind === 'ReleaseLine' && typeof owner.componentName === 'string') (out.names[`ReleaseLine:${owner.componentName}`] ??= []).push(name);
    if (kind === 'Workload' && typeof owner.componentName === 'string' && spec.endpoints && typeof spec.endpoints === 'object') {
      (out.names[`WorkloadEndpoint:${owner.componentName}`] ??= []).push(...Object.keys(spec.endpoints as object));
    }
    if (kind === 'SecretReference' && Array.isArray(spec.data)) {
      out.names[`SecretReferenceKey:${name}`] = spec.data.flatMap((d) => (typeof d?.secretKey === 'string' ? [d.secretKey] : []));
    }
  }
  return out;
}

