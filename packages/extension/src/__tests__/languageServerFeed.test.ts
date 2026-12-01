// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { pushResourceNames, pushResourceSchemas } from '../services/languageServerFeed';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import type { ManagedLanguageClient } from '../services/occLanguageServer';

function fixture() {
  const api = { GET: vi.fn(async (path: string) => {
    if (path === '/api/v1/namespaces') return { data: { items: [{ metadata: { name: 'default' } }] } };
    if (path.endsWith('/componentreleases')) return { data: { items: [{ metadata: { name: 'r1' }, spec: { owner: { componentName: 'app' } } }] } };
    return { data: { items: [{ metadata: { name: 'service' }, spec: {
      parameters: { openAPIV3Schema: { type: 'object', properties: { greeting: { type: 'string' } } } },
      environmentConfigs: { openAPIV3Schema: { type: 'object', properties: { size: { type: 'integer' } } } },
    } }] } };
  }) };
  const manager = { getClient: vi.fn(async () => api) } as unknown as ApiClientManager;
  const auth = { getContextInfo: () => ({ namespace: 'default' }) } as OccConfigAuthProvider;
  const sendNotification = vi.fn(async (_method: string, _params: unknown) => {});
  const client = { isRunning: () => true, sendNotification } as unknown as ManagedLanguageClient;
  return { api, manager, auth, sendNotification, client };
}
describe('cluster completion feeds', () => {
  it('preserves resource names, scoped releases, and schema sections', async () => {
    const f = fixture();
    await pushResourceNames(f.client, f.manager, f.auth);
    await pushResourceSchemas(f.client, f.manager, f.auth);
    expect(f.sendNotification).toHaveBeenCalledWith('openchoreo/updateResources', expect.objectContaining({ 'ComponentRelease:app': ['r1'], Namespace: ['default'] }));
    expect(f.sendNotification).toHaveBeenCalledWith('openchoreo/updateResourceSchemas', expect.objectContaining({ ComponentType: { service: {
      parameters: expect.objectContaining({ type: 'object' }), environmentConfigs: expect.objectContaining({ type: 'object' }),
    } } }));
  });
  it('merges GitOps names without inventing cluster navigation targets or completing failed kinds', async () => {
    const f = fixture();
    const get = f.api.GET.getMockImplementation()!;
    f.api.GET.mockImplementation(async path => {
      if (path.endsWith('/traits')) throw new Error('Forbidden');
      return get(path);
    });
    const repoNames = vi.fn(() => ({ ComponentType: ['service', 'repo-only', 'repo-only'], Trait: ['repo-trait'] }));
    await pushResourceNames(f.client, f.manager, f.auth, () => true, {contextId: 'ctx', namespace: 'default', generation: 1}, repoNames);
    expect(repoNames).toHaveBeenCalledWith('default');
    const names = f.sendNotification.mock.calls.find(([method]) => method === 'openchoreo/updateResources')?.[1] as Record<string, string[]>;
    expect(names.ComponentType).toEqual(['service', 'repo-only']);
    expect(names.Trait).toBeUndefined();
    const locations = f.sendNotification.mock.calls.find(([method]) => method === 'openchoreo/updateResourceLocations')?.[1] as {resources: Array<{name: string}>};
    expect(locations.resources.some(item => item.name === 'service')).toBe(true);
    expect(locations.resources.some(item => item.name === 'repo-only' || item.name === 'repo-trait')).toBe(false);
  });
  it('names component types the way a Component references them', async () => {
    const f = fixture();
    const get = f.api.GET.getMockImplementation()!;
    f.api.GET.mockImplementation(async path => {
      if (path.endsWith('/clustercomponenttypes')) {
        return { data: { items: [
          { metadata: { name: 'service' }, spec: { workloadType: 'deployment' } },
          { metadata: { name: 'scheduled-task' }, spec: { workloadType: 'cronjob' } },
        ] } };
      }
      return get(path);
    });
    await pushResourceNames(f.client, f.manager, f.auth, () => true, undefined, () => ({ ClusterComponentType: ['deployment/repo-type'] }));
    const names = f.sendNotification.mock.calls.find(([method]) => method === 'openchoreo/updateResources')?.[1] as Record<string, string[]>;
    expect(names.ClusterComponentType).toEqual(['deployment/service', 'cronjob/scheduled-task', 'deployment/repo-type']);
    expect(names.Trait).toEqual(['service']);
  });
  it('scopes names by the field that selects them, and sends details only when asked', async () => {
    const f = fixture();
    const get = f.api.GET.getMockImplementation()!;
    const list = (...items: unknown[]) => ({ data: { items } }) as never;
    f.api.GET.mockImplementation(async path => {
      if (path.endsWith('/components')) return list(
        { metadata: { name: 'api' }, spec: { owner: { projectName: 'shop' }, componentType: { kind: 'ClusterComponentType', name: 'deployment/service' },
          workflow: { kind: 'ClusterWorkflow', name: 'dockerfile-builder' }, traits: [{ kind: 'ClusterTrait', name: 'storage', instanceName: 'data' }] } },
      );
      if (path.endsWith('/projects')) return list({ metadata: { name: 'shop' }, spec: { type: { kind: 'ClusterProjectType', name: 'default' } } });
      if (path.endsWith('/projectreleases')) return list({ metadata: { name: 'shop-1' }, spec: { owner: { projectName: 'shop' } } });
      if (path.endsWith('/resourcereleases')) return list({ metadata: { name: 'db-1' }, spec: { owner: { projectName: 'shop', resourceName: 'db' } } });
      if (path.endsWith('/resources')) return list({ metadata: { name: 'db' }, spec: { owner: { projectName: 'shop' }, type: { kind: 'ClusterResourceType', name: 'postgres' } } });
      if (path.endsWith('/workloads')) return list(
        { metadata: { name: 'api-workload' }, spec: { owner: { componentName: 'api' }, endpoints: { http: {}, grpc: {} } } },
        { metadata: { name: 'api-next-workload' }, spec: { owner: { componentName: 'api', releaseLine: 'next' } } },
      );
      if (path.endsWith('/endpoints')) return list({ metadata: { name: 'api-public' }, spec: { owner: { projectName: 'shop' }, type: { kind: 'ClusterEndpointType', name: 'route' } } });
      if (path.endsWith('/endpointreleases')) return list({ metadata: { name: 'api-public-1' }, spec: { owner: { projectName: 'shop', endpointName: 'api-public' } } });
      if (path.endsWith('/secretreferences')) return list({ metadata: { name: 'db-creds' }, spec: { data: [{ secretKey: 'username' }, { secretKey: 'password' }] } });
      if (path === '/api/v1/authz/actions') return { data: [{ name: 'component:view', lowestScope: 'component' }, { name: 'project:view', lowestScope: 'project' }] } as never;
      return get(path);
    });
    await pushResourceNames(f.client, f.manager, f.auth, () => true, undefined, undefined, { details: true });
    const names = f.sendNotification.mock.calls.find(([method]) => method === 'openchoreo/updateResources')?.[1] as Record<string, string[]>;
    expect(names).toMatchObject({
      'Component:shop': ['api'], 'ProjectRelease:shop': ['shop-1'], 'ResourceRelease:db': ['db-1'], 'Resource:shop': ['db'],
      'WorkloadEndpoint:api': ['http', 'grpc'], 'SecretReferenceKey:db-creds': ['username', 'password'],
      'ReleaseLine:api': ['next'], 'EndpointRelease:api-public': ['api-public-1'], Endpoint: ['api-public'],
      Resource: ['db'], SecretReference: ['db-creds'], AuthzAction: ['component:view', 'project:view'],
    });
    expect(f.sendNotification).toHaveBeenCalledWith('openchoreo/updateResourceDetails', {
      components: { api: { project: 'shop', componentType: { kind: 'ClusterComponentType', name: 'deployment/service' },
        workflow: { kind: 'ClusterWorkflow', name: 'dockerfile-builder' }, traits: [{ kind: 'ClusterTrait', name: 'storage', instanceName: 'data' }] } },
      projects: { shop: { type: { kind: 'ClusterProjectType', name: 'default' } } },
      resources: { db: { project: 'shop', type: { kind: 'ClusterResourceType', name: 'postgres' } } },
      endpoints: { 'api-public': { project: 'shop', type: { kind: 'ClusterEndpointType', name: 'route' } } },
    });
    expect(names.ReleaseLine).toBeUndefined(); // no namespace-wide list: never checked unscoped

    f.sendNotification.mockClear();
    await pushResourceNames(f.client, f.manager, f.auth);
    expect(f.sendNotification.mock.calls.map(([method]) => method)).not.toContain('openchoreo/updateResourceDetails');
  });
  it.each([pushResourceNames, pushResourceSchemas])('discards results fetched for an obsolete context', async push => {
    const f = fixture();
    let current = true;
    f.api.GET.mockImplementation(async () => { current = false; return { data: { items: [] } }; });
    await push(f.client, f.manager, f.auth, () => current);
    expect(f.sendNotification).not.toHaveBeenCalled();
  });
  it.each([pushResourceNames, pushResourceSchemas])('does not send to a stopped client', async push => {
    const f = fixture();
    f.client.isRunning = () => false;
    await push(f.client, f.manager, f.auth);
    expect(f.sendNotification).not.toHaveBeenCalled();
  });
  it.each([pushResourceNames, pushResourceSchemas])('handles rejected notifications without breaking explorer actions', async push => {
    const f = fixture();
    f.sendNotification.mockRejectedValueOnce(new Error('Disconnected'));
    await expect(push(f.client, f.manager, f.auth)).resolves.toBeUndefined();
  });
});
