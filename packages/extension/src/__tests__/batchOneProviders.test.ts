// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { decorationFor, DriftDecorations } from '../gitops/driftDecorations';
import { container, fuzzyMatch, OpenChoreoWorkspaceSymbols, symbolKind } from '../search/workspaceSymbols';
import { OpenChoreoAuthenticationProvider, sessionFor } from '../auth/vscodeAuthProvider';
import type { ApiClientManager } from '../api/apiClient';
import type { AuthSession, OccConfigAuthProvider } from '../auth/authProvider';
import type { GitOpsRepoIndex } from '../gitops/repoIndex';

vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode')>();
  return {
    ...actual,
    ThemeColor: class { constructor(readonly id: string) {} },
    SymbolKind: { Module: 1, Class: 4, Interface: 10, Function: 11, Event: 23, Package: 3, Object: 18 },
    SymbolInformation: class { constructor(readonly name: string, readonly kind: number, readonly containerName: string, readonly location: { uri: { toString(): string } }) {} },
    Location: class { constructor(readonly uri: unknown, readonly range: unknown) {} },
    Position: class { constructor(readonly line: number, readonly character: number) {} },
    workspace: { getConfiguration: () => ({ get: (_k: string, d: unknown) => d }) },
    commands: { executeCommand: vi.fn() },
  };
});

describe('Explorer drift badges', () => {
  it('mark differing, missing and Argo CD out-of-sync files', () => {
    expect(decorationFor({ state: 'differs' })).toMatchObject({ badge: '≠', tooltip: 'Differs from the cluster.' });
    expect(decorationFor({ state: 'missing', argo: 'OutOfSync' })).toMatchObject({ badge: '+', tooltip: 'Not on the cluster yet. Argo CD: OutOfSync.' });
    expect(decorationFor({ state: 'synced', argo: 'OutOfSync' })).toMatchObject({ badge: 'A' });
    expect(decorationFor({ state: 'synced' })).toBeUndefined();
    expect(decorationFor(undefined)).toBeUndefined();
  });

  it('refresh files that changed state, including those that lost a badge', () => {
    const emitter = new vscode.EventEmitter<undefined>();
    let files = [{ toString: () => 'file:///a.yaml' }, { toString: () => 'file:///b.yaml' }] as vscode.Uri[];
    const view = { fileState: vi.fn((u: vscode.Uri) => (u.toString().endsWith('a.yaml') ? { state: 'differs' as const } : undefined)), files: () => files, onDidChangeTreeData: emitter.event };
    const drift = new DriftDecorations(view);
    const fired: string[][] = [];
    drift.onDidChangeFileDecorations((uris) => fired.push(uris.map(String)));
    emitter.fire(undefined);
    files = [files[0]];
    emitter.fire(undefined);
    expect(fired[1]).toEqual(['file:///a.yaml', 'file:///b.yaml', 'file:///a.yaml']);
    expect(drift.provideFileDecoration(files[0])?.badge).toBe('≠');
  });
});

describe('Ctrl+T search', () => {
  it('matches like VS Code, and names kinds and owners', () => {
    expect(fuzzyMatch('apisvc', 'api-service')).toBe(true);
    expect(fuzzyMatch('svcapi', 'api-service')).toBe(false);
    expect(symbolKind('ClusterComponentType')).toBe(10);
    expect(symbolKind('ReleaseBinding')).toBe(23);
    expect(container({ kind: 'ReleaseBinding', name: 'api-dev', namespace: 'default', project: 'shop', component: 'api' }, 'cluster')).toBe('ReleaseBinding · default · shop/api');
    expect(container({ kind: 'Project', name: 'shop', namespace: 'default' }, 'repository')).toBe('Project · default · repository');
  });

  it('lists the cluster once a minute, plus repository files, leaving out history and kinds the role cannot list', async () => {
    const GET = vi.fn(async (path: string) => {
      if (path.endsWith('/components')) return { data: { items: [{ metadata: { name: 'api' }, spec: { owner: { projectName: 'shop' } } }] } };
      if (path.endsWith('/environments')) return { data: { items: [{ metadata: { name: 'development' } }] } };
      if (path.endsWith('/traits')) throw new Error('Forbidden');
      return { data: { items: [] } };
    });
    const manager = { getClient: async () => ({ GET }) } as unknown as ApiClientManager;
    const auth = { onDidChangeSession: () => ({ dispose() {} }), getContextInfo: () => ({ namespace: 'default' }), getSession: () => ({ controlPlaneUrl: 'http://cp' }) } as unknown as OccConfigAuthProvider;
    const repo = { entries: () => [{ kind: 'Component', name: 'api-repo', namespace: 'default', uri: { toString: () => 'file:///r.yaml' }, line: 3, docIndex: 0 }] } as unknown as GitOpsRepoIndex;
    const search = new OpenChoreoWorkspaceSymbols(manager, auth, repo);
    const token = { isCancellationRequested: false } as vscode.CancellationToken;
    const found = await search.provideWorkspaceSymbols('api', token);
    expect(found.map((s) => [s.name, s.containerName])).toEqual([
      ['api-repo', 'Component · default · repository'],
      ['api', 'Component · default · shop'],
    ]);
    expect(GET.mock.calls.some(([p]) => String(p).endsWith('/workflowruns'))).toBe(false);
    const calls = GET.mock.calls.length;
    await search.provideWorkspaceSymbols('dev', token);
    expect(GET.mock.calls.length).toBe(calls);
  });
});

describe('OpenChoreo account', () => {
  const session = (context: string) => ({ controlPlaneUrl: 'https://api.acme.dev', context: { name: context }, securityEnabled: true, token: 't' }) as unknown as AuthSession;

  it('shows the person from the token, else the occ context', () => {
    expect(sessionFor(session('vps'), { displayName: 'Ada', subject: 'u-1' }, 'tok')).toEqual({
      id: 'vps@api.acme.dev', accessToken: 'tok', account: { id: 'u-1', label: 'Ada (api.acme.dev)' }, scopes: [],
    });
    expect(sessionFor(session('vps'), undefined, '').account.label).toBe('vps (api.acme.dev)');
  });

  it('tells VS Code about sign in, sign out and account changes', async () => {
    const changed = new vscode.EventEmitter<void>();
    let current: AuthSession | undefined;
    const auth = { onDidChangeSession: changed.event, getSession: () => current, getToken: async () => 'tok', getUserIdentity: () => undefined } as unknown as OccConfigAuthProvider;
    const provider = new OpenChoreoAuthenticationProvider(auth);
    const events: string[] = [];
    provider.onDidChangeSessions((e) => events.push(`+${e.added?.length ?? 0} -${e.removed?.length ?? 0} ~${e.changed?.length ?? 0}`));
    await new Promise((r) => setTimeout(r, 0));
    current = session('vps');
    changed.fire();
    await new Promise((r) => setTimeout(r, 0));
    current = session('laptop');
    changed.fire();
    await new Promise((r) => setTimeout(r, 0));
    current = undefined;
    changed.fire();
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual(['+1 -0 ~0', '+1 -1 ~0', '+0 -1 ~0']);
    expect(await provider.getSessions()).toEqual([]);
  });
});
