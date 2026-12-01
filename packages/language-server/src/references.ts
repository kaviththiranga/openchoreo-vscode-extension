// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Find All References and Rename for the parameters a template declares:
 * a property of `spec.parameters` / `spec.environmentConfigs`
 * `.openAPIV3Schema`, its `${parameters.x}` uses in the template's CEL, and
 * the values that resources in the same file set for it (a Component's
 * `spec.parameters` for its ComponentType, `traits[].parameters` for a Trait,
 * also in ReleaseLines, `spec.workflow.parameters` for a Workflow).
 */
import { Location, Position, Range, ResponseError, TextEdit, type WorkspaceEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { isMap, isPair, isScalar, isSeq, parseDocument, type Document, type Node as YamlNode, type YAMLMap } from 'yaml';
import { analyze, celExpressions, chainBefore, tokenize } from './completion/cel/scan';
import { isolatedDocuments } from './documents';

type Section = 'parameters' | 'environmentConfigs';
type Span = [number, number];

/** A parameter: the template that declares it, and its path in the schema's properties. */
interface Parameter {
  kind: string;
  name: string;
  section: Section;
  path: string[];
}

/** Which same-file resources set a template kind's parameters, and where. */
const USERS: Record<string, Array<{ kinds: string[]; at: (spec: Record<string, unknown>, type: { kind: string; name: string }) => Array<Array<string | number>> }>> = {};
const typeName = (ref: unknown) => {
  const name = (ref as { name?: unknown } | undefined)?.name;
  return typeof name === 'string' ? name.slice(name.indexOf('/') + 1) : undefined;
};
const sameType = (ref: unknown, type: { kind: string; name: string }) => {
  const kind = (ref as { kind?: unknown } | undefined)?.kind;
  return typeName(ref) === type.name && (kind === undefined || kind === type.kind);
};
const traitPaths = (spec: Record<string, unknown>, type: { kind: string; name: string }) =>
  (Array.isArray(spec.traits) ? spec.traits : []).flatMap((t, i) => (sameType(t, type) ? [['spec', 'traits', i, 'parameters']] : []));
for (const kind of ['ComponentType', 'ClusterComponentType']) {
  USERS[kind] = [
    { kinds: ['Component'], at: (spec, type) => (sameType(spec.componentType, type) ? [['spec', 'parameters']] : []) },
  ];
}
for (const kind of ['Trait', 'ClusterTrait']) {
  USERS[kind] = [{ kinds: ['Component', 'ComponentType', 'ClusterComponentType', 'ReleaseLine'], at: traitPaths }];
}
for (const kind of ['Workflow', 'ClusterWorkflow']) {
  USERS[kind] = [{ kinds: ['Component', 'WorkflowRun'], at: (spec, type) => (sameType(spec.workflow, type) ? [['spec', 'workflow', 'parameters']] : []) }];
}

/** The declaration, CEL uses and same-file values of the parameter at `position`. */
export function getReferences(file: TextDocument, position: Position, includeDeclaration: boolean): Location[] {
  const found = parameterAt(file, file.offsetAt(position));
  if (!found) return [];
  const { declaration, uses } = occurrences(file, found.parameter);
  return [...(includeDeclaration && declaration ? [declaration] : []), ...uses]
    .map((s) => Location.create(file.uri, Range.create(file.positionAt(s[0]), file.positionAt(s[1]))));
}

/** The range and current name of the parameter at `position`, or null when there is none to rename. */
export function prepareRename(file: TextDocument, position: Position): { range: Range; placeholder: string } | null {
  const found = parameterAt(file, file.offsetAt(position));
  if (!found) return null;
  return { range: Range.create(file.positionAt(found.span[0]), file.positionAt(found.span[1])), placeholder: found.parameter.path.at(-1)! };
}

export function rename(file: TextDocument, position: Position, newName: string): WorkspaceEdit | null {
  const found = parameterAt(file, file.offsetAt(position));
  if (!found) return null;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(newName)) {
    throw new ResponseError(0, `'${newName}' is not a valid parameter name: CEL reads it as parameters.${newName}, so use letters, digits and _.`);
  }
  const { declaration, uses } = occurrences(file, found.parameter);
  const edits = [...(declaration ? [declaration] : []), ...uses]
    .map((s) => TextEdit.replace(Range.create(file.positionAt(s[0]), file.positionAt(s[1])), newName));
  return { changes: { [file.uri]: edits } };
}

/** The parameter under the cursor: a schema property key, a `parameters.x` in CEL, or a value set for one. */
function parameterAt(file: TextDocument, offset: number): { parameter: Parameter; span: Span } | undefined {
  const current = isolatedDocuments(file).find((d) => offset >= d.start && offset <= d.end);
  if (!current?.kind) return undefined;
  const text = current.document.getText();
  let doc: Document;
  try { doc = parseDocument(text); } catch { return undefined; }
  const name = doc.getIn(['metadata', 'name']);
  if (typeof name !== 'string') return undefined;

  // In CEL: parameters.a.b
  const region = celExpressions(text).find((r) => offset >= r.start && offset <= (r.end < 0 ? text.length : r.end));
  if (region) {
    const expr = text.slice(region.start, region.end < 0 ? text.length : region.end);
    const tokens = tokenize(expr);
    const i = tokens.findIndex((t) => t.t === 'id' && offset - region.start >= t.s && offset - region.start <= t.e);
    const use = i >= 0 ? parameterUse(expr, tokens, i) : undefined;
    return use ? { parameter: { kind: current.kind, name, ...use }, span: [region.start + tokens[i].s, region.start + tokens[i].e] } : undefined;
  }

  const key = keyAt(doc.contents as YamlNode, offset);
  if (!key) return undefined;
  // A schema property: spec.<section>.openAPIV3Schema.properties.a(.properties.b)*
  const [spec, section, schema, ...rest] = key.path;
  if (spec === 'spec' && (section === 'parameters' || section === 'environmentConfigs') && schema === 'openAPIV3Schema' && rest.length % 2 === 0
    && rest.every((seg, n) => (n % 2 === 0 ? seg === 'properties' : typeof seg === 'string'))) {
    return { parameter: { kind: current.kind, name, section, path: rest.filter((_, n) => n % 2 === 1) as string[] }, span: key.span };
  }
  // A value set for a same-file template's parameter.
  const js = doc.toJS() as { spec?: Record<string, unknown> } | null;
  for (const [templateKind, users] of Object.entries(USERS)) {
    for (const user of users) {
      if (!user.kinds.includes(current.kind)) continue;
      for (const template of templatesIn(file, templateKind)) {
        for (const prefix of user.at(js?.spec ?? {}, template)) {
          if (prefix.every((seg, n) => key.path[n] === seg) && key.path.length > prefix.length) {
            const path = key.path.slice(prefix.length);
            if (path.every((p) => typeof p === 'string')) {
              return { parameter: { ...template, section: 'parameters', path: path as string[] }, span: key.span };
            }
          }
        }
      }
    }
  }
  return undefined;
}

/** `parameters.a.b` / `environmentConfigs.a` at token i (a field of the chain), unless a lambda shadows the root. */
function parameterUse(expr: string, tokens: ReturnType<typeof tokenize>, i: number): { section: Section; path: string[] } | undefined {
  const prev = tokens[i - 1];
  if (prev?.t !== 'op' || (prev.v !== '.' && prev.v !== '.?')) return undefined;
  const chain = chainBefore(tokens, i);
  const head = chain[0];
  if (head?.k !== 'id' || (head.name !== 'parameters' && head.name !== 'environmentConfigs')) return undefined;
  if (!chain.slice(1).every((s) => s.k === 'field')) return undefined;
  if (analyze(expr.slice(0, tokens[i].s)).bindings.some((b) => b.names.includes(head.name))) return undefined;
  return { section: head.name, path: chain.slice(1).map((s) => (s as { name: string }).name) };
}

/** Templates of a kind declared in the file, by name. */
function templatesIn(file: TextDocument, kind: string): Array<{ kind: string; name: string }> {
  return isolatedDocuments(file).flatMap(({ document, kind: k }) => {
    if (k !== kind) return [];
    const name = parseDocument(document.getText()).getIn(['metadata', 'name']);
    return typeof name === 'string' ? [{ kind, name }] : [];
  });
}

/** Every place the parameter appears in the file. */
function occurrences(file: TextDocument, parameter: Parameter): { declaration?: Span; uses: Span[] } {
  let declaration: Span | undefined;
  const uses: Span[] = [];
  for (const { document, kind } of isolatedDocuments(file)) {
    if (!kind) continue;
    const text = document.getText();
    let doc: Document;
    try { doc = parseDocument(text); } catch { continue; }
    const name = doc.getIn(['metadata', 'name']);
    if (kind === parameter.kind && name === parameter.name) {
      declaration = schemaKey(doc, ['spec', parameter.section, 'openAPIV3Schema'], parameter.path);
      for (const region of celExpressions(text)) {
        const end = region.end < 0 ? text.length : region.end;
        const expr = text.slice(region.start, end);
        const tokens = tokenize(expr);
        tokens.forEach((tok, i) => {
          if (tok.t !== 'id') return;
          const use = parameterUse(expr, tokens, i);
          if (use?.section === parameter.section && same(use.path, parameter.path)) uses.push([region.start + tok.s, region.start + tok.e]);
        });
      }
    }
    if (parameter.section !== 'parameters') continue;
    const spec = (doc.toJS() as { spec?: Record<string, unknown> } | null)?.spec ?? {};
    for (const user of USERS[parameter.kind] ?? []) {
      if (!user.kinds.includes(kind)) continue;
      for (const prefix of user.at(spec, parameter)) {
        const span = valueKey(doc, [...prefix, ...parameter.path]);
        if (span) uses.push(span);
      }
    }
  }
  return { declaration, uses };
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The key of a property in the schema at `schemaPath`, following `properties` by name. */
function schemaKey(doc: Document, schemaPath: string[], path: string[]): Span | undefined {
  let node = doc.getIn(schemaPath, true) as YamlNode | undefined;
  let key: YamlNode | undefined;
  for (const name of path) {
    const props = isMap(node) ? (node as YAMLMap).get('properties', true) : undefined;
    if (!isMap(props)) return undefined;
    const pair = props.items.find((p) => isScalar(p.key) && p.key.value === name);
    if (!pair) return undefined;
    key = pair.key as YamlNode;
    node = pair.value as YamlNode;
  }
  return key?.range ? [key.range[0], key.range[1]] : undefined;
}

/** The key at the end of a path of map keys and list indexes. */
function valueKey(doc: Document, path: Array<string | number>): Span | undefined {
  const parent = doc.getIn(path.slice(0, -1), true);
  if (!isMap(parent)) return undefined;
  const pair = parent.items.find((p) => isScalar(p.key) && p.key.value === path.at(-1));
  const key = pair?.key as YamlNode | undefined;
  return key?.range ? [key.range[0], key.range[1]] : undefined;
}

/** The map key at `offset`, with its path of keys and list indexes. */
function keyAt(node: YamlNode | null | undefined, offset: number, path: Array<string | number> = []): { path: Array<string | number>; span: Span } | undefined {
  if (isMap(node)) {
    for (const pair of node.items) {
      if (!isPair(pair) || !isScalar(pair.key)) continue;
      const k = pair.key as YamlNode;
      const keyPath = [...path, String((pair.key as { value: unknown }).value)];
      if (k.range && offset >= k.range[0] && offset <= k.range[1]) return { path: keyPath, span: [k.range[0], k.range[1]] };
      const hit = keyAt(pair.value as YamlNode, offset, keyPath);
      if (hit) return hit;
    }
  } else if (isSeq(node)) {
    for (let i = 0; i < node.items.length; i++) {
      const hit = keyAt(node.items[i] as YamlNode, offset, [...path, i]);
      if (hit) return hit;
    }
  }
  return undefined;
}
