// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Hover documentation: keys from the CRD schemas and the schemas sections
 * take from other resources (parameters, environment configs), reference
 * values (which kind, whether it exists, a type's parameters), and the names
 * in CEL expressions (variables, fields, helpers, functions).
 */
import { Hover, MarkupKind, Position, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { JsonSchema } from '../schemas/schemaLoader';
import { celVariables, withBindings } from '../completion/cel';
import { GLOBALS, METHODS, NAMESPACES } from '../completion/cel/catalog';
import { analyze, celExpressions, chainBefore, tokenize } from '../completion/cel/scan';
import { evaluate, fieldsOf, label, macrosOf, OC_FUNCTIONS, receiverKind } from '../completion/cel/types';
import { dynamicContext, type CompletionData } from '../completion/context';
import { ITEM, readCursor, type PathSegment } from '../completion/cursor';
import { nodeAt, normalize, type Node, type Schema } from '../completion/schemaWalk';

export interface HoverData extends CompletionData {
  kind?: string;
}

/** Where a reference was looked for: the document's namespace when it names one. */
const namespaceLabel = (ctx: { doc: Record<string, unknown> }) => {
  const ns = (ctx.doc.metadata as { namespace?: unknown } | undefined)?.namespace;
  return typeof ns === 'string' && ns ? `namespace '${ns}'` : 'the current namespace';
};

const markdown = (lines: string[], range?: Range): Hover => ({ contents: { kind: MarkupKind.Markdown, value: lines.join('\n') }, range });

export function getHoverInfo(document: TextDocument, position: Position, schema: JsonSchema, data: HoverData = {}): Hover | null {
  const kind = data.kind ?? (schema as { 'x-openchoreo-kind'?: string })['x-openchoreo-kind'];
  const offset = document.offsetAt(position);
  const cel = celHover(document, offset, kind);
  if (cel !== undefined) return cel;

  const lines = document.getText().split('\n');
  const line = lines[position.line] ?? '';
  const cursor = readCursor(lines, position.line, line.length);
  if (cursor.mode !== 'value' || !cursor.key) return null;
  const keyEnd = keyEndColumn(line, cursor.col);
  const ctx = dynamicContext(document, position, kind ?? '', data.resourceNames ?? {}, data.resourceSchemas ?? {}, data);
  const root: Node = { schema: schema as Schema, root: schema as Schema };
  const node = nodeAt(root, cursor.path, ctx.dynamic);
  if (!node) return null;

  if (position.character >= cursor.col && position.character <= keyEnd) {
    const parent = nodeAt(root, cursor.path.slice(0, -1), ctx.dynamic);
    const required = !!parent && (normalize(parent).schema.required ?? []).includes(cursor.key);
    return keyHover(cursor.path, normalize(node), required);
  }
  const value = line.slice(cursor.start).replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');
  if (!value || position.character < cursor.start) return null;
  return valueHover(value, normalize(node), cursor.siblings, ctx);
}

/** The column after a key (and its quotes), from the column it starts at. */
function keyEndColumn(line: string, start: number): number {
  const quote = line[start];
  if (quote === '"' || quote === "'") return line.indexOf(quote, start + 1) + 1;
  const colon = line.indexOf(':', start);
  return colon < 0 ? line.length : colon;
}

/** `spec.traits[].name` */
function formatPath(path: PathSegment[]): string {
  return path.reduce((out, seg) => (seg === ITEM ? `${out}[]` : out ? `${out}.${seg}` : seg), '');
}

function typeLabel(s: Schema): string {
  if (s.type === 'array') return `${s.items ? typeLabel(s.items) : 'any'}[]`;
  if (s.type === 'object' && !s.properties && s.additionalProperties && typeof s.additionalProperties === 'object') return `map of ${typeLabel(s.additionalProperties)}`;
  return s.type ?? (s.properties ? 'object' : 'any');
}

function keyHover(path: PathSegment[], node: Node, required: boolean): Hover {
  const s = node.schema;
  const parts = [`**${formatPath(path)}**: \`${typeLabel(s)}\`${required ? ' · required' : ''}`];
  if (s.description) parts.push('', s.description);
  const constraints = constraintsOf(s);
  if (constraints.length) parts.push('', '**Constraints:**', ...constraints.map((c) => `- ${c}`));
  if (s.default !== undefined) parts.push('', `**Default:** \`${JSON.stringify(s.default)}\``);
  if (s.enum?.length) parts.push('', `**Allowed values:** ${s.enum.map((v) => `\`${v}\``).join(', ')}`);
  if (s['x-openchoreo-ref']) parts.push('', `References a ${s['x-openchoreo-ref'].split('+').map((k) => `\`${k}\``).join(' or ')}.`);
  if (node.source) parts.push('', `*From ${node.source}*`);
  return markdown(parts);
}

function constraintsOf(s: Schema): string[] {
  const out: string[] = [];
  const n = s as Record<string, unknown>;
  if (n.minLength !== undefined) out.push(`Min length: ${n.minLength}`);
  if (n.maxLength !== undefined) out.push(`Max length: ${n.maxLength}`);
  if (n.minimum !== undefined) out.push(`Minimum: ${n.minimum}`);
  if (n.maximum !== undefined) out.push(`Maximum: ${n.maximum}`);
  if (n.minItems !== undefined) out.push(`Min items: ${n.minItems}`);
  if (n.maxItems !== undefined) out.push(`Max items: ${n.maxItems}`);
  if (s.pattern) out.push(`Pattern: \`${s.pattern}\``);
  if (n.format) out.push(`Format: ${n.format}`);
  return out;
}

const TYPE_KINDS = new Set(['ComponentType', 'ClusterComponentType', 'Trait', 'ClusterTrait', 'Workflow', 'ClusterWorkflow',
  'ProjectType', 'ClusterProjectType', 'ResourceType', 'ClusterResourceType']);

/** A reference value: its kind, whether it is known, and for types their parameters. */
function valueHover(value: string, node: Node, siblings: Array<{ key: string; value: string }>, ctx: ReturnType<typeof dynamicContext>): Hover | null {
  const s = node.schema;
  const ref = s['x-openchoreo-ref'];
  if (ref && !value.includes('${')) {
    const declared = siblings.find((x) => x.key === 'kind')?.value.replace(/^["']|["']$/g, '');
    const all = ref.split('+');
    const kinds = declared && all.includes(declared) ? [declared] : all;
    const found = kinds.find((k) => ctx.names[k]?.includes(value));
    const parts = [`**${value}** — ${found ? `\`${found}\`` : kinds.map((k) => `\`${k}\``).join(' or ')}`];
    if (!found && kinds.every((k) => ctx.names[k] !== undefined)) parts.push('', `No ${kinds.join(' or ')} with this name in ${namespaceLabel(ctx)} or this file.`);
    const typeKinds = (found ? [found] : kinds).filter((k) => TYPE_KINDS.has(k));
    const name = value.includes('/') ? value.slice(value.indexOf('/') + 1) : value;
    const params = typeKinds.length ? ctx.dynamic.typeSchema(typeKinds, name, 'parameters') : undefined;
    const props = Object.entries(normalize(params ?? { schema: {}, root: {} }).schema.properties ?? {});
    if (props.length) {
      parts.push('', '**Parameters:**', ...props.slice(0, 12).map(([p, v]) => {
        const t = normalize({ schema: v, root: params!.root }).schema;
        return `- \`${p}\` ${typeLabel(t)}${t.default !== undefined && typeof t.default !== 'object' ? ` (default \`${t.default}\`)` : ''}`;
      }));
      if (props.length > 12) parts.push(`- … ${props.length - 12} more`);
    }
    return markdown(parts);
  }
  if (s.enum?.length) return markdown([`**${value}**`, '', `One of: ${s.enum.map((v) => `\`${v}\``).join(', ')}`]);
  return null;
}

/** Hover for a name in a CEL expression; undefined when the offset is not in one. */
function celHover(document: TextDocument, offset: number, kind: string | undefined): Hover | null | undefined {
  const text = document.getText();
  const region = celExpressions(text).find((r) => offset >= r.start && offset <= (r.end < 0 ? text.length : r.end));
  if (!region) return undefined;
  const vars = celVariables(text, region.start, kind);
  if (!vars) return null;
  const expr = text.slice(region.start, region.end < 0 ? text.length : region.end);
  const tokens = tokenize(expr);
  const rel = offset - region.start;
  const i = tokens.findIndex((t) => t.t === 'id' && rel >= t.s && rel <= t.e);
  if (i < 0) return null;
  const tok = tokens[i];
  const range = { start: document.positionAt(region.start + tok.s), end: document.positionAt(region.start + tok.e) };
  const scope = withBindings(vars, analyze(expr.slice(0, tok.s)).bindings);
  const prev = tokens[i - 1];
  const call = tokens[i + 1]?.t === 'op' && tokens[i + 1].v === '(';
  const doc = (title: string, text?: string) => markdown(text ? [title, '', text] : [title], range);

  if (prev?.t === 'op' && (prev.v === '.' || prev.v === '.?')) {
    const chain = chainBefore(tokens, i - 2);
    const receiver = evaluate(chain, scope);
    if (receiver.k === 'namespace') {
      const fn = NAMESPACES[receiver.name].functions.find((f) => f.name === tok.v);
      return fn ? doc(`**${receiver.name}.${fn.name}**${fn.returns ? `: \`${fn.returns}\`` : ''}`, fn.doc) : null;
    }
    if (call) {
      const root = chain.length === 1 && chain[0].k === 'id' ? chain[0].name : undefined;
      const macro = root ? macrosOf(root)[tok.v] : undefined;
      if (macro) return doc(`**${root}.${tok.v}()**: \`${label(macro.type)}\``, macro.doc ?? 'OpenChoreo helper.');
      const kindOf = receiverKind(receiver);
      const method = (kindOf ? METHODS[kindOf] : Object.values(METHODS).flat()).find((m) => m.name === tok.v);
      return method ? doc(`**${tok.v}**`, method.doc) : null;
    }
    const field = fieldsOf(receiver.k === 'optional' ? receiver.inner : receiver).find((f) => f.name === tok.v);
    return field ? doc(`**${tok.v}**: \`${label(field.type)}\``, field.doc) : null;
  }
  if (call) {
    const oc = OC_FUNCTIONS.find((f) => f.name === tok.v);
    if (oc) return doc(`**${oc.name}**(${oc.args})`, oc.doc);
    const fn = GLOBALS.find((f) => f.name === tok.v);
    return fn ? doc(`**${fn.name}**${fn.returns ? `: \`${fn.returns}\`` : ''}`, fn.doc) : null;
  }
  if (NAMESPACES[tok.v]) return doc(`**${tok.v}**`, NAMESPACES[tok.v].doc);
  const variable = scope[tok.v];
  return variable ? doc(`**${tok.v}**: \`${label(variable.type)}\``, variable.doc) : null;
}
