// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { bindingLenses, componentLenses, declaredResources, endpointLenses, portalUrl } from '../editor/resourceCodeLens';

const now = Date.parse('2026-12-01T12:00:00Z');
const component = { line: 0, kind: 'Component', name: 'api', project: 'shop' };
const readyCondition = (status: string, reason?: string) => ({ conditions: [{ type: 'Ready', status, reason, message: reason && `${reason} message` }] });

describe('resource CodeLens', () => {
  it('finds each resource of a file and the line its document starts on', () => {
    const text = [
      'apiVersion: openchoreo.dev/v1alpha1', 'kind: Component', 'metadata:', '  name: api', 'spec:', '  owner:', '    projectName: shop',
      '---', '# a comment', 'apiVersion: openchoreo.dev/v1alpha1', 'kind: ReleaseBinding', 'metadata:', '  name: api-dev', '  namespace: team',
      'spec:', '  owner:', '    projectName: shop', '    componentName: api',
      '---', 'apiVersion: v1', 'kind: ConfigMap', 'metadata:', '  name: other',
    ].join('\n');
    expect(declaredResources(text)).toEqual([
      { line: 0, kind: 'Component', name: 'api', namespace: undefined, project: 'shop', component: undefined },
      { line: 9, kind: 'ReleaseBinding', name: 'api-dev', namespace: 'team', project: 'shop', component: 'api' },
    ]);
  });

  it('a Component: its environments (lines included), the latest build, the portal', () => {
    const bindings = [
      { metadata: { name: 'api-dev' }, spec: { owner: { componentName: 'api' }, environment: 'development', releaseName: 'api-2' }, status: readyCondition('True') },
      { metadata: { name: 'api-next-dev' }, spec: { owner: { componentName: 'api', releaseLine: 'next' }, environment: 'development' }, status: readyCondition('False', 'ImagePullBackOff') },
      { metadata: { name: 'api-prod' }, spec: { owner: { componentName: 'api' }, environment: 'production' } },
    ];
    const runs = [
      { metadata: { name: 'api-build-1', creationTimestamp: '2026-11-30T12:00:00Z' }, status: { phase: 'Succeeded' } },
      { metadata: { name: 'api-build-2', creationTimestamp: '2026-12-01T10:00:00Z' }, status: { conditions: [{ type: 'WorkflowFailed', status: 'True' }] } },
    ];
    const lenses = componentLenses(component, 'default', bindings, runs, 'http://openchoreo.localhost:8080', now);
    expect(lenses.map((l) => l.title)).toEqual([
      '$(server-environment) development ✓  development (next) ✗  production …',
      '$(error) Build failed 2h ago',
      '$(link-external) Open in Portal',
    ]);
    expect(lenses[0].tooltip).toContain('ImagePullBackOff message');
    expect((lenses[1].arguments![0] as { resourceName: string }).resourceName).toBe('api-build-2');
    expect(String((lenses[2].arguments![0] as { toString(): string }).toString())).toContain('/catalog/default/component/api');
  });

  it('a Component nobody deployed yet, without builds or a portal', () => {
    expect(componentLenses(component, 'default', [], [], undefined, now).map((l) => l.title)).toEqual(['$(server-environment) Not deployed']);
  });

  it('a ReleaseBinding: ready or why not, and its logs', () => {
    const r = { line: 0, kind: 'ReleaseBinding', name: 'api-dev', project: 'shop', component: 'api' };
    expect(bindingLenses(r, 'default', { spec: { environment: 'development' }, status: readyCondition('True') }).map((l) => l.title))
      .toEqual(['$(pass) Ready in development', '$(output) Logs']);
    expect(bindingLenses(r, 'default', { spec: { environment: 'development' }, status: readyCondition('False', 'Degraded') })[0].title).toBe('$(error) Not ready: Degraded');
    expect(bindingLenses(r, 'default', undefined).map((l) => l.title)).toEqual(['$(circle-outline) Not on the cluster yet']);
  });

  it('an Endpoint: the URL of each environment it resolved one in', () => {
    const lenses = endpointLenses([
      { spec: { environment: 'development' }, status: { urls: { external: { scheme: 'https', host: 'dev.example.com', port: 443 } } } },
      { spec: { environment: 'staging' }, status: {} },
    ]);
    expect(lenses.map((l) => l.title)).toEqual(['$(globe) development: https://dev.example.com']);
  });

  it('derives the portal from the control plane unless set', () => {
    expect(portalUrl(undefined, 'http://api.openchoreo.localhost:8080')).toBe('http://openchoreo.localhost:8080');
    expect(portalUrl('https://portal.example.com', 'http://api.x')).toBe('https://portal.example.com');
    expect(portalUrl(undefined, 'https://cp.example.com')).toBeUndefined();
  });
});
