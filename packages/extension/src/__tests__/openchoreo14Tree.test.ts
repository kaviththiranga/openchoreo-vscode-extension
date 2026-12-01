// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { endpointSummary, endpointUrl, ResourceExplorerProvider } from '../treeView/resourceExplorer';
import { lineOf, lineOwner, newBindingName, onLine } from '../services/releaseLines';
import type { ResourceNodeData } from '../treeView/types';

type Get = (path: string, init?: { params?: { query?: Record<string, string> } }) => Promise<unknown>;

function explorer(routes: Record<string, unknown>, fallback: Get = async () => ({ data: { items: [] } })) {
  const api = {
    GET: async (path: string, init?: { params?: { query?: Record<string, string> } }) => {
      const hit = Object.entries(routes).find(([suffix]) => path.endsWith(suffix));
      return hit ? (typeof hit[1] === 'function' ? (hit[1] as Get)(path, init) : hit[1]) : fallback(path, init);
    },
  };
  return new ResourceExplorerProvider(
    { onDidChangeSession: () => ({ dispose() {} }) } as never,
    { getClient: async () => api } as never,
    { canDelete: () => false } as never,
    {} as never,
    {} as never,
  );
}

const pipeline = {
  '/projects/{projectName}': { data: { spec: { deploymentPipelineRef: { name: 'default' } } } },
  '/deploymentpipelines/{deploymentPipelineName}': {
    data: { spec: { promotionPaths: [{ sourceEnvironmentRef: { name: 'development' }, targetEnvironmentRefs: [{ name: 'staging' }] }] } },
  },
};

async function releaseBindings(routes: Record<string, unknown>): Promise<ResourceNodeData[]> {
  const e = explorer({ '/components/{componentName}': { data: { spec: {} } }, ...pipeline, ...routes });
  const base = { namespace: 'default', project: 'shop', component: 'hello' };
  const children = await e.getChildren({ ...base, label: 'hello', type: 'component', contextValue: 'component', childrenMode: 'lazy', lazyChildrenKey: 'component-children' });
  return e.getChildren(children.find((c) => c.lazyChildrenKey === 'release-bindings')!);
}

describe('release lines in the sidebar', () => {
  const bindings = {
    data: {
      items: [
        { metadata: { name: 'hello-development' }, spec: { owner: { componentName: 'hello' }, environment: 'development', releaseName: 'hello-1' } },
        { metadata: { name: 'hello-next-development-1a2b' }, spec: { owner: { componentName: 'hello', releaseLine: 'next' }, environment: 'development', releaseName: 'hello-next-1' } },
      ],
    },
  };

  it('groups bindings by line, each in promotion order, when a component has more than main', async () => {
    const lines = await releaseBindings({ '/releasebindings': bindings, '/releaselines': { data: { items: [{ metadata: { name: 'next' } }] } } });
    expect(lines.map((l) => [l.label, l.description])).toEqual([['main', 'development'], ['next', 'development']]);
    expect(lines[1]).toMatchObject({ type: 'release-line', resourceName: 'hello~next' });
    const next = lines[1].children!;
    expect(next.map((n) => [n.label, n.description])).toEqual([['development', 'hello-next-1'], ['staging', '(not deployed)']]);
    expect(next[0].extra).toMatchObject({ releaseLine: 'next', releaseName: 'hello-next-1', promotionTargets: 'staging' });
    expect(next[1].extra).toMatchObject({ releaseLine: 'next', environment: 'staging' });
    expect(lines[0].children![0].extra?.releaseLine).toBeUndefined();
  });

  it('stays flat without release lines (before 1.4, or main only)', async () => {
    const flat = await releaseBindings({ '/releasebindings': { data: { items: [bindings.data.items[0]] } }, '/releaselines': { error: { status: 404 } } });
    expect(flat.map((n) => n.label)).toEqual(['development', 'staging']);
  });

  it('helpers: main is the line without spec.owner.releaseLine', () => {
    expect(lineOf(bindings.data.items[0])).toBe('main');
    expect(lineOf(bindings.data.items[1])).toBe('next');
    expect(onLine(bindings.data.items[0], undefined)).toBe(true);
    expect(onLine(bindings.data.items[1], 'main')).toBe(false);
    expect(newBindingName('hello', 'staging', 'next')).toBe('hello-next-staging');
    expect(newBindingName('hello', 'staging', 'main')).toBe('hello-staging');
    expect(lineOwner('shop', 'hello', 'main')).toEqual({ projectName: 'shop', componentName: 'hello' });
    expect(lineOwner('shop', 'hello', 'next')).toEqual({ projectName: 'shop', componentName: 'hello', releaseLine: 'next' });
  });
});

describe('endpoints in the sidebar', () => {
  const endpoint = {
    metadata: { name: 'greeter-public' },
    spec: { type: { kind: 'ClusterEndpointType', name: 'public-http' }, visibility: ['external'], backendRefs: [{ name: 'stable', weight: 90 }, { name: 'canary', weight: 10 }] },
  };

  it('lists a project\'s endpoints, and each one\'s environments with their URLs', async () => {
    const e = explorer({
      '/components': { data: { items: [] } },
      '/endpoints': async (_p: string, init?: { params?: { query?: Record<string, string> } }) =>
        ({ data: { items: init?.params?.query?.project === 'shop' ? [endpoint] : [] } }),
      '/endpointreleasebindings': {
        data: { items: [{ metadata: { name: 'greeter-public-dev' }, spec: { environment: 'development', endpointRelease: 'greeter-public-1' },
          status: { urls: { internal: { scheme: 'http', host: 'greeter.svc', port: 8080 }, external: { scheme: 'https', host: 'dev.example.com', port: 443, path: '/greeter' } } } }] },
      },
    });
    const project = await e.getChildren({ namespace: 'default', project: 'shop', label: 'shop', type: 'project', contextValue: 'project', childrenMode: 'lazy', lazyChildrenKey: 'project-children' });
    const category = project.find((c) => c.lazyChildrenKey === 'project-endpoints')!;
    expect(category.label).toBe('Endpoints (1)');
    const [node] = await e.getChildren(category);
    expect(node).toMatchObject({ type: 'endpoint', label: 'greeter-public', description: 'external · stable 90%, canary 10%' });
    const [binding] = await e.getChildren(node);
    expect(binding).toMatchObject({ type: 'endpoint-release-binding', label: 'development', description: 'https://dev.example.com/greeter' });
    expect(binding.extra?.url).toBe('https://dev.example.com/greeter');
  });

  it('formats URLs without default ports and root paths', () => {
    expect(endpointUrl({ internal: { scheme: 'http', host: 'a.svc', port: 8080, path: '/' } })).toBe('http://a.svc:8080');
    expect(endpointUrl({ project: { host: 'p.svc', port: 80 } })).toBe('http://p.svc');
    expect(endpointUrl({})).toBeUndefined();
    expect(endpointSummary({ spec: { visibility: ['project'] } })).toBe('project');
  });
});
