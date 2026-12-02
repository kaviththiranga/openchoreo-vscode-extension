// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { chunkKey, chunks, clusterVersion } from '../gitops/clusterQuickDiff';
import { errorComponent, occArgs, taskLabel } from '../tasks/occTasks';
import { asNewDocuments, parseDockerRun, parseKubernetesWorkload, workloadYaml } from '../editor/dropPaste';
import { incoming, pointsAt, refAt, referencesOf, type Resource } from '../editor/ownership';
import { forwardedPort, kubectlArgs, servicePorts } from '../devloop/portForward';

vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode')>();
  return { ...actual, DocumentDropOrPasteEditKind: undefined, CallHierarchyItem: class {} };
});

describe('cluster quick diff', () => {
  const file = [
    '# shop project',
    'apiVersion: openchoreo.dev/v1alpha1',
    'kind: Project',
    'metadata:',
    '  name: shop',
    'spec:',
    '  deploymentPipelineRef:',
    '    name: standard',
    '---',
    'apiVersion: openchoreo.dev/v1alpha1',
    'kind: Component',
    'metadata:',
    '  name: cart',
    '---',
    'apiVersion: v1',
    'kind: ConfigMap',
  ].join('\n');

  it('splits a file into documents with their separators', () => {
    expect(chunks(file)).toHaveLength(3);
    expect(chunkKey(chunks(file)[0])).toMatchObject({ kind: 'Project', name: 'shop' });
    expect(chunkKey(chunks(file)[2])).toBeUndefined();
  });

  it('builds the file as the cluster has it, keeping what it cannot compare', () => {
    const live = { apiVersion: 'openchoreo.dev/v1alpha1', kind: 'Project', metadata: { name: 'shop', uid: 'x' }, spec: { deploymentPipelineRef: { name: 'fast' } }, status: {} };
    const out = clusterVersion(file, (k) => (k.kind === 'Project' ? live : 'missing'));
    const docs = parseAllDocuments(out).map((d) => d.toJS());
    expect(docs[0]).toEqual({ apiVersion: 'openchoreo.dev/v1alpha1', kind: 'Project', metadata: { name: 'shop' }, spec: { deploymentPipelineRef: { name: 'fast' } } });
    expect(out).not.toContain('name: cart');
    expect(out.endsWith('apiVersion: v1\nkind: ConfigMap')).toBe(true);
    expect(clusterVersion(file, () => 'unreadable')).toBe(file);
  });
});

describe('occ tasks', () => {
  it('build occ commands and labels', () => {
    expect(occArgs({ type: 'openchoreo', action: 'build', component: 'api', namespace: 'acme', project: 'shop' })).toEqual(['component', 'workflow', 'run', 'api', '--namespace', 'acme', '--project', 'shop']);
    expect(occArgs({ type: 'openchoreo', action: 'deploy', component: 'api', environment: 'staging' })).toEqual(['component', 'deploy', 'api', '--to', 'staging']);
    expect(occArgs({ type: 'openchoreo', action: 'apply' })).toEqual(['apply', '-f', '${file}']);
    expect(() => occArgs({ type: 'openchoreo', action: 'build' })).toThrow(/component/);
    expect(taskLabel({ type: 'openchoreo', action: 'promote', project: 'shop', environment: 'prod' })).toBe('promote project shop to prod');
    expect(taskLabel({ type: 'openchoreo', action: 'generate-releases' })).toBe('generate releases (all components)');
  });

  it('find the component an occ error is about', () => {
    expect(errorComponent('Error generating release for component doclet/frontend: component type not found')).toEqual({ project: 'doclet', component: 'frontend' });
    expect(errorComponent('Error: something else')).toBeUndefined();
  });
});

describe('drop and paste', () => {
  it('turn docker run into a Workload', () => {
    const parts = parseDockerRun('docker run -d --name My_API -p 8080:3000 -e DB_HOST=db -e "GREETING=hello world" --restart always ghcr.io/acme/api:1.2 serve --verbose')!;
    expect(parts).toEqual({ name: 'my-api', image: 'ghcr.io/acme/api:1.2', env: [{ key: 'DB_HOST', value: 'db' }, { key: 'GREETING', value: 'hello world' }], ports: [3000], args: ['serve', '--verbose'] });
    const yaml = parse(workloadYaml(parts, { namespace: 'default', project: 'shop' }));
    expect(yaml).toMatchObject({ kind: 'Workload', metadata: { name: 'my-api' }, spec: { owner: { projectName: 'shop', componentName: 'my-api' }, container: { image: 'ghcr.io/acme/api:1.2' }, endpoints: { http: { type: 'HTTP', port: 3000 } } } });
    expect(parseDockerRun('podman run nginx')?.name).toBe('nginx');
    expect(parseDockerRun('docker build .')).toBeUndefined();
  });

  it('turn a Kubernetes Deployment into a Workload', () => {
    const deployment = [
      'apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: web', 'spec:', '  template:', '    spec:', '      containers:',
      '        - image: nginx:1.25', '          ports: [{containerPort: 80}, {containerPort: 9090}]', '          env: [{name: MODE, value: prod}, {name: SECRET, valueFrom: {}}]',
    ].join('\n');
    const parts = parseKubernetesWorkload(deployment)!;
    expect(parts).toMatchObject({ name: 'web', image: 'nginx:1.25', ports: [80, 9090], env: [{ key: 'MODE', value: 'prod' }] });
    expect(Object.keys(parse(workloadYaml(parts, { namespace: 'd', project: 'p' })).spec.endpoints)).toEqual(['port-80', 'port-9090']);
    expect(parseKubernetesWorkload('apiVersion: openchoreo.dev/v1alpha1\nkind: Deployment')).toBeUndefined();
  });

  it('insert as new documents', () => {
    expect(asNewDocuments('', 'kind: A\n')).toBe('kind: A\n');
    expect(asNewDocuments('kind: B\n', 'kind: A\n')).toBe('---\nkind: A\n');
    expect(asNewDocuments('kind: B', 'kind: A\n')).toBe('\n---\nkind: A\n');
    expect(asNewDocuments('kind: B\n---\n', 'kind: A\n')).toBe('kind: A\n');
  });
});

describe('ownership hierarchy', () => {
  const r = (kind: string, name: string, spec: Record<string, unknown>): Resource => ({ kind, name, namespace: 'default', body: { spec } });
  const all = [
    r('Component', 'api', { owner: { projectName: 'shop' }, componentType: { kind: 'ClusterComponentType', name: 'deployment/service' }, traits: [{ kind: 'Trait', name: 'storage', instanceName: 'data' }], workflow: { kind: 'ClusterWorkflow', name: 'docker' } }),
    r('Component', 'web', { owner: { projectName: 'shop' }, componentType: { kind: 'ComponentType', name: 'deployment/service' } }),
    r('ReleaseBinding', 'api-dev', { owner: { projectName: 'shop', componentName: 'api' }, environment: 'development', releaseName: 'api-1' }),
    r('Project', 'shop', { deploymentPipelineRef: { name: 'standard' } }),
  ];

  it('knows what a resource refers to', () => {
    expect(referencesOf(all[0])).toEqual([
      { kind: 'Project', name: 'shop' }, { kind: 'ClusterComponentType', name: 'service' }, { kind: 'ClusterWorkflow', name: 'docker' }, { kind: 'Trait', name: 'storage' },
    ]);
    expect(referencesOf(all[2])).toEqual([{ kind: 'Project', name: 'shop' }, { kind: 'Component', name: 'api' }, { kind: 'Environment', name: 'development' }, { kind: 'ComponentRelease', name: 'api-1' }]);
  });

  it('finds what uses a resource', () => {
    expect(incoming({ kind: 'ClusterComponentType', name: 'service' }, all).map((x) => x.name)).toEqual(['api']);
    expect(incoming({ kind: 'Project', name: 'shop' }, all).map((x) => x.name)).toEqual(['api', 'web', 'api-dev']);
    expect(incoming({ kind: 'Component', name: 'api' }, all).map((x) => x.name)).toEqual(['api-dev']);
    expect(pointsAt({ kind: 'Trait', name: 'storage' }, { kind: 'ClusterTrait', name: 'storage' })).toBe(false);
  });

  it('reads the resource at the cursor: a reference, else the document', () => {
    const text = ['apiVersion: openchoreo.dev/v1alpha1', 'kind: Component', 'metadata:', '  name: api', 'spec:', '  owner:', '    projectName: shop', '  componentType:', '    kind: ClusterComponentType', '    name: deployment/service', '  traits:', '    - name: storage', '      instanceName: data'].join('\n');
    expect(refAt(text, text.indexOf('deployment/service') + 3)).toEqual({ kind: 'ClusterComponentType', name: 'service' });
    expect(refAt(text, text.indexOf('shop'))).toEqual({ kind: 'Project', name: 'shop' });
    expect(refAt(text, text.indexOf('storage'))).toEqual({ kind: 'Trait', name: 'storage' });
    expect(refAt(text, text.indexOf('api'))).toEqual({ kind: 'Component', name: 'api' });
  });
});

describe('port forward', () => {
  it('finds the Services a binding rendered and reads kubectl output', () => {
    const tree = [{ name: 'api-dev', targetPlane: 'dataplane' as const, nodes: [
      { object: { kind: 'Service', metadata: { name: 'api', namespace: 'dp-x' }, spec: { ports: [{ port: 8080, name: 'http' }] } } },
      { object: { kind: 'Deployment', metadata: { name: 'api', namespace: 'dp-x' } } },
    ] }, { name: 'obs', targetPlane: 'observabilityplane' as const, nodes: [{ object: { kind: 'Service', metadata: { name: 'x', namespace: 'o' }, spec: { ports: [{ port: 1 }] } } }] }];
    expect(servicePorts(tree as never)).toEqual([{ namespace: 'dp-x', service: 'api', port: 8080, portName: 'http' }]);
    expect(forwardedPort('Forwarding from 127.0.0.1:38345 -> 9555\nForwarding from [::1]:38345 -> 9555')).toBe(38345);
    expect(forwardedPort('error: services "x" not found')).toBeUndefined();
    expect(kubectlArgs({ namespace: 'dp-x', service: 'api', port: 8080 }, 'k3d-dp')).toEqual(['--context', 'k3d-dp', 'port-forward', '-n', 'dp-x', 'svc/api', ':8080']);
  });
});
