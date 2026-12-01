// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Types of CEL values, from the generated model of OpenChoreo's template
 * contexts and from openAPIV3 schemas (parameters, environmentConfigs), and
 * the type a member chain such as `configurations.toConfigFileList()[0]` has.
 */
import base from '../celModel.generated.json';
import v14 from '../celModel.1.4.generated.json';
import { BASE_VERSION, type SchemaVersion } from '../../openchoreoVersion';
import { METHODS, NAMESPACES, GLOBALS } from './catalog';
import type { Segment } from './scan';

type ModelType = string | { list: ModelType } | { map: ModelType } | { optional: ModelType } | { fields: Record<string, ModelField> };
interface ModelField { type: ModelType; doc?: string }
type Schema = Record<string, unknown>;

export type CelType =
  | { k: 'prim'; name: string }
  | { k: 'list'; elem: CelType }
  | { k: 'map'; value: CelType; keys?: Array<{ name: string; doc?: string }> }
  | { k: 'optional'; inner: CelType }
  | { k: 'object'; name?: string; fields: Record<string, ModelField> }
  | { k: 'record'; name: string; fields: Record<string, Variable> }
  | { k: 'schema'; node: Schema; root: Schema }
  | { k: 'namespace'; name: string };

export const DYN: CelType = { k: 'prim', name: 'dyn' };
const prim = (name: string): CelType => ({ k: 'prim', name });

export interface Variable { type: CelType; doc?: string }

/** Schemas the in-document `parameters` / `environmentConfigs` variables follow. */
export interface SchemaSources { parameters?: Schema; environmentConfigs?: Schema }

interface Model {
  source: string;
  types: Record<string, { doc?: string; fields: Record<string, ModelField> }>;
  contexts: Record<string, Record<string, ModelField>>;
  macros: Record<string, Record<string, { args: number; returns: ModelType; doc?: string }>>;
  functions: Array<{ name: string; args: string; doc: string }>;
}
const MODELS: Record<SchemaVersion, Model> = { '1.3': base as unknown as Model, '1.4': v14 as unknown as Model };

let TYPES: Model['types'];
let CONTEXTS: Model['contexts'];
let MACROS: Model['macros'];
export let OC_FUNCTIONS: Model['functions'];
export let MODEL_SOURCE: string;

/** Switch to the CEL model of an OpenChoreo version. */
export function useCelModel(version: SchemaVersion): void {
  const model = MODELS[version] ?? MODELS[BASE_VERSION];
  ({ types: TYPES, contexts: CONTEXTS, macros: MACROS, functions: OC_FUNCTIONS, source: MODEL_SOURCE } = model);
}
useCelModel(BASE_VERSION);

/** True when the current model has the context (1.4 adds `endpoint`). */
export function hasContext(context: string): boolean {
  return context in CONTEXTS;
}

export function fromModel(t: ModelType, schemas: SchemaSources = {}): CelType {
  if (typeof t === 'string') {
    if (t.startsWith('schema:')) {
      const schema = schemas[t.slice('schema:'.length) as keyof SchemaSources];
      return schema ? { k: 'schema', node: schema, root: schema } : { k: 'map', value: DYN };
    }
    if (TYPES[t]) return { k: 'object', name: t.split('.').pop(), fields: TYPES[t].fields };
    return prim(t);
  }
  if ('list' in t) return { k: 'list', elem: fromModel(t.list, schemas) };
  if ('map' in t) return { k: 'map', value: fromModel(t.map, schemas) };
  if ('optional' in t) return { k: 'optional', inner: fromModel(t.optional, schemas) };
  return { k: 'object', fields: t.fields };
}

/** The variables of a context (component, trait, resource, project, workflow). */
export function contextVariables(context: string, schemas: SchemaSources): Record<string, Variable> {
  return Object.fromEntries(Object.entries(CONTEXTS[context] ?? {}).map(([name, f]) => [name, { type: fromModel(f.type, schemas), doc: f.doc }]));
}

/** The helper macros callable on a context variable, e.g. configurations.toVolumes(). */
export function macrosOf(receiver: string): Record<string, { args: number; type: CelType; doc?: string }> {
  return Object.fromEntries(Object.entries(MACROS[receiver] ?? {}).map(([name, m]) => [name, { args: m.args, type: fromModel(m.returns), doc: m.doc }]));
}

function resolveRef(node: Schema, root: Schema): Schema {
  const ref = typeof node.$ref === 'string' ? /^#\/(?:\$defs|definitions)\/(.+)$/.exec(node.$ref) : null;
  const defs = (root.$defs ?? root.definitions) as Record<string, Schema> | undefined;
  return ref && defs?.[ref[1]] ? defs[ref[1]] : node;
}

/** A schema node as a CEL type: objects keep their schema, so their properties complete. */
function fromSchema(node: Schema, root: Schema): CelType {
  const n = resolveRef(node, root);
  switch (n.type) {
    case 'string': return prim('string');
    case 'integer': return prim('int');
    case 'number': return prim('double');
    case 'boolean': return prim('bool');
    case 'array': return { k: 'list', elem: n.items && typeof n.items === 'object' ? fromSchema(n.items as Schema, root) : DYN };
    case 'object':
      if (!n.properties && n.additionalProperties && typeof n.additionalProperties === 'object') {
        return { k: 'map', value: fromSchema(n.additionalProperties as Schema, root) };
      }
      return { k: 'schema', node: n, root };
    default:
      return n.properties ? { k: 'schema', node: n, root } : DYN;
  }
}

/** The fields of an object type, in declaration order. */
export function fieldsOf(t: CelType): Array<{ name: string; type: CelType; doc?: string }> {
  if (t.k === 'object') return Object.entries(t.fields).map(([name, f]) => ({ name, type: fromModel(f.type), doc: f.doc }));
  if (t.k === 'record') return Object.entries(t.fields).map(([name, f]) => ({ name, ...f }));
  if (t.k === 'schema') {
    const props = (t.node.properties ?? {}) as Record<string, Schema>;
    return Object.entries(props).map(([name, p]) => {
      const resolved = resolveRef(p, t.root);
      return { name, type: fromSchema(resolved, t.root), doc: describeSchema(resolved) };
    });
  }
  return [];
}

function describeSchema(node: Schema): string | undefined {
  const parts = [node.description as string | undefined];
  if (node.default !== undefined) parts.push(`Default: \`${JSON.stringify(node.default)}\``);
  if (Array.isArray(node.enum)) parts.push(`One of: ${node.enum.map((v) => `\`${v}\``).join(', ')}`);
  return parts.filter(Boolean).join('\n\n') || undefined;
}

export function memberType(t: CelType, name: string): CelType {
  if (t.k === 'optional') return { k: 'optional', inner: memberType(t.inner, name) };
  if (t.k === 'map') return t.value;
  const field = fieldsOf(t).find((f) => f.name === name);
  if (field) return field.type;
  if (t.k === 'schema' && t.node.additionalProperties && typeof t.node.additionalProperties === 'object') {
    return fromSchema(t.node.additionalProperties as Schema, t.root);
  }
  return DYN;
}

/** What iterating a value yields: list elements, map keys. */
export function elementOf(t: CelType): CelType {
  if (t.k === 'list') return t.elem;
  if (t.k === 'map' || t.k === 'schema' || t.k === 'object' || t.k === 'record') return prim('string');
  return DYN;
}

/** The value half of a two-variable comprehension: list elements, map values. */
export function valueOf(t: CelType): CelType {
  if (t.k === 'list') return t.elem;
  if (t.k === 'map') return t.value;
  return DYN;
}

/** forEach yields list elements, or `{key, value}` entries of a map in key order. */
export function forEachItem(t: CelType): CelType {
  if (t.k === 'list') return t.elem;
  if (t.k === 'map' || t.k === 'schema' || t.k === 'object' || t.k === 'record') {
    return {
      k: 'record', name: 'entry',
      fields: {
        key: { type: prim('string'), doc: 'The map key (entries come in key order).' },
        value: { type: t.k === 'map' ? t.value : DYN, doc: 'The map value.' },
      },
    };
  }
  return DYN;
}

export function label(t: CelType): string {
  switch (t.k) {
    case 'prim': return t.name;
    case 'list': return `list<${label(t.elem)}>`;
    case 'map': return `map<string, ${label(t.value)}>`;
    case 'optional': return `optional<${label(t.inner)}>`;
    case 'object': return t.name ?? 'object';
    case 'record': return t.name;
    case 'schema': return 'object';
    case 'namespace': return t.name;
  }
}

/** A result type from the catalog's `returns` notation. */
function returnType(returns: string | undefined, receiver: CelType): CelType {
  switch (returns) {
    case undefined: return DYN;
    case 'same': return receiver;
    case 'elem': return receiver.k === 'list' && receiver.elem.k === 'list' ? receiver.elem : receiver;
    case 'inner': return receiver.k === 'optional' ? receiver.inner : DYN;
    case 'optional-elem': return { k: 'optional', inner: receiver.k === 'list' ? receiver.elem : DYN };
    case 'list': return { k: 'list', elem: DYN };
    case 'map': return { k: 'map', value: DYN };
    case 'optional': return { k: 'optional', inner: DYN };
    case 'list<string>': return { k: 'list', elem: prim('string') };
    case 'list<int>': return { k: 'list', elem: prim('int') };
    default: return prim(returns);
  }
}

/** The kind of receiver a method table applies to. */
export function receiverKind(t: CelType): 'list' | 'map' | 'string' | 'optional' | undefined {
  if (t.k === 'list') return 'list';
  // Typed objects are maps at run time, but their fields are what matters: no map methods.
  if (t.k === 'map') return 'map';
  if (t.k === 'optional') return 'optional';
  if (t.k === 'prim' && t.name === 'string') return 'string';
  return undefined;
}

/** The type of a member chain, given the variables in scope. */
export function evaluate(chain: Segment[], scope: Record<string, Variable>): CelType {
  if (chain.length === 0) return DYN;
  const [head, ...rest] = chain;
  if (head.k !== 'id') return DYN;
  let type: CelType;
  let i = 0;
  if (head.name === '') {
    // A global function call: oc_merge(…), string(…), …
    const call = rest[0];
    const fn = call?.k === 'call' ? GLOBALS.find((g) => g.name === call.name) : undefined;
    type = call?.k === 'call' && call.name === 'oc_merge' ? { k: 'map', value: DYN } : returnType(fn?.returns, DYN);
    i = 1;
  } else if (scope[head.name]) {
    type = scope[head.name].type;
  } else if (NAMESPACES[head.name]) {
    type = { k: 'namespace', name: head.name };
  } else {
    return DYN;
  }
  for (const seg of rest.slice(i)) {
    if (seg.k === 'field') {
      if (type.k === 'namespace') type = DYN;
      else if (seg.optional) type = { k: 'optional', inner: memberType(type.k === 'optional' ? type.inner : type, seg.name) };
      else type = memberType(type, seg.name);
    } else if (seg.k === 'call') {
      if (type.k === 'namespace') {
        const ns = type.name;
        type = returnType(NAMESPACES[ns].functions.find((f) => f.name === seg.name)?.returns, DYN);
        continue;
      }
      const macro = head.name && chain.length >= 2 && chain[1] === seg ? macrosOf(head.name)[seg.name] : undefined;
      if (macro) { type = macro.type; continue; }
      const kind = receiverKind(type);
      const method = kind ? METHODS[kind].find((m) => m.name === seg.name) : undefined;
      type = returnType(method?.returns, type);
    } else if (seg.k === 'index') {
      type = type.k === 'list' ? type.elem
        : type.k === 'map' ? (seg.optional ? { k: 'optional', inner: type.value } : type.value)
        : type.k === 'schema' || type.k === 'object' || type.k === 'record' ? indexByLiteral(type, seg)
        : DYN;
    }
  }
  return type;
}

/** `obj['field']` on an object or schema type: the field's type. */
function indexByLiteral(t: CelType, seg: Extract<Segment, { k: 'index' }>): CelType {
  const key = seg.args.length === 1 && seg.args[0].t === 'str' ? seg.args[0].v : undefined;
  const type = key !== undefined ? memberType(t, key) : DYN;
  return seg.optional ? { k: 'optional', inner: type } : type;
}
