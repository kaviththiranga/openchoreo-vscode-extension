// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import type { TextEdit } from 'vscode-languageserver/node';
import type { CompletionData } from '../completion/completionProvider';
import { readCursor } from '../completion/cursor';
import { complete, inserted, item, labels, schemas, yaml } from './complete';

/** Names the extension feeds from the cluster. */
const resourceNames: Record<string, string[]> = {
  Project: ['shop', 'bank'],
  Namespace: ['default', 'gitops-demo'],
  ComponentType: ['deployment/web'],
  ClusterComponentType: ['deployment/service', 'cronjob/task'],
  Trait: ['local-trait'],
  ClusterTrait: ['storage', 'ingress'],
  Workflow: ['local-build'],
  ClusterWorkflow: ['dockerfile-builder'],
  Environment: ['development', 'staging'],
  DeploymentPipeline: ['standard'],
  DataPlane: ['local-dp'],
  ClusterDataPlane: ['default'],
  WorkflowPlane: [],
  ClusterWorkflowPlane: ['default-wp'],
  Component: ['api', 'web', 'worker'],
  'Component:shop': ['api', 'web'],
  'ComponentRelease:api': ['api-1', 'api-2'],
  'ComponentRelease:web': ['web-1'],
  'ProjectRelease:shop': ['shop-1'],
  'ResourceRelease:db': ['db-1'],
  Resource: ['db', 'cache'],
  'Resource:shop': ['db'],
  AuthzRole: ['viewer'],
  ClusterAuthzRole: ['admin'],
  SecretReference: ['git-token', 'db-creds'],
  'SecretReferenceKey:db-creds': ['username', 'password'],
  'WorkloadEndpoint:api': ['http', 'grpc'],
  AuthzAction: ['component:view', 'component:create', 'project:view'],
};

const object = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: 'object', properties, ...extra });

/** Schemas the extension feeds from the cluster's types, traits and workflows. */
const resourceSchemas = {
  ClusterComponentType: {
    service: {
      parameters: object({
        replicas: { type: 'integer', default: 1, description: 'Number of pods' },
        tier: { type: 'string', enum: ['small', 'large'] },
        enabled: { type: 'boolean' },
        resources: object({ cpu: { type: 'string' }, memory: { type: 'string' } }),
        ports: { type: 'array', items: object({ name: { type: 'string' }, port: { type: 'integer' } }) },
        storage: { $ref: '#/$defs/Storage' },
      }, { $defs: { Storage: object({ className: { type: 'string' } }) } }),
      environmentConfigs: object({ hostname: { type: 'string' } }),
    },
    task: { parameters: object({ schedule: { type: 'string' } }), environmentConfigs: object({ suspend: { type: 'boolean' } }) },
  },
  ClusterTrait: {
    storage: { parameters: object({ volumeName: { type: 'string' }, size: { type: 'string' } }), environmentConfigs: object({ storageClass: { type: 'string' } }) },
    ingress: { parameters: object({ host: { type: 'string' } }), environmentConfigs: object({ tls: { type: 'boolean' } }) },
  },
  ClusterWorkflow: {
    'dockerfile-builder': {
      parameters: object({
        repository: object({
          url: { type: 'string', 'x-openchoreo-component-parameter-repository-url': true },
          revision: object({ branch: { type: 'string', default: 'main' } }),
          appPath: { type: 'string' },
          secretRef: { type: 'string', 'x-openchoreo-component-parameter-repository-secret-ref': true },
        }),
        docker: object({ context: { type: 'string' }, filePath: { type: 'string' } }),
      }),
    },
  },
  ClusterProjectType: { default: { parameters: object({ team: { type: 'string' } }), environmentConfigs: object({ costCenter: { type: 'string' } }) } },
  ClusterResourceType: { postgres: { parameters: object({ version: { type: 'string' } }), environmentConfigs: object({ size: { type: 'string', enum: ['s', 'm', 'l'] } }) } },
};

/** What the extension knows about components, projects and resources. */
const details = {
  components: {
    api: {
      project: 'shop',
      componentType: { kind: 'ClusterComponentType', name: 'deployment/service' },
      traits: [{ kind: 'ClusterTrait', name: 'storage', instanceName: 'data' }, { kind: 'ClusterTrait', name: 'ingress', instanceName: 'public' }],
    },
  },
  projects: { shop: { type: { kind: 'ClusterProjectType', name: 'default' } } },
  resources: { db: { project: 'shop', type: { kind: 'ClusterResourceType', name: 'postgres' } } },
};

const live: CompletionData = { resourceNames, resourceSchemas, details, schemas };
const L = (text: string) => labels(text, live);
const I = (text: string, name: string) => item(text, name, live);
const edit = (text: string, name: string) => I(text, name).textEdit as TextEdit;

describe('reading the cursor', () => {
  const at = (text: string) => {
    const lines = text.split('\n');
    const line = lines.findIndex((l) => l.includes('|'));
    return readCursor(lines.map((l) => l.replace('|', '')), line, lines[line].indexOf('|'));
  };

  it('keys, values and list items, with [] for items', () => {
    expect(at('spec:\n  traits:\n    - name: x\n      |')).toMatchObject({ mode: 'key', path: ['spec', 'traits', '[]'] });
    expect(at('spec:\n  traits:\n    - name: |')).toMatchObject({ mode: 'value', path: ['spec', 'traits', '[]', 'name'], key: 'name' });
    expect(at('spec:\n  visibility:\n    - |')).toMatchObject({ mode: 'item', path: ['spec', 'visibility', '[]'] });
    expect(at('spec:\n  componentType:\n    na|')).toMatchObject({ mode: 'key', path: ['spec', 'componentType'], prefix: 'na', start: 4 });
  });

  it('lists at the same column as their key', () => {
    expect(at('spec:\n  traits:\n  - name: a\n    |')).toMatchObject({ path: ['spec', 'traits', '[]'] });
    expect(at('spec:\n  traits:\n  - name: a\n  |')).toMatchObject({ path: ['spec'] });
  });

  it('skip block scalar content and comments', () => {
    expect(at('spec:\n  description: >\n    foo: bar\n    baz: 1\n  # a comment\n  |')).toMatchObject({ mode: 'key', path: ['spec'] });
  });

  it('siblings above and below, within one list item', () => {
    const c = at('spec:\n  traits:\n    - name: a\n      kind: ClusterTrait\n    - instanceName: b\n      |\n      kind: Trait');
    expect(c.siblings.map((s) => s.key)).toEqual(['instanceName', 'kind']);
    expect(c.siblings.find((s) => s.key === 'kind')?.value).toBe('Trait');
  });

  it('quoted keys and values', () => {
    expect(at('metadata:\n  annotations:\n    "openchoreo.dev/display-name": "Sho|')).toMatchObject({ mode: 'value', key: 'openchoreo.dev/display-name', prefix: 'Sho' });
  });
});

describe('new documents', () => {
  it('scaffolds for every kind users write, with required spec fields', () => {
    const l = L('|');
    expect(l).toEqual(expect.arrayContaining(['oc-component', 'oc-workload', 'oc-releasebinding', 'oc-authzrolebinding', 'oc-clustertrait', 'oc-workflowrun', 'apiVersion', 'kind']));
    expect(l).not.toContain('oc-componentrelease');
    const component = inserted(I('|', 'oc-component'));
    expect(component).toContain('kind: Component\nmetadata:\n  name: ${1:my-component}\n  namespace: ${2:default}\nspec:');
    expect(component).toMatch(/owner:\n {4}projectName: \$\{\d+\}/);
    expect(component).toMatch(/componentType:\n {4}name: \$\{\d+\}/);
    expect(inserted(I('|', 'oc-clustertrait'))).not.toContain('namespace');
  });

  it('scaffolds in an empty document after ---', () => {
    expect(L(yaml('Project', 'spec: {}') + '\n---\n|')).toContain('oc-environment');
  });

  it('apiVersion and kind keys, then their values', () => {
    expect(L('apiVersion: openchoreo.dev/v1alpha1\n|')).toEqual(['kind']);
    expect(L('kind: |')).toEqual(expect.arrayContaining(['Component', 'ComponentType', 'Workload', 'ReleaseBinding']));
    expect(L('apiVersion: |')).toEqual(['openchoreo.dev/v1alpha1']);
  });

  it('replace a partly typed kind', () => {
    const e = edit('apiVersion: openchoreo.dev/v1alpha1\nkind: Compo|', 'Component');
    expect(e.range.start.character).toBe('kind: '.length);
  });
});

describe('keys from the schema', () => {
  it('root keys that are missing, never status', () => {
    expect(L('apiVersion: openchoreo.dev/v1alpha1\nkind: Component\n|')).toEqual(['metadata', 'spec']);
  });

  it('metadata keys, without the ones present', () => {
    expect(L(yaml('Component', '  |'))).toEqual(['namespace', 'labels', 'annotations']);
  });

  it('common labels and annotations', () => {
    expect(L(yaml('Component', '  labels:', '    |'))).toEqual(expect.arrayContaining(['openchoreo.dev/name', 'openchoreo.dev/project', 'app.kubernetes.io/name']));
    expect(L(yaml('Component', '  annotations:', '    openchoreo.dev/description: x', '    |'))).toEqual(['openchoreo.dev/display-name']);
  });

  it('spec keys, required ones first and marked', () => {
    const items = complete(yaml('Component', 'spec:', '  |'), live);
    const owner = items.find((i) => i.label === 'owner')!;
    expect(owner.detail).toContain('(required)');
    expect(owner.sortText! < items.find((i) => i.label === 'autoDeploy')!.sortText!).toBe(true);
  });

  it('keys of a nested object', () => {
    expect(L(yaml('Component', 'spec:', '  componentType:', '    |'))).toEqual(['kind', 'name']);
  });

  it('the first key of a new list item', () => {
    expect(L(yaml('Component', 'spec:', '  traits:', '    - |'))).toEqual(expect.arrayContaining(['name', 'kind', 'instanceName', 'parameters']));
  });

  it('a new item from the level of the list', () => {
    const e = edit(yaml('Component', 'spec:', '  traits:', '    |'), 'name');
    expect(e.newText.startsWith('- name')).toBe(true);
  });

  it('keys of map values: Workload endpoints by name', () => {
    expect(L(yaml('Workload', 'spec:', '  endpoints:', '    http:', '      |'))).toEqual(expect.arrayContaining(['type', 'port', 'visibility', 'basePath']));
  });

  it('lists of lists: pipeline target environments', () => {
    expect(L(yaml('DeploymentPipeline', 'spec:', '  promotionPaths:', '    - sourceEnvironmentRef:', '        name: development', '      targetEnvironmentRefs:', '        - |'))).toContain('name');
  });

  it('siblings below the cursor and in other list items', () => {
    expect(L(yaml('Component', 'spec:', '  componentType:', '    |', '    name: x'))).toEqual(['kind']);
    const second = L(yaml('Component', 'spec:', '  traits:', '    - name: a', '      kind: ClusterTrait', '    - name: b', '      |'));
    expect(second).toContain('kind');
  });

  it('replace a partly typed key', () => {
    const e = edit(yaml('Component', 'spec:', '  compo|'), 'componentType');
    expect(e.range.start.character).toBe(2);
    expect(e.range.end.character).toBe(7);
  });

  it('key snippets by type', () => {
    expect(inserted(I(yaml('Component', 'spec:', '  |'), 'autoDeploy'))).toBe('autoDeploy: ${1|true,false|}');
    expect(inserted(I(yaml('ReleaseBinding', 'spec:', '  |'), 'state'))).toMatch(/^state: \$\{1\|/);
    expect(inserted(I(yaml('ComponentType', 'spec:', '  resources:', '    - id: x', '      |'), 'includeWhen'))).toBe('includeWhen: \\${$1}');
  });

  it('a reference key fills in kind and name, with the names when there is one kind', () => {
    // Two kinds: the name's completions follow the kind picked first.
    expect(inserted(I(yaml('Environment', 'spec:', '  |'), 'dataPlaneRef'))).toBe('dataPlaneRef:\n  kind: ${1|DataPlane,ClusterDataPlane|}\n  name: $2');
    expect(inserted(I(yaml('Project', 'spec:', '  |'), 'deploymentPipelineRef'))).toMatch(/name: \$\{2\|standard\|\}$/);
  });
});

describe('values from the schema', () => {
  it('enum values', () => {
    expect(L(yaml('Workload', 'spec:', '  endpoints:', '    http:', '      type: |'))).toEqual(expect.arrayContaining(['HTTP', 'gRPC', 'TCP']));
  });

  it('booleans', () => {
    expect(L(yaml('Component', 'spec:', '  autoDeploy: |'))).toEqual(['true', 'false']);
  });

  it('enum values of scalar list items', () => {
    expect(L(yaml('Workload', 'spec:', '  endpoints:', '    http:', '      visibility:', '        - |'))).toEqual(expect.arrayContaining(['project', 'external']));
  });

  it('a CEL expression for fields that take one', () => {
    expect(inserted(I(yaml('ComponentType', 'spec:', '  resources:', '    - id: x', '      forEach: |'), '${…}'))).toBe('\\${$1}');
  });
});

describe('resource names', () => {
  it('a referenced kind', () => {
    expect(L(yaml('Component', 'spec:', '  owner:', '    projectName: |'))).toEqual(['shop', 'bank']);
    expect(L(yaml('ReleaseBinding', 'spec:', '  environment: |'))).toEqual(['development', 'staging']);
  });

  it('namespaces', () => {
    expect(L(yaml('Component', '  namespace: |'))).toEqual(['default', 'gitops-demo']);
  });

  it('both kinds of a reference, or the kind next to it (above or below)', () => {
    expect(L(yaml('Component', 'spec:', '  componentType:', '    name: |'))).toEqual(['deployment/web', 'deployment/service', 'cronjob/task']);
    expect(L(yaml('Component', 'spec:', '  componentType:', '    kind: ClusterComponentType', '    name: |'))).toEqual(['deployment/service', 'cronjob/task']);
    expect(L(yaml('Component', 'spec:', '  componentType:', '    name: |', '    kind: ComponentType'))).toEqual(['deployment/web']);
  });

  it('in list items', () => {
    expect(L(yaml('Component', 'spec:', '  traits:', '    - kind: ClusterTrait', '      name: |'))).toEqual(['storage', 'ingress']);
  });

  it('replace a name with a slash in it', () => {
    const e = edit(yaml('Component', 'spec:', '  componentType:', '    name: deployment/se|'), 'deployment/service');
    expect(e.range.start.character).toBe('    name: '.length);
  });

  it('inside quotes', () => {
    const e = edit(yaml('Component', 'spec:', '  owner:', '    projectName: "sh|'), 'shop');
    expect(e.range.start.character).toBe('    projectName: "'.length);
  });

  it('kinds referenced since 1.3.3 markers: roles, workflows, secret references, planes', () => {
    expect(L(yaml('AuthzRoleBinding', 'spec:', '  roleMappings:', '    - roleRef:', '        kind: ClusterAuthzRole', '        name: |'))).toEqual(['admin']);
    expect(L(yaml('ClusterAuthzRoleBinding', 'spec:', '  roleMappings:', '    - roleRef:', '        name: |'))).toEqual(['admin']);
    expect(L(yaml('WorkflowRun', 'spec:', '  workflow:', '    name: |'))).toEqual(['local-build', 'dockerfile-builder']);
    expect(L(yaml('Workload', 'spec:', '  container:', '    env:', '      - key: DB_USER', '        valueFrom:', '          secretKeyRef:', '            name: |'))).toEqual(['git-token', 'db-creds']);
    expect(L(yaml('SecretReference', 'spec:', '  targetPlane:', '    kind: ClusterWorkflowPlane', '    name: |'))).toEqual(['default-wp']);
    expect(L(yaml('ObservabilityAlertsNotificationChannel', 'spec:', '  environment: |'))).toEqual(['development', 'staging']);
    expect(L(yaml('ProjectReleaseBinding', 'spec:', '  environment: |'))).toEqual(['development', 'staging']);
  });

  it('names declared in the same file', () => {
    const text = [yaml('Environment', 'spec:', '  dataPlaneRef: {kind: ClusterDataPlane, name: default}').replace('name: test', 'name: qa'), '---', yaml('ReleaseBinding', 'spec:', '  environment: |')].join('\n');
    expect(L(text)).toEqual(['development', 'staging', 'qa']);
  });
});

describe('authorization actions', () => {
  it('actions of a role, with wildcards', () => {
    expect(L(yaml('ClusterAuthzRole', 'spec:', '  actions:', '    - |'))).toEqual(['component:view', 'component:create', 'project:view', '*', 'component:*', 'project:*']);
  });

  it('actions of a binding condition', () => {
    expect(L(yaml('AuthzRoleBinding', 'spec:', '  roleMappings:', '    - roleRef: {kind: AuthzRole, name: viewer}', '      conditions:', '        - actions:', '            - |'))).toContain('component:view');
  });
});

describe('names that depend on another field', () => {
  it("releases of the binding's component", () => {
    expect(L(yaml('ReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '    componentName: api', '  releaseName: |'))).toEqual(['api-1', 'api-2']);
    expect(I(yaml('ReleaseBinding', 'spec:', '  owner:', '    componentName: api', '  releaseName: |'), 'api-1').detail).toBe('ComponentRelease (api)');
    expect(L(yaml('ReleaseBinding', 'spec:', '  releaseName: |'))).toEqual(['api-1', 'api-2', 'web-1']);
  });

  it('project and resource releases', () => {
    expect(L(yaml('ProjectReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '  projectRelease: |'))).toEqual(['shop-1']);
    expect(L(yaml('ResourceReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '    resourceName: db', '  resourceRelease: |'))).toEqual(['db-1']);
  });

  it("components and resources of the owner's project, else all", () => {
    expect(L(yaml('ReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '    componentName: |'))).toEqual(['api', 'web']);
    expect(L(yaml('Workload', 'spec:', '  owner:', '    componentName: |'))).toEqual(['api', 'web', 'worker']);
    expect(L(yaml('ResourceReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '    resourceName: |'))).toEqual(['db']);
  });

  it("endpoints of a dependency's component", () => {
    expect(L(yaml('Workload', 'spec:', '  dependencies:', '    endpoints:', '      - component: api', '        name: |'))).toEqual(['http', 'grpc']);
  });

  it('endpoints declared by a Workload in the same file', () => {
    const text = [
      yaml('Workload', 'spec:', '  owner: {projectName: shop, componentName: orders}', '  endpoints:', '    rest: {type: HTTP, port: 80}'),
      '---',
      yaml('Workload', 'spec:', '  dependencies:', '    endpoints:', '      - component: orders', '        name: |'),
    ].join('\n');
    expect(L(text)).toEqual(['rest']);
  });

  it('keys of the SecretReference a secretKeyRef names', () => {
    expect(L(yaml('Workload', 'spec:', '  container:', '    env:', '      - key: DB_PASS', '        valueFrom:', '          secretKeyRef:', '            name: db-creds', '            key: |'))).toEqual(['username', 'password']);
  });
});

describe('sections whose schema comes from another resource', () => {
  const component = (...lines: string[]) => yaml('Component', 'spec:', '  owner:', '    projectName: shop', '  componentType:', '    kind: ClusterComponentType', '    name: deployment/service', ...lines);

  it('Component parameters from its type, with types, defaults and the source', () => {
    const items = complete(component('  parameters:', '    |'), live);
    expect(items.map((i) => i.label)).toEqual(['replicas', 'tier', 'enabled', 'resources', 'ports', 'storage']);
    expect(items.find((i) => i.label === 'replicas')?.documentation).toMatchObject({ value: expect.stringContaining('From ClusterComponentType service') });
    expect(inserted(items.find((i) => i.label === 'replicas')!)).toBe('replicas: ${1:1}');
  });

  it('nested parameters, $refs and list items', () => {
    expect(L(component('  parameters:', '    resources:', '      |'))).toEqual(['cpu', 'memory']);
    expect(L(component('  parameters:', '    storage:', '      |'))).toEqual(['className']);
    expect(L(component('  parameters:', '    ports:', '      - |'))).toEqual(['name', 'port']);
  });

  it('parameter values: enums, booleans, defaults', () => {
    expect(L(component('  parameters:', '    tier: |'))).toEqual(['small', 'large']);
    expect(L(component('  parameters:', '    enabled: |'))).toEqual(['true', 'false']);
    expect(L(component('  parameters:', '    replicas: |'))).toEqual(['1']);
  });

  it('parameters of a type declared in the same file', () => {
    const text = [
      yaml('ComponentType', 'spec:', '  workloadType: deployment', '  parameters:', '    openAPIV3Schema:', '      type: object', '      properties:', '        port: {type: integer}').replace('name: test', 'name: local'),
      '---',
      yaml('Component', 'spec:', '  componentType:', '    kind: ComponentType', '    name: deployment/local', '  parameters:', '    |'),
    ].join('\n');
    expect(L(text)).toEqual(['port']);
  });

  it('workflow parameters, nested, and the SecretReference a secret-ref parameter names', () => {
    const wf = (...lines: string[]) => component('  workflow:', '    kind: ClusterWorkflow', '    name: dockerfile-builder', '    parameters:', ...lines);
    expect(L(wf('      |'))).toEqual(['repository', 'docker']);
    expect(L(wf('      repository:', '        |'))).toEqual(['url', 'revision', 'appPath', 'secretRef']);
    expect(L(wf('      repository:', '        revision:', '          branch: |'))).toEqual(['main']);
    expect(L(wf('      repository:', '        secretRef: |'))).toEqual(['git-token', 'db-creds']);
  });

  it('WorkflowRun parameters', () => {
    expect(L(yaml('WorkflowRun', 'spec:', '  workflow:', '    kind: ClusterWorkflow', '    name: dockerfile-builder', '    parameters:', '      docker:', '        |'))).toEqual(['context', 'filePath']);
  });

  it("trait parameters of the entry under the cursor, and an embedded trait's environment configs", () => {
    expect(L(component('  traits:', '    - name: ingress', '      kind: ClusterTrait', '      instanceName: web', '    - name: storage', '      kind: ClusterTrait', '      parameters:', '        |'))).toEqual(['volumeName', 'size']);
    const embedded = (section: string) => yaml('ComponentType', 'spec:', '  workloadType: deployment', '  traits:', '    - name: storage', '      kind: ClusterTrait', '      instanceName: data', `      ${section}:`, '        |');
    expect(L(embedded('parameters'))).toEqual(['volumeName', 'size']);
    expect(L(embedded('environmentConfigs'))).toEqual(['storageClass']);
  });

  it("ReleaseBinding environment configs of its component's type", () => {
    const binding = (...lines: string[]) => yaml('ReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '    componentName: api', ...lines);
    expect(L(binding('  componentTypeEnvironmentConfigs:', '    |'))).toEqual(['hostname']);
    // Without the component's details: every component type's environment configs.
    expect(L(yaml('ReleaseBinding', 'spec:', '  componentTypeEnvironmentConfigs:', '    |'))).toEqual(['hostname', 'suspend']);
  });

  it("ReleaseBinding trait environment configs: the component's trait instances, then each trait's configs", () => {
    const binding = (...lines: string[]) => yaml('ReleaseBinding', 'spec:', '  owner:', '    componentName: api', '  traitEnvironmentConfigs:', ...lines);
    expect(L(binding('    |'))).toEqual(['data', 'public']);
    expect(L(binding('    data:', '      |'))).toEqual(['storageClass']);
    expect(L(binding('    public:', '      tls: |'))).toEqual(['true', 'false']);
  });

  it('project and resource binding environment configs', () => {
    expect(L(yaml('ProjectReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '  environmentConfigs:', '    |'))).toEqual(['costCenter']);
    expect(L(yaml('ResourceReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '    resourceName: db', '  resourceTypeEnvironmentConfigs:', '    size: |'))).toEqual(['s', 'm', 'l']);
  });

  it('Project and Resource parameters from their types', () => {
    expect(L(yaml('Project', 'spec:', '  type:', '    kind: ClusterProjectType', '    name: default', '  parameters:', '    |'))).toEqual(['team']);
    expect(L(yaml('Resource', 'spec:', '  type:', '    kind: ClusterResourceType', '    name: postgres', '  parameters:', '    |'))).toEqual(['version']);
  });

  it('JSON Schema keywords in the schemas types declare', () => {
    const schemaAt = (...lines: string[]) => yaml('ComponentType', 'spec:', '  workloadType: deployment', '  parameters:', '    openAPIV3Schema:', ...lines);
    expect(L(schemaAt('      |'))).toEqual(expect.arrayContaining(['type', 'properties', 'required', 'default', 'enum', 'description', 'items', '$defs']));
    expect(L(schemaAt('      type: |'))).toEqual(['object', 'string', 'integer', 'number', 'boolean', 'array']);
    expect(L(schemaAt('      properties:', '        port:', '          |'))).toEqual(expect.arrayContaining(['type', 'minimum', 'default']));
    expect(L(yaml('Workflow', 'spec:', '  parameters:', '    openAPIV3Schema:', '      properties:', '        url:', '          |')))
      .toEqual(expect.arrayContaining(['x-openchoreo-component-parameter-repository-url', 'x-openchoreo-component-parameter-repository-secret-ref']));
  });
});
