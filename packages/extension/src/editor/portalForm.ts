// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The form a developer sees in the portal for a type's openAPIV3Schema
 * (ComponentType parameters, Trait environment configs, Workflow parameters…):
 * a model of the fields, labelled the way the portal labels them, and its HTML.
 */

type Schema = Record<string, unknown>;

export type FieldType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'map' | 'unknown';

export interface Field {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  /** text, textarea, password, select, checkbox… from a portal hint or the schema. */
  widget?: string;
  /** A custom portal field (ui:field), e.g. RepoUrlPicker; previewed as a plain input. */
  picker?: string;
  placeholder?: string;
  format?: string;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  /** Top-level fields only: the x-openchoreo-section they belong to. */
  section?: string;
  children?: Field[];
  /** The item of an array, or the value of a map. */
  item?: Field;
}

export interface FormModel {
  fields: Field[];
  layout: 'tabs' | 'sections';
  warnings: string[];
}

/** Words the portal writes in capitals. */
const ACRONYMS = new Set([
  'cpu', 'ai', 'gpu', 'ram', 'api', 'url', 'uri', 'http', 'https', 'ftp', 'ssh', 'ssl', 'tls', 'tcp', 'udp', 'ip', 'dns',
  'html', 'css', 'json', 'xml', 'yaml', 'sql', 'db', 'id', 'uuid', 'jwt', 'oauth', 'smtp', 'imap', 'pop', 'csv', 'pdf',
  'ui', 'ux', 'cli', 'sdk', 'jvm', 'npm', 'ttl', 'vpc', 'aws', 'gcp', 'iam', 'cidr', 'arn', 'rpc', 'grpc', 'rest', 'cors',
  'csrf', 'xss', 'dos',
]);

/** A field's label when its schema has no title, as the portal writes it (imagePullPolicy → Image Pull Policy). */
export function portalLabel(key: string): string {
  return key
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) =>
      w.length > 1 && w === w.toUpperCase()
        ? w
        : ACRONYMS.has(w.toLowerCase())
          ? w.toUpperCase()
          : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join(' ');
}

/** Portal hints: ui:* keys in any x-openchoreo-…portal extension, and x-openchoreo-ui. */
function hints(schema: Schema): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!value || typeof value !== 'object') continue;
    if (/^x-openchoreo-.*portal$/.test(key)) Object.assign(out, value);
    if (key === 'x-openchoreo-ui') {
      for (const [k, v] of Object.entries(value as object)) out[`ui:${k}`] = v;
    }
  }
  return out;
}

/** Resolve a local `#/$defs/Name` reference; siblings of `$ref` win, as in OpenChoreo. */
function resolve(schema: Schema, root: Schema, warnings: string[], depth = 0): Schema {
  const ref = schema.$ref;
  if (typeof ref !== 'string') return schema;
  const name = /^#\/\$defs\/(.+)$/.exec(ref)?.[1];
  const target = name ? ((root.$defs as Record<string, Schema> | undefined)?.[name]) : undefined;
  if (!target || depth > 32) {
    warnings.push(`Cannot resolve ${ref}${name ? '' : ' (only #/$defs/<name> is supported)'}.`);
    const { $ref: _ref, ...rest } = schema;
    return rest;
  }
  const { $ref: _ref, ...siblings } = schema;
  return { ...resolve(target, root, warnings, depth + 1), ...siblings };
}

function typeOf(schema: Schema): FieldType {
  const t = Array.isArray(schema.type) ? schema.type.find((x) => x !== 'null') : schema.type;
  if (t === 'object' || (!t && (schema.properties || schema.additionalProperties))) {
    return schema.properties || !schema.additionalProperties ? 'object' : 'map';
  }
  if (t === 'string' || t === 'number' || t === 'integer' || t === 'boolean' || t === 'array') return t;
  if (!t && Array.isArray(schema.enum)) return 'string';
  return 'unknown';
}

function field(key: string, raw: Schema, required: boolean, root: Schema, warnings: string[], depth: number): Field {
  const schema = resolve(raw, root, warnings);
  const ui = hints(schema);
  const type = typeOf(schema);
  const f: Field = {
    key,
    label: typeof schema.title === 'string' ? schema.title : portalLabel(key),
    type,
    required,
  };
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  f.description = str(ui['ui:help']) ?? str(schema.description);
  if (schema.default !== undefined && schema.default !== null) f.default = schema.default;
  if (Array.isArray(schema.enum)) f.enum = schema.enum;
  f.widget = str(ui['ui:widget']) ?? (f.enum ? 'select' : type === 'boolean' ? 'checkbox' : schema.format === 'password' ? 'password' : undefined);
  f.picker = str(ui['ui:field']);
  f.placeholder = str(ui['ui:placeholder']) ?? (typeof schema.example === 'string' ? schema.example : undefined);
  f.format = str(schema.format);
  f.pattern = str(schema.pattern);
  f.minimum = num(schema.minimum);
  f.maximum = num(schema.maximum);
  f.minLength = num(schema.minLength);
  f.maxLength = num(schema.maxLength);
  f.section = str(schema['x-openchoreo-section']);
  if (depth > 16) return f;
  if (type === 'object') f.children = fields(schema, root, warnings, depth + 1);
  if (type === 'array' && schema.items && typeof schema.items === 'object') {
    f.item = field('item', schema.items as Schema, false, root, warnings, depth + 1);
    f.item.label = portalLabel(singular(key));
  }
  if (type === 'map') {
    const value = schema.additionalProperties;
    f.item = field('value', value && typeof value === 'object' ? (value as Schema) : { type: 'string' }, false, root, warnings, depth + 1);
  }
  for (const [k, v] of Object.entries(f)) if (v === undefined) delete (f as unknown as Record<string, unknown>)[k];
  return f;
}

function fields(schema: Schema, root: Schema, warnings: string[], depth: number): Field[] {
  const properties = (schema.properties ?? {}) as Record<string, Schema>;
  const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const order = hints(schema)['ui:order'];
  const keys = Object.keys(properties);
  if (Array.isArray(order)) {
    const rank = (k: string) => {
      const i = order.indexOf(k);
      return i >= 0 ? i : order.indexOf('*') >= 0 ? order.indexOf('*') : order.length;
    };
    keys.sort((a, b) => rank(a) - rank(b));
  }
  return keys
    .filter((k) => properties[k] && typeof properties[k] === 'object')
    .map((k) => field(k, properties[k], required.has(k), root, warnings, depth));
}

export function formModel(schema: unknown): FormModel {
  const warnings: string[] = [];
  if (!schema || typeof schema !== 'object') return { fields: [], layout: 'sections', warnings: ['No openAPIV3Schema.'] };
  const root = schema as Schema;
  const top = resolve(root, root, warnings);
  return {
    fields: fields(top, root, warnings, 0),
    layout: top['x-openchoreo-form-layout'] === 'tabs' ? 'tabs' : 'sections',
    warnings,
  };
}

/** The values the portal starts with: every default, nested defaults filled in. */
export function initialValues(fields: Field[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === 'object' && f.children) {
      const nested = { ...(f.default && typeof f.default === 'object' ? (f.default as object) : {}), ...initialValues(f.children) };
      if (Object.keys(nested).length || f.default !== undefined) out[f.key] = nested;
    } else if (f.default !== undefined) {
      out[f.key] = f.default;
    }
  }
  return out;
}

/** Schema sections a resource carries: spec.<name>.openAPIV3Schema, e.g. parameters and environmentConfigs. */
export function schemaSections(resource: unknown): Array<{ name: string; schema: unknown }> {
  const spec = (resource as { spec?: Record<string, unknown> } | undefined)?.spec;
  if (!spec || typeof spec !== 'object') return [];
  return Object.entries(spec)
    .filter(([, v]) => v && typeof v === 'object' && (v as { openAPIV3Schema?: unknown }).openAPIV3Schema)
    .map(([name, v]) => ({ name, schema: (v as { openAPIV3Schema: unknown }).openAPIV3Schema }));
}

const esc = (v: unknown) =>
  String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const singular = (key: string) => (key.endsWith('ies') ? `${key.slice(0, -3)}y` : key.endsWith('s') && key.length > 1 ? key.slice(0, -1) : key);

function constraints(f: Field): string {
  const attrs: string[] = [];
  if (f.required) attrs.push('required');
  if (f.pattern) attrs.push(`pattern="${esc(f.pattern)}"`);
  if (f.minimum !== undefined) attrs.push(`min="${f.minimum}"`);
  if (f.maximum !== undefined) attrs.push(`max="${f.maximum}"`);
  if (f.minLength !== undefined) attrs.push(`minlength="${f.minLength}"`);
  if (f.maxLength !== undefined) attrs.push(`maxlength="${f.maxLength}"`);
  if (f.placeholder) attrs.push(`placeholder="${esc(f.placeholder)}"`);
  return attrs.join(' ');
}

function help(f: Field): string {
  const notes = [
    f.description ? esc(f.description) : '',
    f.picker ? `<span class="tag" title="The portal shows its ${esc(f.picker)} field here">${esc(f.picker)}</span>` : '',
  ].filter(Boolean);
  return notes.length ? `<div class="help">${notes.join(' ')}</div>` : '';
}

function label(f: Field, forId?: string): string {
  return `<label${forId ? ` for="${forId}"` : ''}>${esc(f.label)}${f.required ? '<span class="req">*</span>' : ''}</label>`;
}

let ids = 0;

/** One field's HTML; `value` is what it starts with (its default, or the default of the object around it). */
export function renderField(f: Field, value: unknown = f.default): string {
  const id = `f${++ids}`;
  const common = `id="${id}" data-key="${esc(f.key)}" data-type="${f.type}"`;
  switch (f.type) {
    case 'object': {
      const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
      return `<fieldset class="field object" ${common}><legend>${esc(f.label)}${f.required ? '<span class="req">*</span>' : ''}</legend>${help(f)}${(f.children ?? []).map((c) => renderField(c, v[c.key] ?? c.default)).join('')}</fieldset>`;
    }
    case 'array': {
      const items = Array.isArray(value) ? value : [];
      const item = f.item ?? { key: 'item', label: 'Item', type: 'string', required: false };
      const row = (v: unknown) => `<div class="item">${renderField({ ...item, key: '' }, v)}<button class="remove" title="Remove">✕</button></div>`;
      return `<div class="field array" ${common}>${label(f)}${help(f)}<div class="items">${items.map(row).join('')}</div><template>${row(item.default)}</template><button class="add">+ Add ${esc(item.label)}</button></div>`;
    }
    case 'map': {
      const entries = value && typeof value === 'object' ? Object.entries(value as object) : [];
      const item = f.item ?? { key: 'value', label: 'Value', type: 'string', required: false };
      const row = (k: string, v: unknown) =>
        `<div class="item entry"><input class="map-key" placeholder="key" value="${esc(k)}">${renderField({ ...item, key: '' }, v)}<button class="remove" title="Remove">✕</button></div>`;
      return `<div class="field map" ${common}>${label(f)}${help(f)}<div class="items">${entries.map(([k, v]) => row(k, v)).join('')}</div><template>${row('', item.default)}</template><button class="add">+ Add entry</button></div>`;
    }
    case 'boolean':
      return `<div class="field check" ${common}><input type="checkbox" id="${id}-in"${value === true ? ' checked' : ''}>${label(f, `${id}-in`)}${help(f)}</div>`;
    default: {
      let input: string;
      if (f.enum) {
        const blank = f.required && value !== undefined ? '' : '<option value=""></option>';
        input = `<select id="${id}-in" ${constraints(f)}>${blank}${f.enum.map((o) => `<option value="${esc(JSON.stringify(o))}"${o === value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      } else if (f.widget === 'textarea') {
        input = `<textarea id="${id}-in" rows="4" ${constraints(f)}>${value === undefined || value === null ? '' : esc(value)}</textarea>`;
      } else {
        const type = f.type === 'number' || f.type === 'integer' ? 'number' : f.widget === 'password' ? 'password' : 'text';
        const step = f.type === 'integer' ? ' step="1"' : f.type === 'number' ? ' step="any"' : '';
        const v = value === undefined || value === null || typeof value === 'object' ? '' : esc(value);
        input = `<input type="${type}"${step} id="${id}-in" value="${v}" ${constraints(f)}>`;
      }
      return `<div class="field scalar" ${common}>${f.key ? label(f, `${id}-in`) : ''}${input}${f.key ? help(f) : ''}</div>`;
    }
  }
}

/** Defaults with the values a resource already sets laid over them. */
export function mergeValues(defaults: unknown, values: unknown): unknown {
  if (values === undefined) return defaults;
  if (defaults && values && typeof defaults === 'object' && typeof values === 'object' && !Array.isArray(defaults) && !Array.isArray(values)) {
    const out: Record<string, unknown> = { ...(defaults as Record<string, unknown>) };
    for (const [k, v] of Object.entries(values as Record<string, unknown>)) out[k] = mergeValues(out[k], v);
    return out;
  }
  return values;
}

/** The form for one schema section, grouped by x-openchoreo-section; `current` are values a resource already sets. */
export function renderForm(model: FormModel, current?: Record<string, unknown>): string {
  if (model.fields.length === 0) return '<p class="empty">This schema has no properties, so the portal shows no fields.</p>';
  const groups = new Map<string, Field[]>();
  for (const f of model.fields) {
    const name = f.section ?? 'General';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(f);
  }
  const values = mergeValues(initialValues(model.fields), current) as Record<string, unknown>;
  const render = (fs: Field[]) => fs.map((f) => renderField(f, values[f.key] ?? f.default)).join('');
  if (groups.size === 1) return `<div class="form">${render(model.fields)}</div>`;
  const names = [...groups.keys()];
  if (model.layout === 'tabs') {
    return `<div class="form tabs"><div class="tabbar">${names.map((n, i) => `<button class="tab${i ? '' : ' active'}" data-tab="${i}">${esc(portalLabel(n))}</button>`).join('')}</div>${names
      .map((n, i) => `<div class="tabpage${i ? ' hidden' : ''}" data-page="${i}">${render(groups.get(n)!)}</div>`)
      .join('')}</div>`;
  }
  return `<div class="form">${names.map((n) => `<section><h3>${esc(portalLabel(n))}</h3>${render(groups.get(n)!)}</section>`).join('')}</div>`;
}
