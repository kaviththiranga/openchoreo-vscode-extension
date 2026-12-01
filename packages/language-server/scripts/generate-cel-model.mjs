// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Generates src/completion/celModel.generated.json: the variables CEL
 * templates see in each kind of type, read from the Go structs OpenChoreo
 * marshals into the CEL context, plus the helper macros and oc_* functions.
 *
 *   node scripts/generate-cel-model.mjs --openchoreo ~/git/openchoreo --ref v1.3.3
 *   node scripts/generate-cel-model.mjs --openchoreo ~/git/openchoreo --ref v1.4.0-m.3 --out celModel.1.4.generated.json
 *
 * Use the same --ref as the CRD schemas (packages/extension/scripts/generate-schemas.mjs).
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const repo = arg('openchoreo');
const ref = arg('ref', 'v1.3.3');
if (!repo) {
  console.error('usage: generate-cel-model.mjs --openchoreo <path-to-openchoreo-checkout> [--ref <tag>]');
  process.exit(1);
}
const show = (file) => execFileSync('git', ['-C', repo, 'show', `${ref}:${file}`], { encoding: 'utf8', maxBuffer: 1 << 24 });
const exists = (file) => execFileSync('git', ['-C', repo, 'ls-tree', '--name-only', ref, file], { encoding: 'utf8' }).trim() !== '';

/** Go packages whose structs make up the CEL contexts, and their files. */
const PACKAGES = {
  component: [
    'internal/pipeline/component/context/types.go',
    'internal/pipeline/component/context/cel_return_types.go',
    'internal/pipeline/component/context/resourcedependency.go',
    'internal/pipeline/component/context/derived.go',
  ],
  resource: ['internal/pipeline/resource/types.go'],
  project: ['internal/pipeline/project/types.go'],
  // OpenChoreo 1.4+: (Cluster)EndpointType templates.
  endpoint: ['internal/pipeline/endpoint/types.go'],
};
for (const [pkg, files] of Object.entries(PACKAGES)) if (!files.every(exists)) delete PACKAGES[pkg];
/** Go package names used as qualifiers in type aliases, and the PACKAGES key they map to. */
const QUALIFIERS = { projectpipeline: 'project' };

/** Struct fields that are not CEL variables (internal precomputed views). */
const HIDDEN = new Set(['derived']);

const PRIMITIVES = {
  string: 'string', bool: 'bool', int: 'int', int32: 'int', int64: 'int', uint32: 'uint', float64: 'double',
  any: 'dyn', 'interface{}': 'dyn', 'map[string]any': { map: 'dyn' }, 'map[string]interface{}': { map: 'dyn' },
};

/** Parse `type X struct { ... }` blocks into { X: { doc, fields: [{ go, json, type, doc }] } }. */
function parseStructs(source) {
  const structs = {};
  const lines = source.split('\n');
  let comment = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const alias = /^type (\w+) = (\w+)\.(\w+)$/.exec(line);
    if (alias && QUALIFIERS[alias[2]]) {
      structs[alias[1]] = { alias: { pkg: QUALIFIERS[alias[2]], name: alias[3] } };
      comment = [];
      continue;
    }
    const head = /^type (\w+) struct \{/.exec(line);
    if (!head) {
      comment = /^\/\//.test(line) ? [...comment, line.replace(/^\/\/\s?/, '')] : [];
      continue;
    }
    const struct = { doc: clean(comment), fields: [] };
    comment = [];
    let fieldComment = [];
    for (i++; i < lines.length && !/^}/.test(lines[i]); i++) {
      const l = lines[i].trim();
      if (l.startsWith('//')) { fieldComment.push(l.replace(/^\/\/\s?/, '')); continue; }
      const field = /^(\w+)\s+(\S+)\s+`json:"([^"]*)"/.exec(l);
      if (field) {
        const json = field[3].split(',')[0];
        if (json && json !== '-') struct.fields.push({ go: field[1], json, type: field[2], doc: clean(fieldComment) });
      }
      fieldComment = [];
    }
    structs[head[1]] = struct;
  }
  return structs;
}

/** Comment text without the "Accessed via" / "Example" asides, joined into sentences. */
function clean(lines) {
  const kept = [];
  for (const l of lines) {
    if (/^(Example|Accessed via|Used in|e\.g\.)\b/i.test(l.trim()) || /^\s*[{}"]/.test(l)) break;
    kept.push(l.trim());
  }
  return kept.join(' ').replace(/\s+/g, ' ').trim() || undefined;
}

const packages = Object.fromEntries(Object.entries(PACKAGES).map(([pkg, files]) => [
  pkg, Object.assign({}, ...files.map((f) => parseStructs(show(f)))),
]));
// schemaextract.EndpointResource backs workload.toEndpointResources().
const extract = parseStructs(show('internal/pipeline/component/schemaextract/extract.go'));

const types = {};
/** A Go type expression as a model type: a primitive name, { list }, { map }, { optional } or a type id. */
function typeOf(expr, pkg) {
  if (PRIMITIVES[expr]) return PRIMITIVES[expr];
  if (expr.startsWith('*')) return typeOf(expr.slice(1), pkg);
  if (expr.startsWith('[]')) return { list: typeOf(expr.slice(2), pkg) };
  if (expr.startsWith('map[string]')) return { map: typeOf(expr.slice('map[string]'.length), pkg) };
  if (expr === 'EndpointResourceMap') return { map: { list: register('schemaextract', 'EndpointResource', extract) } };
  if (expr.includes('.')) {
    const [qual, name] = expr.split('.');
    return qual === 'schemaextract' ? register('schemaextract', name, extract) : 'dyn';
  }
  return packages[pkg][expr] ? register(pkg, expr, packages[pkg]) : 'dyn';
}
function register(pkg, name, structs) {
  if (structs[name]?.alias) return register(structs[name].alias.pkg, structs[name].alias.name, packages[structs[name].alias.pkg]);
  const id = `${pkg}.${name}`;
  if (types[id] || !structs[name]) return structs[name] ? id : 'dyn';
  types[id] = { doc: structs[name].doc, fields: {} };
  for (const f of structs[name].fields) {
    if (HIDDEN.has(f.json)) continue;
    types[id].fields[f.json] = { type: typeOf(f.type, pkg), ...(f.doc ? { doc: f.doc } : {}) };
  }
  return id;
}

/** parameters and environmentConfigs come from the type's own openAPIV3Schema. */
const SCHEMA_FIELDS = { parameters: { type: 'schema:parameters' }, environmentConfigs: { type: 'schema:environmentConfigs' } };
function context(pkg, root) {
  const id = register(pkg, root, packages[pkg]);
  const fields = { ...types[id].fields };
  for (const [name, field] of Object.entries(SCHEMA_FIELDS)) if (name in fields) fields[name] = { ...fields[name], ...field };
  return fields;
}

// Workflows build their context as a map (internal/pipeline/workflow/pipeline.go BuildCELContext).
const workflowSource = show('internal/pipeline/workflow/pipeline.go');
for (const key of ['namespaceName', 'workflowRunName', 'namespace', 'labels', 'secretStore', 'externalRefs']) {
  if (!workflowSource.includes(`"${key}"`)) throw new Error(`workflow context no longer sets ${key}; update the generator`);
}
const workflow = {
  metadata: {
    type: {
      fields: {
        namespaceName: { type: 'string', doc: 'Namespace of the WorkflowRun.' },
        workflowRunName: { type: 'string', doc: 'Name of the WorkflowRun.' },
        namespace: { type: 'string', doc: 'Namespace the workflow runs in (workflows-<namespace>).' },
        labels: { type: { map: 'string' }, doc: "Labels of the WorkflowRun, e.g. metadata.labels['openchoreo.dev/component']." },
      },
    },
    doc: 'The WorkflowRun being rendered.',
  },
  parameters: { type: 'schema:parameters', doc: 'Values for the workflow parameters, with schema defaults applied.' },
  workflowplane: {
    type: { fields: { secretStore: { type: 'string', doc: 'Name of the ClusterSecretStore configured on the workflow plane.' } } },
    doc: 'The workflow plane the run executes on.',
  },
  externalRefs: { type: { map: { fields: { spec: { type: 'dyn' } } } }, doc: "Resolved spec.externalRefs by id, e.g. externalRefs['git-secret'].spec." },
};

/** Helper macros: receiver identifier → method → the derived field it reads. */
function macros() {
  const source = show('internal/pipeline/component/context/cel_extensions.go');
  const derived = types['component.DerivedContext'] ?? (register('component', 'DerivedContext', packages.component), types['component.DerivedContext']);
  const out = {};
  for (const block of source.split(/\nvar /).slice(1)) {
    const head = /^\w+\s*=\s*cel\.ReceiverMacro\("(\w+)",\s*(\d+)/.exec(block);
    if (!head) continue;
    let receiver;
    for (const line of block.split('\n')) {
      if (/configurationsIdentifier/.test(line)) receiver = 'configurations';
      else if (/dependenciesIdentifier/.test(line)) receiver = 'dependencies';
      else if (/"workload"/.test(line)) receiver = 'workload';
      const field = /derivedField\(eh, "(\w+)"\)/.exec(line);
      if (field && receiver) {
        let type = derived.fields[field[1]]?.type ?? 'dyn';
        if (/OptIndex/.test(line) && type.map) type = { optional: type.map };
        (out[receiver] ??= {})[head[1]] = { args: Number(head[2]), returns: type, ...(derived.fields[field[1]]?.doc ? { doc: derived.fields[field[1]].doc } : {}) };
      }
    }
  }
  return out;
}

/** `// oc_name(args) - description` lines in internal/template/custom_functions.go. */
function functions() {
  const source = show('internal/template/custom_functions.go');
  return [...source.matchAll(/^\/\/ (oc_\w+)\(([^)]*)\) - (.+)$/gm)].map(([, name, args, doc]) => ({ name, args, doc: doc.trim() }));
}

const model = {
  $comment: `Generated by scripts/generate-cel-model.mjs from openchoreo/openchoreo ${ref}. Do not edit.`,
  source: `openchoreo/openchoreo ${ref}`,
  contexts: {
    component: context('component', 'ComponentContext'),
    trait: context('component', 'TraitContext'),
    resource: context('resource', 'BaseContext'),
    project: context('project', 'BaseContext'),
    workflow,
    ...(packages.endpoint ? { endpoint: context('endpoint', 'BaseContext') } : {}),
  },
  macros: macros(),
  functions: functions(),
};
delete types['component.DerivedContext'];
model.types = Object.fromEntries(Object.entries(types).sort(([a], [b]) => a.localeCompare(b)));

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'completion', arg('out', 'celModel.generated.json'));
writeFileSync(out, JSON.stringify(model, null, 2) + '\n');
console.log(`Wrote ${out}: ${Object.keys(model.contexts).length} contexts, ${Object.keys(model.types).length} types, ${model.functions.length} functions from ${ref}`);
