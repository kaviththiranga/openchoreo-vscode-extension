// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Go to Definition for what only the server knows: CEL lambda and forEach
 * variables, `parameters.x` / `environmentConfigs.x` to the property in the
 * template's own schema, `externalRefs['id']` / `applied['id']` to the entry
 * with that id, `$ref` to its `$defs` entry, and a Component's parameters to
 * the schema of its type, trait or workflow declared in the same file.
 * References between resources are the extension's (GitOps definitions).
 */
import { Location, Position, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { isMap, isScalar, isSeq, parseDocument, type Document, type Node as YamlNode, type YAMLMap } from 'yaml';
import { forEachDeclaration } from './completion/cel';
import { analyze, celExpressions, chainBefore, tokenize } from './completion/cel/scan';
import { itemAt } from './completion/context';
import { ITEM, readCursor, type PathSegment } from './completion/cursor';
import { isolatedDocuments } from './documents';

type Span = [number, number];

export function getDefinition(file: TextDocument, document: TextDocument, position: Position, kind: string | undefined): Location[] {
  const text = document.getText();
  const offset = document.offsetAt(position);
  const at = (span: Span | undefined) => (span ? [Location.create(file.uri, Range.create(document.positionAt(span[0]), document.positionAt(span[1])))] : []);
  let doc: Document | undefined;
  try { doc = parseDocument(text); } catch { return []; }

  const region = celExpressions(text).find((r) => offset >= r.start && offset <= (r.end < 0 ? text.length : r.end));
  if (region) return at(celDefinition(text, doc, region.start, region.end < 0 ? text.length : region.end, offset));

  const ref = scalarAt(doc.contents as YamlNode, offset);
  if (ref && /^#\/(\$defs|definitions)\//.test(ref.value)) return at(refDefinition(doc, ref.path, ref.value));

  return kind ? parameterDefinition(file, document, doc, position, kind) : [];
}

/** A CEL name's declaration, or the schema property / entry it names. */
function celDefinition(text: string, doc: Document, start: number, end: number, offset: number): Span | undefined {
  const expr = text.slice(start, end);
  const tokens = tokenize(expr);
  const rel = offset - start;
  const i = tokens.findIndex((t) => rel >= t.s && rel <= t.e && (t.t === 'id' || t.t === 'str'));
  if (i < 0) return undefined;
  const tok = tokens[i];

  // externalRefs['id'] and applied['id']: the entry with that id.
  if (tok.t === 'str' && tokens[i - 1]?.v === '[') {
    const chain = chainBefore(tokens, i - 2);
    const list = chain.length === 1 && chain[0].k === 'id' ? { externalRefs: 'externalRefs', applied: 'resources' }[chain[0].name] : undefined;
    return list ? idEntry(doc, list, tok.v) : undefined;
  }
  if (tok.t !== 'id') return undefined;

  const bindings = analyze(expr.slice(0, tok.s)).bindings;
  const bound = (name: string) => [...bindings].reverse().find((b) => b.names.includes(name));
  const prev = tokens[i - 1];
  if (prev?.t === 'op' && (prev.v === '.' || prev.v === '.?')) {
    // parameters.a.b / environmentConfigs.a: the property in spec.<section>.openAPIV3Schema.
    const chain = chainBefore(tokens, i);
    const head = chain[0];
    if (head?.k !== 'id' || !['parameters', 'environmentConfigs'].includes(head.name) || bound(head.name)) return undefined;
    if (!chain.slice(1).every((s) => s.k === 'field')) return undefined;
    const names = chain.slice(1).map((s) => (s as { name: string }).name);
    return schemaProperty(doc, ['spec', head.name, 'openAPIV3Schema'], names);
  }
  const binding = bound(tok.v);
  if (binding) {
    const s = start + binding.at[binding.names.indexOf(tok.v)];
    return [s, s + tok.v.length];
  }
  return forEachDeclaration(text, start, tok.v);
}

/** The `id:` value of the item of spec.<list> with that id. */
function idEntry(doc: Document, list: string, id: string): Span | undefined {
  const seq = doc.getIn(['spec', list], true) as YamlNode | undefined;
  if (!isSeq(seq)) return undefined;
  for (const item of seq.items) {
    if (!isMap(item)) continue;
    const value = item.get('id', true) as YamlNode | undefined;
    if (isScalar(value) && value.value === id && value.range) return [value.range[0], value.range[1]];
  }
  return undefined;
}

/** The key of a property in a schema at `schemaPath`, following `properties` (and `$ref`s) by name. */
function schemaProperty(doc: Document, schemaPath: string[], names: string[]): Span | undefined {
  const root = doc.getIn(schemaPath, true) as YamlNode | undefined;
  if (!isMap(root)) return undefined;
  let node: YAMLMap = root;
  let key: YamlNode | undefined;
  for (const name of names) {
    node = followRef(root, node);
    const props = node.get('properties', true);
    if (!isMap(props)) return undefined;
    const pair = props.items.find((p) => isScalar(p.key) && p.key.value === name);
    if (!pair) return undefined;
    key = pair.key as YamlNode;
    if (isMap(pair.value)) node = pair.value;
  }
  return key?.range ? [key.range[0], key.range[1]] : undefined;
}

/** A schema node, or the `$defs` entry its `$ref` points to. */
function followRef(root: YAMLMap, node: YAMLMap): YAMLMap {
  const ref = node.get('$ref');
  const m = typeof ref === 'string' ? /^#\/(\$defs|definitions)\/(.+)$/.exec(ref) : null;
  const target = m ? root.getIn([m[1], m[2]], true) : undefined;
  return isMap(target) ? target : node;
}

/** A `$ref`'s target: the `$defs` entry of the nearest enclosing schema that declares it. */
function refDefinition(doc: Document, path: Array<string | number>, ref: string): Span | undefined {
  const [, section, name] = /^#\/(\$defs|definitions)\/(.+)$/.exec(ref)!;
  for (let n = path.length - 1; n >= 0; n--) {
    const entry = doc.getIn([...path.slice(0, n), section], true);
    if (!isMap(entry)) continue;
    const pair = entry.items.find((p) => isScalar(p.key) && p.key.value === name);
    const key = pair?.key as YamlNode | undefined;
    if (key?.range) return [key.range[0], key.range[1]];
  }
  return undefined;
}

/** The string scalar at `offset` and its path. */
function scalarAt(node: YamlNode | null | undefined, offset: number, path: Array<string | number> = []): { value: string; path: Array<string | number> } | undefined {
  if (!node) return undefined;
  if (isMap(node)) {
    for (const pair of node.items) {
      const hit = scalarAt(pair.value as YamlNode, offset, [...path, String((pair.key as { value?: unknown })?.value)]);
      if (hit) return hit;
    }
  } else if (isSeq(node)) {
    for (let i = 0; i < node.items.length; i++) {
      const hit = scalarAt(node.items[i] as YamlNode, offset, [...path, i]);
      if (hit) return hit;
    }
  } else if (isScalar(node) && typeof node.value === 'string' && node.range && offset >= node.range[0] && offset <= node.range[1]) {
    return { value: node.value, path };
  }
  return undefined;
}

/** Where a parameters key is declared: in the schema of its type, trait or workflow in the same file. */
function parameterDefinition(file: TextDocument, document: TextDocument, doc: Document, position: Position, kind: string): Location[] {
  const lines = document.getText().split('\n');
  const line = lines[position.line] ?? '';
  const cursor = readCursor(lines, position.line, line.length);
  if (cursor.mode !== 'value' || position.character > cursor.start) return [];
  const js = doc.toJS() as Record<string, unknown> | null;
  const spec = (js?.spec ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const at = (path: PathSegment[], prefix: number, ref: Record<string, unknown> | undefined, kinds: string[]) => {
    const name = typeof ref?.name === 'string' ? ref.name.slice(ref.name.indexOf('/') + 1) : undefined;
    return name ? sameFileProperty(file, kinds.includes(String(ref?.kind)) ? [String(ref?.kind)] : kinds, name, path.slice(prefix)) : [];
  };
  const p = cursor.path;
  const is = (...prefix: PathSegment[]) => prefix.every((seg, i) => p[i] === seg) && p.length > prefix.length;
  if (kind === 'Component' && is('spec', 'parameters')) return at(p, 2, spec.componentType, ['ComponentType', 'ClusterComponentType']);
  if (kind === 'Component' && is('spec', 'workflow', 'parameters')) return at(p, 3, spec.workflow, ['Workflow', 'ClusterWorkflow']);
  if (kind === 'Component' && is('spec', 'traits', ITEM, 'parameters')) {
    return at(p, 4, itemAt(doc as ReturnType<typeof parseDocument>, p.slice(0, 3), document.offsetAt(position)), ['Trait', 'ClusterTrait']);
  }
  return [];
}

/** The property (by path) in the parameters schema of a same-file resource. */
function sameFileProperty(file: TextDocument, kinds: string[], name: string, path: PathSegment[]): Location[] {
  if (path.includes(ITEM)) return [];
  for (const { document, kind } of isolatedDocuments(file)) {
    if (!kind || !kinds.includes(kind)) continue;
    const doc = parseDocument(document.getText());
    if (doc.getIn(['metadata', 'name']) !== name) continue;
    const span = schemaProperty(doc, ['spec', 'parameters', 'openAPIV3Schema'], path);
    if (span) return [Location.create(file.uri, Range.create(document.positionAt(span[0]), document.positionAt(span[1])))];
  }
  return [];
}
