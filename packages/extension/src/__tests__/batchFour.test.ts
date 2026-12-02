// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { describeForm, followDeployment, pickBinding, queryLogs } from '../ai/observeTools';
import { driftPrompt, unifiedDiff } from '../gitops/explainDrift';
import { fetchResolvedSchema, needsResolution, pushResourceSchemas } from '../services/languageServerFeed';
import { kindSpec } from '../kinds/registry';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import type { ManagedLanguageClient } from '../services/occLanguageServer';

const binding = (env: string, generation: number, ready: { status: string; reason: string; observedGeneration: number }, line?: string) => ({
  metadata: { name: `api-${env}`, generation },
  spec: { environment: env, releaseName: 'api-2', owner: { componentName: 'api', ...(line ? { releaseLine: line } : {}) } },
  status: { conditions: [{ type: 'Ready', message: `${ready.reason} message`, ...ready }] },
});

describe('follow deployment tool', () => {
  it('picks the binding of the environment and line', () => {
    const items = [binding('dev', 1, { status: 'True', reason: 'Ready', observedGeneration: 1 }), binding('dev', 1, { status: 'True', reason: 'Ready', observedGeneration: 1 }, 'next')];
    expect(pickBinding(items, { component: 'api', environment: 'dev' })).toBe(items[0]);
    expect(pickBinding(items, { component: 'api', environment: 'dev', releaseLine: 'next' })).toBe(items[1]);
  });

  it('waits until ready, or reports why it is stuck', async () => {
    const sequence = [
      [binding('staging', 3, { status: 'True', reason: 'Ready', observedGeneration: 2 })],
      [binding('staging', 3, { status: 'False', reason: 'ResourcesProgressing', observedGeneration: 3 })],
      [binding('staging', 3, { status: 'True', reason: 'Ready', observedGeneration: 3 })],
    ];
    const GET = vi.fn(async () => ({ data: { items: sequence.shift() } }));
    const api = { getClient: async () => ({ GET }) } as unknown as ApiClientManager;
    const sleep = vi.fn(async () => {});
    expect(await followDeployment(api, { namespace: 'd', component: 'api', environment: 'staging' }, () => false, sleep)).toBe('api is ready in staging with release api-2 (ReleaseBinding api-staging).');
    expect(sleep).toHaveBeenCalledTimes(2);
    const stuck = { getClient: async () => ({ GET: async () => ({ data: { items: [binding('dev', 1, { status: 'False', reason: 'RenderingFailed', observedGeneration: 1 })] } }) }) } as unknown as ApiClientManager;
    expect(await followDeployment(stuck, { namespace: 'd', component: 'api', environment: 'dev' }, () => false, sleep)).toMatch(/stuck: RenderingFailed — RenderingFailed message/);
    const none = { getClient: async () => ({ GET: async () => ({ data: { items: [] } }) }) } as unknown as ApiClientManager;
    expect(await followDeployment(none, { namespace: 'd', component: 'api', environment: 'prod' }, () => false, sleep)).toMatch(/isn't deployed there/);
    const slow = { getClient: async () => ({ GET: async () => ({ data: { items: [binding('dev', 2, { status: 'False', reason: 'ConnectionsPending', observedGeneration: 2 })] } }) }) } as unknown as ApiClientManager;
    expect(await followDeployment(slow, { namespace: 'd', component: 'api', environment: 'dev' }, () => true, sleep)).toBe('api is not ready in dev yet (ConnectionsPending — ConnectionsPending message). Check again later.');
  });
});

describe('logs tool', () => {
  it('returns lines with a header, within limits', async () => {
    const logs = vi.fn(async (_scope: unknown, _start: Date, _end: Date, _search?: string, _limit?: number) => ({ lines: [{ timestamp: 't1', log: 'pod-1 INFO started' }], total: 5 }));
    const out = await queryLogs({ logs }, { namespace: 'd', component: 'api', environment: 'dev', minutes: 99999, search: 'started', limit: 5000 });
    expect(out).toBe('1 of 5 log lines for api in dev, last 10080 min, matching "started" (oldest first):\n```\nt1 pod-1 INFO started\n```');
    expect(logs.mock.calls[0][4]).toBe(1000);
    expect(await queryLogs({ logs: async () => ({ lines: [], total: 0 }) }, { namespace: 'd', component: 'api', environment: 'dev' })).toBe('No runtime logs for api in dev, last 30 min.');
  });
});

describe('form preview tool', () => {
  it('describes the portal form of each section', () => {
    const text = describeForm({
      kind: 'ComponentType', metadata: { name: 'service' },
      spec: { parameters: { openAPIV3Schema: { type: 'object', required: ['port'], properties: {
        port: { type: 'integer', minimum: 1, description: 'Container port' },
        imagePullPolicy: { type: 'string', enum: ['Always', 'IfNotPresent'], default: 'IfNotPresent' },
        resources: { type: 'object', properties: { cpu: { type: 'string', default: '100m' } } },
      } } } },
    });
    expect(text).toBe([
      '## ComponentType service: parameters',
      '- **Port** (`port`): integer, required, range 1–… — Container port',
      '- **Image Pull Policy** (`imagePullPolicy`): string, default "IfNotPresent", one of "Always", "IfNotPresent"',
      '- **Resources** (`resources`): object',
      '  - **CPU** (`cpu`): string, default "100m"',
    ].join('\n'));
    expect(describeForm({ kind: 'Component', spec: {} })).toMatch(/no openAPIV3Schema/);
  });
});

describe('explain drift', () => {
  it('makes a unified diff with context', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].join('\n');
    const after = ['a', 'b', 'c', 'd', 'E', 'f', 'g', 'h', 'i', 'j'].join('\n');
    expect(unifiedDiff(before, after, ['repo', 'cluster'], 1)).toBe(['--- repo', '+++ cluster', '@@', ' d', '-e', '+E', ' f', '@@', ' i', '+j'].join('\n'));
    expect(unifiedDiff('x\n', 'x', ['a', 'b'])).toBe('');
  });

  it('asks chat the right question', () => {
    expect(driftPrompt({ kind: 'Component', name: 'api', file: 'c.yaml', diff: '-a\n+b', owner: 'Argo CD (shop)' })).toContain('It is managed by Argo CD (shop).');
    expect(driftPrompt({ kind: 'Component', name: 'api', file: 'c.yaml', diff: '', missing: true })).toContain('but it is not on the cluster. No GitOps tool marks it as managed.');
  });
});

describe('server-resolved schemas', () => {
  it('are used for types whose schema has references', async () => {
    expect(needsResolution({ type: 'object', properties: { r: { $ref: '#/$defs/R' } } })).toBe(true);
    expect(needsResolution({ type: 'object', properties: { a: { type: 'string' } } })).toBe(false);
    const resolved = { type: 'object', properties: { r: { type: 'object', properties: { cpu: { type: 'string' } } } } };
    const GET = vi.fn(async (path: string, opts: { params: { path: Record<string, string> } }) => {
      if (path.endsWith('/componenttypes')) return { data: { items: [
        { metadata: { name: 'with-refs' }, spec: { parameters: { openAPIV3Schema: { type: 'object', $defs: { R: { type: 'object' } }, properties: { r: { $ref: '#/$defs/R' } } } } } },
        { metadata: { name: 'plain' }, spec: { parameters: { openAPIV3Schema: { type: 'object', properties: { a: { type: 'string' } } } } } },
      ] } };
      if (path.endsWith('/componenttypes/{ctName}/schema')) return opts.params.path.ctName === 'with-refs' ? { data: resolved } : { error: 'no' };
      return { data: { items: [] } };
    });
    const manager = { getClient: async () => ({ GET }) } as unknown as ApiClientManager;
    const auth = { getContextInfo: () => ({ namespace: 'default' }) } as OccConfigAuthProvider;
    const sendNotification = vi.fn(async () => {});
    await pushResourceSchemas({ isRunning: () => true, sendNotification } as unknown as ManagedLanguageClient, manager, auth);
    const sent = sendNotification.mock.calls[0] as unknown as [string, Record<string, Record<string, { parameters: unknown }>>];
    expect(sent[1].ComponentType['with-refs'].parameters).toEqual(resolved);
    expect(sent[1].ComponentType.plain.parameters).toEqual({ type: 'object', properties: { a: { type: 'string' } } });
    expect(GET.mock.calls.filter(([p]) => String(p).endsWith('/schema')).map(([, o]) => (o as { params: { path: Record<string, string> } }).params.path.ctName)).toEqual(['with-refs']);
    expect(await fetchResolvedSchema({ GET: async () => ({ data: 'x' }) } as never, kindSpec('ComponentType')!, 'default', 'x')).toBeUndefined();
  });
});
