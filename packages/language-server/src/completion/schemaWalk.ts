// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Walking a JSON Schema along a cursor path, through `$ref`s, `allOf` /
 * `anyOf` / `oneOf`, list items and maps (`additionalProperties`), and into
 * sections whose schema comes from another resource: a Component's
 * `spec.parameters` from its ComponentType, a ReleaseBinding's environment
 * configs from its component's type and traits, and so on.
 */
import { ITEM, type PathSegment } from './cursor';
import { JSON_SCHEMA_META } from './metaSchema';
import k8s from './k8sSchemas.generated.json';

export type Schema = Record<string, unknown> & {
  type?: string;
  description?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  additionalProperties?: boolean | Schema;
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  pattern?: string;
  'x-openchoreo-ref'?: string;
};

/** A schema node and the document its `$ref`s resolve against. */
export interface Node {
  schema: Schema;
  root: Schema;
  /** Where the node came from, for item details: `ComponentType deployment/service`. */
  source?: string;
}

function resolveRef(schema: Schema, root: Schema): Schema {
  const ref = typeof schema.$ref === 'string' ? /^#\/(?:\$defs|definitions)\/(.+)$/.exec(schema.$ref) : null;
  const defs = (root.$defs ?? root.definitions) as Record<string, Schema> | undefined;
  return ref && defs?.[ref[1]] ? defs[ref[1]] : schema;
}

/** The node with `$ref` resolved and `allOf` / `anyOf` / `oneOf` variants merged into one. */
export function normalize(node: Node): Node {
  let schema = resolveRef(node.schema, node.root);
  const variants = ['allOf', 'anyOf', 'oneOf'].flatMap((k) => (Array.isArray(schema[k]) ? (schema[k] as Schema[]) : []));
  if (variants.length) {
    const merged: Schema = { ...schema, properties: { ...(schema.properties ?? {}) } };
    for (const v of variants.map((v) => resolveRef(v, node.root))) {
      Object.assign(merged.properties!, v.properties ?? {});
      merged.type ??= v.type;
      if (v.items && !merged.items) merged.items = v.items;
      if (v.enum) merged.enum = [...(merged.enum ?? []), ...v.enum];
      if (v.required) merged.required = [...(merged.required ?? []), ...v.required];
    }
    if (!Object.keys(merged.properties!).length) delete merged.properties;
    schema = merged;
  }
  return { ...node, schema };
}

/** One step down: a property, a list item, or a map value. */
export function step(node: Node, seg: PathSegment): Node | undefined {
  const { schema, root } = normalize(node);
  if (seg === ITEM) return schema.items ? { ...node, schema: schema.items, root } : undefined;
  const prop = schema.properties?.[seg];
  if (prop) return { ...node, schema: prop, root };
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    return { ...node, schema: schema.additionalProperties, root };
  }
  return undefined;
}

/** Live and same-file data for sections whose schema comes from another resource. */
export interface DynamicContext {
  kind: string;
  /** The YAML document as data (may be partial while typing). */
  doc: Record<string, unknown>;
  /** The list items on the cursor's path, innermost last, as data. */
  itemAt: (path: PathSegment[]) => Record<string, unknown> | undefined;
  /** parameters / environmentConfigs schema of a type-like resource, by kind and name. */
  typeSchema: (kinds: string[], name: string, section: 'parameters' | 'environmentConfigs') => Node | undefined;
  /** Every schema of a section across the given kinds, merged (when the exact one is unknown). */
  mergedSchemas: (kinds: string[], section: 'parameters' | 'environmentConfigs') => Node | undefined;
  details: ResourceDetails;
}

/** What the extension knows about resources beyond their names. */
export interface ResourceDetails {
  components?: Record<string, {
    project?: string;
    componentType?: { kind?: string; name: string };
    workflow?: { kind?: string; name: string };
    traits?: Array<{ kind?: string; name: string; instanceName?: string }>;
  }>;
  projects?: Record<string, { type?: { kind?: string; name: string } }>;
  resources?: Record<string, { project?: string; type?: { kind?: string; name: string } }>;
  /** OpenChoreo 1.4+. */
  endpoints?: Record<string, { project?: string; type?: { kind?: string; name: string } }>;
}

const get = (obj: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

const TYPE_KINDS = {
  component: ['ComponentType', 'ClusterComponentType'],
  project: ['ProjectType', 'ClusterProjectType'],
  resource: ['ResourceType', 'ClusterResourceType'],
  trait: ['Trait', 'ClusterTrait'],
  workflow: ['Workflow', 'ClusterWorkflow'],
  endpoint: ['EndpointType', 'ClusterEndpointType'],
};

/** A Component names its type as `<workloadType>/<name>`. */
const typeName = (ref: string) => (ref.includes('/') ? ref.slice(ref.indexOf('/') + 1) : ref);
const kindsOf = (declared: unknown, all: string[]) => (str(declared) && all.includes(declared as string) ? [declared as string] : all);

/** A schema for a section of a referenced type: `{kind?, name}` → its parameters or environmentConfigs. */
function fromRef(ctx: DynamicContext, ref: unknown, all: string[], section: 'parameters' | 'environmentConfigs'): Node | undefined {
  const name = str(get(ref, 'name'));
  return name ? ctx.typeSchema(kindsOf(get(ref, 'kind'), all), typeName(name), section) : undefined;
}

/** A mapping of trait instance names to each trait's environmentConfigs schema. */
function traitInstances(ctx: DynamicContext, traits: Array<{ kind?: string; name: string; instanceName?: string }>): Node | undefined {
  const properties: Record<string, Schema> = {};
  for (const t of traits) {
    if (!t.instanceName) continue;
    const node = ctx.typeSchema(kindsOf(t.kind, TYPE_KINDS.trait), t.name, 'environmentConfigs');
    properties[t.instanceName] = node
      ? { ...node.schema, description: `Environment configs of trait ${t.name} (instance ${t.instanceName}).`, $defs: node.root.$defs }
      : { type: 'object', description: `Trait ${t.name} (instance ${t.instanceName}).` };
  }
  return Object.keys(properties).length ? { schema: { type: 'object', properties }, root: { type: 'object' }, source: 'traits of the component' } : undefined;
}

interface Attachment {
  kinds: string[];
  /** Path of the section, `*` matching any segment. */
  path: PathSegment[];
  schema: (ctx: DynamicContext, path: PathSegment[]) => Node | undefined;
}

const component = (ctx: DynamicContext) => {
  const name = str(get(ctx.doc, 'spec', 'owner', 'componentName'));
  return name ? ctx.details.components?.[name] : undefined;
};

/** Sections whose schema is defined elsewhere. */
const ATTACHMENTS: Attachment[] = [
  { kinds: ['Component'], path: ['spec', 'parameters'], schema: (ctx) => fromRef(ctx, get(ctx.doc, 'spec', 'componentType'), TYPE_KINDS.component, 'parameters') },
  { kinds: ['Component'], path: ['spec', 'workflow', 'parameters'], schema: (ctx) => fromRef(ctx, get(ctx.doc, 'spec', 'workflow'), TYPE_KINDS.workflow, 'parameters') ?? ctx.mergedSchemas(TYPE_KINDS.workflow, 'parameters') },
  { kinds: ['WorkflowRun'], path: ['spec', 'workflow', 'parameters'], schema: (ctx) => fromRef(ctx, get(ctx.doc, 'spec', 'workflow'), TYPE_KINDS.workflow, 'parameters') },
  { kinds: ['Component', 'ComponentType', 'ClusterComponentType'], path: ['spec', 'traits', ITEM, 'parameters'], schema: (ctx, path) => fromRef(ctx, ctx.itemAt(path), TYPE_KINDS.trait, 'parameters') ?? ctx.mergedSchemas(TYPE_KINDS.trait, 'parameters') },
  { kinds: ['ComponentType', 'ClusterComponentType'], path: ['spec', 'traits', ITEM, 'environmentConfigs'], schema: (ctx, path) => fromRef(ctx, ctx.itemAt(path), TYPE_KINDS.trait, 'environmentConfigs') },
  { kinds: ['Project'], path: ['spec', 'parameters'], schema: (ctx) => fromRef(ctx, get(ctx.doc, 'spec', 'type'), TYPE_KINDS.project, 'parameters') },
  { kinds: ['Resource'], path: ['spec', 'parameters'], schema: (ctx) => fromRef(ctx, get(ctx.doc, 'spec', 'type'), TYPE_KINDS.resource, 'parameters') },
  {
    kinds: ['ReleaseBinding'], path: ['spec', 'componentTypeEnvironmentConfigs'],
    schema: (ctx) => fromRef(ctx, component(ctx)?.componentType, TYPE_KINDS.component, 'environmentConfigs') ?? ctx.mergedSchemas(TYPE_KINDS.component, 'environmentConfigs'),
  },
  {
    kinds: ['ReleaseBinding'], path: ['spec', 'traitEnvironmentConfigs'],
    schema: (ctx) => {
      const traits = component(ctx)?.traits;
      if (traits?.length) return traitInstances(ctx, traits);
      const merged = ctx.mergedSchemas(TYPE_KINDS.trait, 'environmentConfigs');
      return merged ? { ...merged, schema: { type: 'object', additionalProperties: merged.schema } } : undefined;
    },
  },
  {
    kinds: ['ProjectReleaseBinding'], path: ['spec', 'environmentConfigs'],
    schema: (ctx) => {
      const project = str(get(ctx.doc, 'spec', 'owner', 'projectName'));
      return fromRef(ctx, project ? ctx.details.projects?.[project]?.type : undefined, TYPE_KINDS.project, 'environmentConfigs') ?? ctx.mergedSchemas(TYPE_KINDS.project, 'environmentConfigs');
    },
  },
  {
    kinds: ['ResourceReleaseBinding'], path: ['spec', 'resourceTypeEnvironmentConfigs'],
    schema: (ctx) => {
      const resource = str(get(ctx.doc, 'spec', 'owner', 'resourceName'));
      return fromRef(ctx, resource ? ctx.details.resources?.[resource]?.type : undefined, TYPE_KINDS.resource, 'environmentConfigs') ?? ctx.mergedSchemas(TYPE_KINDS.resource, 'environmentConfigs');
    },
  },
  // OpenChoreo 1.4: a release line overrides its component's parameters, traits and build.
  { kinds: ['ReleaseLine'], path: ['spec', 'parameters'], schema: (ctx) => fromRef(ctx, component(ctx)?.componentType, TYPE_KINDS.component, 'parameters') ?? ctx.mergedSchemas(TYPE_KINDS.component, 'parameters') },
  { kinds: ['ReleaseLine'], path: ['spec', 'workflow', 'parameters'], schema: (ctx) => fromRef(ctx, component(ctx)?.workflow, TYPE_KINDS.workflow, 'parameters') ?? ctx.mergedSchemas(TYPE_KINDS.workflow, 'parameters') },
  { kinds: ['ReleaseLine'], path: ['spec', 'traits', ITEM, 'parameters'], schema: (ctx, path) => fromRef(ctx, ctx.itemAt(path), TYPE_KINDS.trait, 'parameters') ?? ctx.mergedSchemas(TYPE_KINDS.trait, 'parameters') },
  { kinds: ['Endpoint'], path: ['spec', 'parameters'], schema: (ctx) => fromRef(ctx, get(ctx.doc, 'spec', 'type'), TYPE_KINDS.endpoint, 'parameters') ?? ctx.mergedSchemas(TYPE_KINDS.endpoint, 'parameters') },
  {
    kinds: ['EndpointReleaseBinding'], path: ['spec', 'endpointTypeEnvironmentConfigs'],
    schema: (ctx) => {
      const endpoint = str(get(ctx.doc, 'spec', 'owner', 'endpointName'));
      return fromRef(ctx, endpoint ? ctx.details.endpoints?.[endpoint]?.type : undefined, TYPE_KINDS.endpoint, 'environmentConfigs') ?? ctx.mergedSchemas(TYPE_KINDS.endpoint, 'environmentConfigs');
    },
  },
  // Schemas that types declare for their users: JSON Schema keywords.
  ...['ComponentType', 'ClusterComponentType', 'Trait', 'ClusterTrait', 'ResourceType', 'ClusterResourceType', 'ProjectType', 'ClusterProjectType', 'Workflow', 'ClusterWorkflow', 'EndpointType', 'ClusterEndpointType']
    .flatMap((k) => ['parameters', 'environmentConfigs'].map((section): Attachment => ({
      kinds: [k], path: ['spec', section, 'openAPIV3Schema'], schema: () => ({ schema: JSON_SCHEMA_META, root: JSON_SCHEMA_META, source: 'JSON Schema' }),
    }))),
];

const K8S_ROOT: Schema = { definitions: k8s.definitions as Record<string, Schema> };
const K8S_KINDS = k8s.kinds as Array<{ apiVersion: string; kind: string; ref: string }>;

/**
 * The schema of a Kubernetes resource template, from its own apiVersion and
 * kind; before the kind is set, an object that offers the known kinds.
 */
export function templateSchema(template: unknown): Node {
  const kind = str(get(template, 'kind'));
  const apiVersion = str(get(template, 'apiVersion'));
  const known = K8S_KINDS.find((k) => k.kind === kind && (!apiVersion || k.apiVersion === apiVersion)) ?? K8S_KINDS.find((k) => k.kind === kind);
  if (known) {
    const schema = resolveRef({ $ref: `#/definitions/${known.ref}` }, K8S_ROOT);
    const properties = { ...(schema.properties ?? {}) };
    properties.apiVersion = { ...properties.apiVersion, enum: [known.apiVersion] };
    properties.kind = { ...properties.kind, enum: [known.kind] };
    return { schema: { ...schema, properties }, root: K8S_ROOT, source: `Kubernetes ${known.apiVersion} ${known.kind}` };
  }
  const schema: Schema = {
    type: 'object',
    description: 'A Kubernetes resource the template renders.',
    properties: {
      apiVersion: { type: 'string', enum: [...new Set(K8S_KINDS.map((k) => k.apiVersion))], description: 'API version of the resource.' },
      kind: { type: 'string', enum: K8S_KINDS.map((k) => k.kind), description: 'Kind of the resource.' },
      metadata: { $ref: '#/definitions/io.k8s.apimachinery.pkg.apis.meta.v1.ObjectMeta' },
      spec: { type: 'object', description: 'The resource spec; set kind first for its fields.' },
    },
  };
  return { schema, root: K8S_ROOT, source: 'Kubernetes' };
}

/** Templates of Kubernetes resources, by the kinds that hold them. */
const TEMPLATES: Attachment[] = [
  { kinds: ['ComponentType', 'ClusterComponentType', 'ResourceType', 'ClusterResourceType', 'ProjectType', 'ClusterProjectType', 'Workflow', 'ClusterWorkflow', 'EndpointType', 'ClusterEndpointType'], path: ['spec', 'resources', ITEM, 'template'] },
  { kinds: ['Trait', 'ClusterTrait'], path: ['spec', 'creates', ITEM, 'template'] },
].map((a) => ({ ...a, schema: (ctx: DynamicContext, path: PathSegment[]) => templateSchema(get(ctx.itemAt(path), 'template')) }));
ATTACHMENTS.push(
  ...TEMPLATES,
  { kinds: ['Workflow', 'ClusterWorkflow'], path: ['spec', 'runTemplate'], schema: (ctx) => templateSchema(get(ctx.doc, 'spec', 'runTemplate')) },
);

const matches = (pattern: PathSegment[], path: PathSegment[]) => pattern.length === path.length && pattern.every((p, i) => p === '*' || p === path[i]);

/** The schema node at `path` in a document of `kind`, or undefined if the path leaves the schema. */
export function nodeAt(root: Node, path: PathSegment[], ctx: DynamicContext): Node | undefined {
  let node: Node | undefined = root;
  for (let i = 0; i <= path.length && node; i++) {
    const prefix = path.slice(0, i);
    const attachment = ATTACHMENTS.find((a) => a.kinds.includes(ctx.kind) && matches(a.path, prefix));
    if (attachment) node = attachment.schema(ctx, prefix);
    if (i < path.length && node) node = step(node, path[i]);
  }
  return node;
}
