// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { ArgoCdClient, appSummary, findManaging, parseApplications, stateIcon } from '../gitops/argoStatus';
import { GitOpsSyncView } from '../gitops/syncView';
import type { GitOpsRepoIndex, RepoEntry } from '../gitops/repoIndex';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';

const settings: Record<string, unknown> = {};
vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode')>();
  class TreeItem { description?: string; tooltip?: string; iconPath?: unknown; contextValue?: string; command?: unknown; constructor(readonly label: string, readonly collapsibleState = 0) {} }
  return {
    ...actual,
    TreeItem,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: class { constructor(readonly id: string, readonly color?: unknown) {} },
    ThemeColor: class { constructor(readonly id: string) {} },
    Range: class { constructor(...args: number[]) { void args; } },
    window: { ...actual.window, createTreeView: () => ({ visible: false, onDidChangeVisibility: () => ({ dispose() {} }), dispose() {} }) },
    workspace: {
      getConfiguration: () => ({ get: (key: string, fallback: unknown) => settings[key] ?? fallback }),
      onDidSaveTextDocument: () => ({ dispose() {} }),
      asRelativePath: (uri: { path: string }) => uri.path.slice(1),
    },
  };
});

const app = (name: string, extra: Record<string, unknown> = {}) => ({
  metadata: { name, namespace: 'argocd' },
  spec: { project: 'team', source: { repoURL: 'https://github.com/acme/gitops.git', path: 'namespaces/acme', targetRevision: 'main' } },
  status: {
    sync: { status: 'Synced', revision: 'abcdef1234' },
    health: { status: 'Healthy' },
    resources: [
      { group: 'openchoreo.dev', kind: 'Component', name: 'cart', namespace: 'acme', status: 'Synced' },
      { group: 'openchoreo.dev', kind: 'ReleaseBinding', name: 'cart-dev', namespace: 'acme', status: 'OutOfSync', health: { status: 'Progressing' } },
      { group: 'apps', kind: 'Deployment', name: 'other', namespace: 'acme', status: 'Synced' },
    ],
    ...extra,
  },
});

describe('Argo CD Applications', () => {
  it('keep sync, health, source and the OpenChoreo resources they manage', () => {
    const [a] = parseApplications({ items: [app('acme')] });
    expect(a).toMatchObject({ name: 'acme', namespace: 'argocd', project: 'team', sync: 'Synced', health: 'Healthy', revision: 'abcdef1234', path: 'namespaces/acme' });
    expect(a.resources.map((r) => `${r.kind}/${r.name}`)).toEqual(['Component/cart', 'ReleaseBinding/cart-dev']);
    expect(appSummary(a)).toBe('Synced · Healthy · abcdef1');
  });

  it('report a failed sync only when it was for the revision Argo CD has now', () => {
    const op = (revision: string) => ({ operationState: { phase: 'Failed', message: 'not permitted', operation: { sync: { revision } } } });
    expect(parseApplications({ items: [app('a', op('abcdef1234'))] })[0].failedSync).toEqual({ phase: 'Failed', message: 'not permitted', finishedAt: undefined });
    expect(parseApplications({ items: [app('a', op('old'))] })[0].failedSync).toBeUndefined();
  });

  it('find the Application managing a resource', () => {
    const apps = parseApplications({ items: [app('acme')] });
    expect(findManaging(apps, 'ReleaseBinding', 'cart-dev', 'acme')?.resource.status).toBe('OutOfSync');
    expect(findManaging(apps, 'ReleaseBinding', 'cart-dev', 'other')).toBeUndefined();
    expect(findManaging(apps, 'Deployment', 'other')).toBeUndefined();
  });

  it('pick an icon by state', () => {
    expect(stateIcon('Synced', 'Healthy')[0]).toBe('pass');
    expect(stateIcon('OutOfSync', 'Healthy')[0]).toBe('sync');
    expect(stateIcon('Synced', 'Degraded')[0]).toBe('error');
    expect(stateIcon('Synced', 'Healthy', true)[0]).toBe('error');
    expect(stateIcon('Synced', 'Progressing')[0]).toBe('loading~spin');
  });
});

describe('ArgoCdClient', () => {
  const secrets = (token?: string) => ({ get: vi.fn(async () => token), store: vi.fn(), delete: vi.fn() }) as unknown as vscode.SecretStorage;
  afterEach(() => {
    for (const k of Object.keys(settings)) delete settings[k];
    vi.unstubAllGlobals();
  });

  it('reads Applications with kubectl when no server is set, and syncs by asking for an operation', async () => {
    settings.kubeContext = 'k3d-openchoreo';
    const run = vi.fn(async (_cmd: string, _args: string[]) => JSON.stringify({ items: [app('acme')] }));
    const client = new ArgoCdClient(secrets(), run);
    expect((await client.list())[0].name).toBe('acme');
    expect(run).toHaveBeenCalledWith('kubectl', ['--context', 'k3d-openchoreo', 'get', 'applications.argoproj.io', '--all-namespaces', '-o', 'json']);
    await client.sync((await client.list())[0]);
    const args = run.mock.calls.at(-1)![1] as string[];
    expect(args.slice(2, 6)).toEqual(['-n', 'argocd', 'patch', 'applications.argoproj.io']);
    expect(JSON.parse(args.at(-1)!).operation.sync).toEqual({});
    expect(client.webUrl((await client.list())[0])).toBeUndefined();
  });

  it('uses the Argo CD API with the saved token when a server is set', async () => {
    settings.server = 'https://argocd.example.com/';
    const fetch = vi.fn(async (_url: string, _init?: unknown) => ({ ok: true, json: async () => ({ items: [app('acme')] }) }));
    vi.stubGlobal('fetch', fetch);
    const client = new ArgoCdClient(secrets('t0k'), vi.fn());
    const [a] = await client.list();
    expect(fetch).toHaveBeenCalledWith('https://argocd.example.com/api/v1/applications', expect.objectContaining({ method: 'GET', headers: { Authorization: 'Bearer t0k' } }));
    await client.sync(a);
    expect(fetch.mock.calls.at(-1)![0]).toBe('https://argocd.example.com/api/v1/applications/acme/sync?appNamespace=argocd');
    expect(client.webUrl(a)).toBe('https://argocd.example.com/applications/argocd/acme');
  });

  it('says how to fix a rejected token', async () => {
    settings.server = 'https://argocd.example.com';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, text: async () => 'unauthorized' })));
    await expect(new ArgoCdClient(secrets(), vi.fn()).list()).rejects.toThrow(/Set Argo CD Token/);
  });
});

describe('GitOps view with Argo CD', () => {
  const entry = { kind: 'ReleaseBinding', name: 'cart-dev', namespace: 'acme', uri: { path: '/repo/cart-dev.yaml', toString: () => 'file:///repo/cart-dev.yaml' }, docIndex: 0, line: 0 } as unknown as RepoEntry;
  const view = (list: () => Promise<unknown>) => {
    const repoIndex = { onDidChange: () => ({ dispose() {} }), entries: () => [entry], rebuild: async () => {} } as unknown as GitOpsRepoIndex;
    const auth = { onDidChangeSession: () => ({ dispose() {} }), getSession: () => undefined, getContextInfo: () => ({ namespace: 'acme' }) } as unknown as OccConfigAuthProvider;
    const argo = { enabled: () => true, list, server: undefined, webUrl: () => undefined } as unknown as ArgoCdClient;
    return new GitOpsSyncView(repoIndex, {} as ApiClientManager, auth, argo);
  };

  it('lists Applications that deploy OpenChoreo resources, with their resources', async () => {
    const v = view(async () => parseApplications({ items: [app('acme'), { metadata: { name: 'unrelated' }, status: {} }] }));
    await v.loadArgo();
    const root = v.getChildren();
    expect(root.map((n) => n.kind)).toContain('argoRoot');
    const argoRoot = root.find((n) => n.kind === 'argoRoot')!;
    expect(v.getTreeItem(argoRoot).description).toBe('1 synced');
    const [acme] = v.getChildren(argoRoot);
    expect(v.getTreeItem(acme)).toMatchObject({ label: 'acme', description: 'Synced · Healthy · abcdef1', contextValue: 'argocdApp' });
    const resources = v.getChildren(acme).map((n) => v.getTreeItem(n));
    expect(resources.map((r) => [r.label, r.description])).toEqual([['Component cart', 'Synced'], ['ReleaseBinding cart-dev', 'OutOfSync · Progressing']]);
    expect(v.argoAppOf(acme)?.name).toBe('acme');
  });

  it('notes on a repository entry how Argo CD sees it', async () => {
    const v = view(async () => parseApplications({ items: [app('acme')] }));
    await v.loadArgo();
    const ns = v.getChildren().find((n) => n.kind === 'namespace')!;
    const [group] = v.getChildren(ns);
    const item = v.getTreeItem(v.getChildren(group)[0]);
    expect(item.description).toBe('repo/cart-dev.yaml · Argo CD: OutOfSync');
    expect(item.tooltip).toContain('Argo CD Application acme: OutOfSync, Progressing');
  });

  it('stays out of the way without Argo CD on the cluster', async () => {
    const v = view(async () => { throw new Error('the server doesn\'t have a resource type "applications"'); });
    await v.loadArgo();
    expect(v.getChildren().map((n) => n.kind)).not.toContain('argoRoot');
  });
});
