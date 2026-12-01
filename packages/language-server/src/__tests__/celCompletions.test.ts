// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { InsertTextFormat, type TextEdit } from 'vscode-languageserver/node';
import { celRegionAt } from '../completion/cel';
import { analyze } from '../completion/cel/scan';
import { complete, inserted, item, labels, yaml } from './complete';

/** A ComponentType whose first resource template holds `expr` (with the `|` cursor). */
const componentType = (expr: string, ...extra: string[]) => yaml('ComponentType',
  'spec:',
  '  workloadType: deployment',
  '  parameters:',
  '    openAPIV3Schema:',
  '      type: object',
  '      properties:',
  '        replicas: {type: integer, default: 1, description: Number of pods}',
  '        tier: {type: string, enum: [small, large]}',
  '        resources:',
  '          type: object',
  '          properties:',
  '            cpu: {type: string}',
  '            memory: {type: string}',
  '        mounts:',
  '          type: array',
  '          items:',
  '            type: object',
  '            properties:',
  '              path: {type: string}',
  '              size: {type: string}',
  '        tags:',
  '          type: object',
  '          additionalProperties: {type: string}',
  '        storage: {$ref: "#/$defs/Storage"}',
  '      $defs:',
  '        Storage:',
  '          type: object',
  '          properties:',
  '            className: {type: string}',
  '  environmentConfigs:',
  '    openAPIV3Schema:',
  '      type: object',
  '      properties:',
  '        hostname: {type: string}',
  '  resources:',
  '    - id: deployment',
  '      template:',
  '        apiVersion: apps/v1',
  '        kind: Deployment',
  '        metadata:',
  `          name: ${expr}`,
  ...extra,
);

describe('CEL expression detection', () => {
  it('find the expression around the cursor, across lines and nested braces', () => {
    const at = (text: string) => celRegionAt(text, text.length)?.prefix;
    expect(at('a: ${metadata.')).toBe('metadata.');
    expect(at('a: ${x}\nb: ${y + metadata.')).toBe('y + metadata.');
    expect(at('a: |\n  ${oc_merge(\n    {"a": metadata.')).toBe('oc_merge(\n    {"a": metadata.');
    expect(at('a: ${"}" + metadata.')).toBe('"}" + metadata.');
  });

  it('ignore closed expressions and YAML comments', () => {
    expect(celRegionAt('a: ${x} done', 12)).toBeUndefined();
    expect(celRegionAt('# ${metadata.', 13)).toBeUndefined();
  });

  it('read members, keys, comprehension variables and optional selects', () => {
    expect(analyze('metadata.na').target).toMatchObject({ mode: 'member', partial: 'na', chain: [{ k: 'id', name: 'metadata' }] });
    expect(analyze("externalRefs['gi").target).toMatchObject({ mode: 'index', partial: 'gi', quote: "'" });
    expect(analyze('dataplane.?gateway.').target).toMatchObject({ mode: 'member', chain: [{ k: 'id' }, { k: 'field', name: 'gateway', optional: true }] });
    expect(analyze('l.map(x, x.').bindings).toEqual([{ names: ['x'], at: [6], receiver: [{ k: 'id', name: 'l' }], method: 'map' }]);
    expect(analyze('l.exists(i, v, v.').bindings[0].names).toEqual(['i', 'v']);
    expect(analyze('"metad').target).toBeUndefined();
    expect(analyze('1.').target).toBeUndefined();
  });
});

describe('CEL variables by kind', () => {
  const vars = (text: string) => complete(text).filter((i) => i.kind === 6 /* Variable */).map((i) => i.label);

  it('ComponentType: the component context', () => {
    expect(vars(componentType('${|}'))).toEqual(expect.arrayContaining([
      'metadata', 'parameters', 'environmentConfigs', 'workload', 'configurations', 'dependencies', 'dataplane', 'environment', 'gateway',
    ]));
    expect(vars(componentType('${|}'))).not.toContain('trait');
  });

  it('Trait: adds trait', () => {
    expect(vars(yaml('Trait', 'spec:', '  creates:', '    - template:', '        name: ${|}'))).toEqual(expect.arrayContaining(['trait', 'metadata', 'workload']));
  });

  it('ResourceType: no workload, configurations or dependencies', () => {
    const v = vars(yaml('ResourceType', 'spec:', '  resources:', '    - id: db', '      template:', '        name: ${|}'));
    expect(v).toEqual(expect.arrayContaining(['metadata', 'parameters', 'environmentConfigs', 'dataplane', 'environment', 'gateway']));
    expect(v).not.toContain('workload');
    expect(v).not.toContain('applied');
  });

  it('ProjectType: the project context', () => {
    expect(vars(yaml('ClusterProjectType', 'spec:', '  resources:', '    - id: ns', '      template:', '        name: ${|}')))
      .toEqual(expect.arrayContaining(['metadata', 'parameters', 'dataplane', 'gateway']));
  });

  it('Workflow: metadata, parameters, workflowplane, externalRefs', () => {
    expect(vars(yaml('ClusterWorkflow', 'spec:', '  runTemplate:', '    metadata:', '      name: ${|}')))
      .toEqual(['metadata', 'parameters', 'workflowplane', 'externalRefs']);
  });

  it('no CEL completions in kinds that are not templates', () => {
    expect(labels(yaml('Component', 'spec:', '  parameters:', '    image: ${|}'))).toEqual([]);
  });

  it('offer oc_* functions, CEL functions, namespaces and keywords', () => {
    const l = labels(componentType('${|}'));
    expect(l).toEqual(expect.arrayContaining(['oc_merge', 'oc_omit', 'oc_generate_name', 'oc_dns_label', 'oc_hash', 'has', 'size', 'math', 'base64', 'lists', 'sets', 'optional', 'true', 'null']));
    expect(inserted(item(componentType('${|}'), 'oc_omit'))).toBe('oc_omit()');
  });
});

describe('CEL members', () => {
  it('metadata fields with types and docs from OpenChoreo', () => {
    const items = complete(componentType('${metadata.|}'));
    expect(items.map((i) => i.label)).toEqual(expect.arrayContaining([
      'componentName', 'componentUID', 'projectName', 'environmentName', 'dataPlaneName', 'name', 'namespace', 'componentNamespace', 'labels', 'annotations', 'podSelectors',
    ]));
    const labelsField = items.find((i) => i.label === 'labels')!;
    expect(labelsField.detail).toBe('map<string, string>');
    expect(items.find((i) => i.label === 'componentName')?.documentation).toMatchObject({ value: expect.stringContaining('name of the component') });
  });

  it('metadata of a ResourceType has the resource fields', () => {
    const l = labels(yaml('ResourceType', 'spec:', '  resources:', '    - id: db', '      template:', '        name: ${metadata.|}'));
    expect(l).toEqual(expect.arrayContaining(['resourceName', 'resourceNamespace', 'resourceUID']));
    expect(l).not.toContain('componentName');
  });

  it('metadata of a Workflow', () => {
    expect(labels(yaml('Workflow', 'spec:', '  runTemplate:', '    metadata:', '      name: ${metadata.|}')))
      .toEqual(expect.arrayContaining(['namespaceName', 'workflowRunName', 'namespace', 'labels']));
  });

  it('nested objects: gateway listeners', () => {
    expect(labels(componentType('${dataplane.gateway.ingress.external.|}'))).toEqual(expect.arrayContaining(['name', 'namespace', 'http', 'https', 'tls']));
    expect(labels(componentType('${gateway.ingress.external.https.|}'))).toEqual(expect.arrayContaining(['listenerName', 'port', 'host']));
  });

  it('map values: workload.endpoints[name]', () => {
    expect(labels(componentType("${workload.endpoints['http'].|}"))).toEqual(expect.arrayContaining(['port', 'targetPort', 'type', 'basePath', 'visibility']));
  });

  it('helper macros on configurations, dependencies and workload', () => {
    expect(labels(componentType('${configurations.|}'))).toEqual(expect.arrayContaining([
      'configs', 'secrets', 'toConfigFileList', 'toSecretFileList', 'toContainerEnvFrom', 'toContainerVolumeMounts', 'toVolumes', 'toConfigEnvsByContainer', 'toSecretEnvsByContainer',
    ]));
    expect(labels(componentType('${dependencies.|}'))).toEqual(expect.arrayContaining(['items', 'resources', 'envVars', 'volumeMounts', 'volumes', 'toContainerEnvs', 'toVolumes', 'toContainerVolumeMounts']));
    expect(labels(componentType('${workload.|}'))).toEqual(expect.arrayContaining(['container', 'endpoints', 'toServicePorts', 'toEndpointResources']));
    expect(inserted(item(componentType('${workload.|}'), 'toEndpointResources'))).toBe('toEndpointResources(${1:"endpoint"})');
  });

  it('macros only on the context variable, not on nested fields', () => {
    expect(labels(componentType('${configurations.configs.|}'))).not.toContain('toVolumes');
  });

  it('fields only, no map methods, on typed objects', () => {
    expect(labels(componentType('${configurations.toConfigFileList().map(f, f.|)}'))).not.toContain('exists');
  });

  it('macro results: elements of toConfigFileList()', () => {
    expect(labels(componentType('${configurations.toConfigFileList().map(f, f.|)}'))).toEqual(expect.arrayContaining(['name', 'mountPath', 'value', 'resourceName', 'remoteRef']));
  });

  it('optional results: toEndpointResources() methods, then its elements', () => {
    expect(labels(componentType('${workload.toEndpointResources("http").|}'))).toEqual(expect.arrayContaining(['hasValue', 'value', 'orValue']));
    expect(labels(componentType('${workload.toEndpointResources("http").orValue([]).map(r, r.|)}'))).toEqual(expect.arrayContaining(['kind', 'method', 'path', 'service']));
  });

  it('comprehension variables over list fields, nested', () => {
    expect(labels(componentType('${dependencies.items.map(i, i.|)}'))).toEqual(expect.arrayContaining(['namespace', 'project', 'component', 'endpoint', 'visibility', 'envVars']));
    expect(labels(componentType('${configurations.configs.envs.map(e, e.remoteRef.|)}'))).toEqual(expect.arrayContaining(['key', 'property', 'version']));
    expect(labels(componentType('${dependencies.items.map(i, i.envVars.map(v, v.|))}'))).toEqual(expect.arrayContaining(['name']));
  });

  it('two-variable comprehensions bind the index and the element', () => {
    expect(labels(componentType('${dependencies.items.exists(n, it, it.|)}'))).toContain('component');
    expect(item(componentType('${dependencies.items.exists(n, it, |)}'), 'n').detail).toBe('int');
  });

  it('comprehension variables show at the top level, before the context', () => {
    const items = complete(componentType('${dependencies.items.map(i, |)}'));
    expect(items.find((x) => x.label === 'i')?.detail).toBe('ConnectionItem');
    expect(items.find((x) => x.label === 'i')!.sortText! < items.find((x) => x.label === 'metadata')!.sortText!).toBe(true);
  });
});

describe('CEL parameters and environmentConfigs from the document schema', () => {
  it('top-level properties with type, default and enum', () => {
    const items = complete(componentType('${parameters.|}'));
    expect(items.map((i) => i.label)).toEqual(expect.arrayContaining(['replicas', 'tier', 'resources', 'mounts', 'tags', 'storage']));
    expect(items.find((i) => i.label === 'replicas')).toMatchObject({ detail: 'int', documentation: { value: expect.stringContaining('Default: `1`') } });
    expect(items.find((i) => i.label === 'tier')?.documentation).toMatchObject({ value: expect.stringContaining('`small`, `large`') });
  });

  it('nested objects, $refs, array items and maps', () => {
    expect(labels(componentType('${parameters.resources.|}'))).toEqual(expect.arrayContaining(['cpu', 'memory']));
    expect(labels(componentType('${parameters.storage.|}'))).toContain('className');
    expect(labels(componentType('${parameters.mounts.map(m, m.|)}'))).toEqual(expect.arrayContaining(['path', 'size']));
    expect(labels(componentType('${parameters.tags.|}'))).toEqual(expect.arrayContaining(['size', 'exists']));
  });

  it('environmentConfigs', () => {
    expect(labels(componentType('${environmentConfigs.|}'))).toContain('hostname');
  });

  it("keys in parameters['…']", () => {
    expect(labels(componentType("${parameters['|']}"))).toEqual(expect.arrayContaining(['replicas', 'tier']));
  });

  it('embedded trait bindings in a ComponentType see its parameters', () => {
    expect(labels(componentType('x', '  traits:', '    - name: storage', '      kind: Trait', '      instanceName: data', '      parameters:', '        size: ${parameters.|}')))
      .toContain('replicas');
  });
});

describe('CEL methods by type', () => {
  it('string methods on strings, not list methods', () => {
    const l = labels(componentType('${metadata.name.|}'));
    expect(l).toEqual(expect.arrayContaining(['startsWith', 'split', 'lowerAscii', 'replace', 'format']));
    expect(l).not.toContain('distinct');
  });

  it('list methods on lists, not string methods', () => {
    const l = labels(componentType('${workload.container.args.|}'));
    expect(l).toEqual(expect.arrayContaining(['map', 'filter', 'join', 'distinct', 'first', 'sortBy', 'transformList']));
    expect(l).not.toContain('upperAscii');
  });

  it('method results chain: split() is a list, an element is a string', () => {
    expect(labels(componentType('${metadata.name.split("-").|}'))).toContain('join');
    expect(labels(componentType('${metadata.name.split("-")[0].|}'))).toContain('upperAscii');
  });

  it('optional selection with .? is an optional', () => {
    expect(labels(componentType('${dataplane.?gateway.|}'))).toEqual(expect.arrayContaining(['orValue', 'hasValue', 'ingress']));
  });

  it('every method group on an unknown receiver', () => {
    const l = labels(componentType('${unknown.|}'));
    expect(l).toEqual(expect.arrayContaining(['map', 'startsWith', 'orValue']));
  });

  it('namespace functions', () => {
    expect(labels(componentType('${math.|}'))).toEqual(expect.arrayContaining(['greatest', 'least', 'ceil', 'abs']));
    expect(labels(componentType('${base64.|}'))).toEqual(['encode', 'decode']);
    expect(labels(componentType('${sets.|}'))).toEqual(['contains', 'equivalent', 'intersects']);
    expect(labels(componentType('${optional.|}'))).toEqual(['of', 'ofNonZeroValue', 'none']);
    expect(labels(componentType('${lists.|}'))).toEqual(['range']);
  });

  it('methods insert snippets', () => {
    const map = item(componentType('${workload.container.args.|}'), 'map');
    expect(map.insertTextFormat).toBe(InsertTextFormat.Snippet);
    expect(inserted(map)).toBe('map(${1:x}, ${2:x})');
  });
});

describe('CEL scopes from the template', () => {
  const forEach = (each: string, expr: string) => yaml('ComponentType',
    'spec:',
    '  parameters:',
    '    openAPIV3Schema:',
    '      type: object',
    '      properties:',
    '        mounts: {type: array, items: {type: object, properties: {path: {type: string}}}}',
    '        labels: {type: object, additionalProperties: {type: string}}',
    '  resources:',
    '    - id: item',
    `      forEach: ${each}`,
    '      var: it',
    '      template:',
    `        name: ${expr}`,
  );

  it('forEach over a list: the variable is an element', () => {
    expect(labels(forEach('${parameters.mounts}', '${it.|}'))).toContain('path');
    expect(item(forEach('${parameters.mounts}', '${|}'), 'it').documentation).toMatchObject({ value: expect.stringContaining('parameters.mounts') });
  });

  it('forEach over a map: the variable is a {key, value} entry', () => {
    expect(labels(forEach('${parameters.labels}', '${it.|}'))).toEqual(['key', 'value']);
    expect(labels(forEach('${workload.endpoints}', '${it.value.|}'))).toContain('port');
  });

  it('not in the forEach expression itself', () => {
    const text = yaml('ComponentType', 'spec:', '  resources:', '    - id: item', '      var: it', '      forEach: ${|}', '      template: {}');
    expect(labels(text)).not.toContain('it');
  });

  it('trait patch targets and post-render validations see resource', () => {
    const where = yaml('Trait', 'spec:', '  patches:', '    - target:', '        kind: Deployment', '        where: ${|}', '      operations: []');
    expect(labels(where)).toContain('resource');
    const rule = yaml('ComponentType', 'spec:', '  postRenderValidations:', '    - rule: ${|}', '      message: x');
    expect(labels(rule)).toContain('resource');
    expect(labels(componentType('${|}'))).not.toContain('resource');
  });

  it('ResourceType outputs and readyWhen see applied, keyed by resource id', () => {
    const base = ['spec:', '  resources:', '    - id: db', '      template: {}', '    - id: secret', '      template: {}'];
    expect(labels(yaml('ResourceType', ...base, '  outputs:', '    - name: host', "      value: ${|}"))).toContain('applied');
    expect(labels(yaml('ResourceType', ...base, '  outputs:', '    - name: host', "      value: ${applied['|']}"))).toEqual(['db', 'secret']);
    expect(labels(yaml('ResourceType', ...base, '  outputs:', '    - name: host', "      value: ${applied['db'].|}"))).toContain('status');
    expect(labels(yaml('ResourceType', 'spec:', '  resources:', '    - id: db', '      readyWhen: ${|}', '      template: {}'))).toContain('applied');
  });

  it("Workflow externalRefs['…'] keys from spec.externalRefs", () => {
    const wf = (expr: string) => yaml('Workflow', 'spec:', '  externalRefs:', '    - id: git-secret', '      apiVersion: openchoreo.dev/v1alpha1', '      kind: SecretReference', '      name: x', '  runTemplate:', `    name: ${expr}`);
    expect(labels(wf("${externalRefs['|']}"))).toEqual(['git-secret']);
    expect(labels(wf("${externalRefs['git-secret'].|}"))).toContain('spec');
  });

  it("platform label keys in metadata.labels['…']", () => {
    expect(labels(componentType("${metadata.labels['|']}"))).toEqual(expect.arrayContaining(['openchoreo.dev/component', 'openchoreo.dev/project']));
  });
});

describe('CEL text edits', () => {
  it('replace the member being typed', () => {
    const edit = item(componentType('${metadata.comp|}'), 'componentName').textEdit as TextEdit;
    expect(edit.newText).toBe('componentName');
    expect(edit.range.end.character - edit.range.start.character).toBe('comp'.length);
  });

  it('replace the variable being typed', () => {
    const edit = item(componentType('${meta|}'), 'metadata').textEdit as TextEdit;
    expect(edit.range.end.character - edit.range.start.character).toBe('meta'.length);
  });

  it('complete on a later line of a multi-line expression', () => {
    const text = yaml('ComponentType', 'spec:', '  resources:', '    - id: x', '      template:', '        data: >', '          ${oc_merge(', '            metadata.|', '          )}');
    expect(labels(text)).toContain('componentName');
  });

  it('nothing inside a string literal', () => {
    expect(labels(componentType('${"metad|"}'))).toEqual([]);
  });
});
