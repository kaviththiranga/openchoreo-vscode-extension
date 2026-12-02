// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { ObserverClient, rfc3339, type Incident, type Resolver } from '../observability/observerClient';
import { formatBytes, formatCpu, formatMs, formatPercent, layoutTopology, lineChart, topologySvg, waterfall } from '../observability/charts';
import { ago, costBody, doraBody, incidentPrompt, metricsBody, page } from '../observability/panels';
import { countActive, IncidentWatch } from '../observability/incidentWatch';
import { channelScope, findTraceIds } from '../observability/traceLinks';
import { compare, health } from '../observability/deployCheck';
import { bindingAt, fieldAt, suggestion } from '../observability/rightSizing';
import { observabilityLenses } from '../editor/resourceCodeLens';
import type { AuthSession } from '../auth/authProvider';

const settings: Record<string, unknown> = {};
vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode')>();
  return {
    ...actual,
    workspace: { getConfiguration: () => ({ get: (k: string, d: unknown) => settings[k] ?? d }) },
    window: { ...actual.window, showWarningMessage: vi.fn(async () => undefined) },
    commands: { executeCommand: vi.fn() },
    CodeActionKind: { QuickFix: 'quickfix' },
  };
});

const pts = (...values: number[]) => values.map((value, i) => ({ timestamp: new Date(Date.UTC(2026, 11, 1, 10, i)).toISOString(), value }));
const session = { controlPlaneUrl: 'http://api.cp', securityEnabled: true } as AuthSession;

describe('observer client', () => {
  afterEach(() => { for (const k of Object.keys(settings)) delete settings[k]; });
  const make = (body: unknown = {}, ok = true, status = 200) => {
    const fetch = vi.fn(async (_url: string, _init: { method: string; headers: Record<string, string>; body?: string }) => ({ ok, status, json: async () => body, text: async () => 'nope' }));
    const resolver: Resolver = { resolveForEnvironment: vi.fn(async () => ({ observerUrl: 'http://obs.env/' })), resolveForPlatform: vi.fn(async () => ({ observerUrl: 'http://obs.platform' })) };
    const client = new ObserverClient({ getSession: () => session, getToken: async () => 'tok' }, fetch, () => resolver);
    return { client, fetch, resolver };
  };

  it('finds the observer for an environment, else the platform one, and caches it', async () => {
    const { client, resolver } = make();
    expect(await client.baseUrl('default', 'dev')).toBe('http://obs.env');
    expect(await client.baseUrl('default')).toBe('http://obs.platform');
    await client.baseUrl('default', 'dev');
    expect(resolver.resolveForEnvironment).toHaveBeenCalledTimes(1);
    settings.observerUrl = 'http://override/';
    expect(await client.baseUrl('x', 'y')).toBe('http://override');
  });

  it('posts scoped queries with the token', async () => {
    const { client, fetch } = make({ incidents: [{ incidentId: 'i1' }] });
    const start = new Date('2026-12-01T10:00:00.123Z');
    const end = new Date('2026-12-01T11:00:00Z');
    expect(await client.incidents({ namespace: 'default', component: 'api', environment: 'dev' }, start, end)).toEqual([{ incidentId: 'i1' }]);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://obs.env/api/v1alpha1/incidents/query');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body!)).toMatchObject({ searchScope: { namespace: 'default', component: 'api', environment: 'dev' }, sortOrder: 'desc', limit: 50 });
    await client.costs({ namespace: 'default', environment: 'dev', project: 'shop' }, start, end);
    expect(fetch.mock.calls[1][0]).toBe('http://obs.env/api/v1alpha1/costs/namespaces/default/environments/dev?project=shop&startTime=2026-12-01T10%3A00%3A00Z&endTime=2026-12-01T11%3A00%3A00Z');
    expect(rfc3339(start)).toBe('2026-12-01T10:00:00Z');
    await client.topology({ namespace: 'default', project: 'shop', environment: 'dev' }, start, end);
    // The server takes one scope object here (the spec's allOf wrapper reads like a list).
    expect(JSON.parse(fetch.mock.calls[2][1].body!).searchScope).toEqual({ namespace: 'default', project: 'shop', environment: 'dev' });
  });

  it('explains failures', async () => {
    await expect(make({}, false, 404).client.traces({ namespace: 'd', environment: 'e' }, new Date(), new Date())).rejects.toThrow(/needs OpenChoreo 1.4/);
    await expect(make({}, false, 403).client.alerts({ namespace: 'd', environment: 'e' }, new Date(), new Date())).rejects.toThrow(/role can't read/);
  });
});

describe('charts', () => {
  it('format values', () => {
    expect(formatCpu(0.125)).toBe('125m');
    expect(formatCpu(2)).toBe('2.00 cores');
    expect(formatCpu(0.0002)).toBe('<1m');
    expect(formatCpu(0)).toBe('0m');
    expect(formatBytes(256 * 1024 * 1024)).toBe('256Mi');
    expect(formatBytes(1536)).toBe('1.5Ki');
    expect(formatPercent(0.0042)).toBe('0.42%');
    expect(formatMs(90_000)).toBe('1.5 min');
  });

  it('draw lines, or say there is no data', () => {
    const svg = lineChart('CPU', [{ label: 'usage', points: pts(0.1, 0.2, 0.15) }], formatCpu);
    expect(svg).toContain('<polyline');
    expect(svg).toContain('usage <b>150m</b>');
    expect(lineChart('X', [{ label: 'a', points: [] }], String)).toContain('No data in this window.');
  });

  it('lay spans out as a waterfall, children under parents', () => {
    const rows = waterfall([
      { spanId: 'b', parentSpanId: 'a', spanName: 'db', startTime: '2026-12-01T10:00:00.050Z', durationNs: 50e6 },
      { spanId: 'a', spanName: 'GET /', startTime: '2026-12-01T10:00:00.000Z', durationNs: 200e6 },
      { spanId: 'c', parentSpanId: 'missing', spanName: 'orphan', startTime: '2026-12-01T10:00:00.100Z', durationNs: 10e6 },
    ]);
    expect(rows.map((r) => [r.span.spanId, r.depth])).toEqual([['a', 0], ['b', 1], ['c', 0]]);
    expect(rows[1].offsetPct).toBeCloseTo(25);
    expect(rows[1].widthPct).toBeCloseTo(25);
  });

  it('place callers left of callees', () => {
    const c = (component: string) => ({ kind: 'component' as const, component, namespace: 'd', project: 'p' });
    const topo = {
      nodes: [{ kind: 'gateway' as const, name: 'gw' }, c('web'), c('api'), { ...c('db'), metrics: { requestCount: 10, unsuccessfulRequestCount: 5 } }],
      edges: [{ id: '1', source: { kind: 'gateway' as const, name: 'gw' }, target: c('web') }, { id: '2', source: c('web'), target: c('api') }, { id: '3', source: c('api'), target: c('db'), metrics: { requestCount: 100 } }],
    };
    const layout = layoutTopology(topo);
    expect([...layout.values()].map((p) => p.column).sort()).toEqual([0, 1, 2, 3]);
    const svg = topologySvg(topo);
    expect(svg).toContain('100 req');
    expect(svg).toContain('node component bad');
    expect(topologySvg({ nodes: [], edges: [] })).toContain('No traffic');
  });
});

describe('panels', () => {
  it('render metrics with the error rate', async () => {
    const observer = {
      metrics: vi.fn(async (_s: unknown, metric: string, _start?: Date, _end?: Date, _step?: string) => (metric === 'resource'
        ? { cpuUsage: pts(0.1, 0.3), memoryUsage: pts(100 * 1024 * 1024) }
        : { requestCount: pts(100, 100), unsuccessfulRequestCount: pts(1, 3) })),
    };
    const html = await metricsBody(observer as never, { namespace: 'd', component: 'api', environment: 'dev' }, { range: '1h' });
    expect(html).toContain('Error rate in this window: <b>2.0%</b>');
    expect(html).toContain('mean CPU 200m');
    expect(observer.metrics.mock.calls[0][4]).toBe('1m');
  });

  it('render DORA cards, cost tables and empty states', async () => {
    const dora = await doraBody({ dora: async () => ({ dataAvailability: { deliveryEvents: true }, summary: { deploymentFrequency: { perDay: 1.5, total: 10, classification: 'High', deltaPct: 20 } }, series: { deploymentFrequency: [{ bucketStart: '2026-11-30T00:00:00Z', count: 2 }] } }) } as never, { namespace: 'd' }, { range: '7d' });
    expect(dora).toContain('1.50/day');
    expect(dora).toContain('+20% vs previous');
    expect(await doraBody({ dora: async () => ({ dataAvailability: { deliveryEvents: false } }) } as never, { namespace: 'd' }, { range: '7d' })).toContain('No delivery events');
    // A real 1.4.0-m.3 answer: nulls for what can't be measured yet.
    const sparse = await doraBody({ dora: async () => ({
      dataAvailability: { collecting: true, deliveryEvents: true },
      summary: {
        changeFailureRate: { classification: 'Elite', deltaPct: null, failed: 0, rate: 0, total: 12 },
        deploymentFrequency: { classification: 'Elite', deltaPct: null, perDay: 1.71, total: 12 },
        leadTime: { classification: 'Unknown', coverage: 0, deltaPct: null, p50Ms: null, p95Ms: null },
        mttr: { classification: 'Unknown', deltaPct: null, meanMs: null, p50Ms: null, recoveries: 0 },
      },
      series: { deploymentFrequency: [{ bucketStart: '2026-11-25T00:00:00Z', count: 0 }], leadTime: [], mttr: [] },
    }) } as never, { namespace: 'd' }, { range: '7d' });
    expect(sparse).toContain('1.71/day');
    expect(sparse).toContain('p95 –');
    expect(sparse).not.toContain('vs previous');
    const profile = (cpuRequest: string, cost: number) => ({ cpuRequest, cpuLimit: '1', memoryRequest: '256Mi', memoryLimit: '512Mi', cpuCost: cost, memoryCost: 0 });
    const cost = await costBody({
      costs: async () => [{ component: 'api', environment: 'dev', project: 'p', namespace: 'd', cpuCost: 7, memoryCost: 0, efficiency: 0.4, startTime: '', endTime: '' }],
      recommendations: async () => [{ component: 'api', environment: 'dev', project: 'p', namespace: 'd', current: profile('500m', 7), recommendation: profile('100m', 2) }],
    } as never, { namespace: 'd' }, ['dev'], { range: '7d' });
    expect(cost).toContain('CPU 500m → <b>100m</b>');
    expect(cost).toContain('saves $5.00');
    expect(cost).toContain('$1.00</td>'); // per day over 7 days
  });

  it('wrap bodies in a page with a strict CSP and a range picker', () => {
    const html = page('Metrics', 'sub', '<p>x</p>', { range: '6h' }, 'n0nce', 'vscode-csp');
    expect(html).toContain("script-src 'nonce-n0nce'");
    expect(html).toContain('<button data-range="6h" class="active">6 hours</button>');
  });

  it('hand incidents to the SRE agent', () => {
    const i: Incident = { incidentId: 'inc-1', status: 'active', description: 'High error rate', triggeredAt: '2026-12-01T10:00:00Z', labels: { componentName: 'api', environmentName: 'prod', namespaceName: 'default' } };
    expect(incidentPrompt(i)).toContain('incident inc-1 (active) in component `api`, environment `prod`, namespace `default`');
    expect(ago('2026-12-01T10:00:00Z', Date.parse('2026-12-01T12:30:00Z'))).toBe('3 h ago');
  });
});

describe('incident watch', () => {
  const inc = (id: string, component: string, status: Incident['status'] = 'active'): Incident => ({ incidentId: id, status, description: `d-${id}`, labels: { componentName: component, projectName: 'shop', namespaceName: 'default' } });

  it('counts active incidents per component', () => {
    expect([...countActive([inc('1', 'api'), inc('2', 'api'), inc('3', 'web', 'resolved')], 'default')]).toEqual([['default/shop/api', 2]]);
  });

  it('badges at once, and tells only about incidents that open later', async () => {
    let list = [inc('1', 'api')];
    const watch = new IncidentWatch({ incidents: async () => list }, () => 'default', () => true);
    const changes = vi.fn();
    watch.onDidChange(changes);
    await watch.poll();
    expect(watch.count('default', 'shop', 'api')).toBe(1);
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    list = [inc('2', 'web'), ...list];
    await watch.poll();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith('Incident in web: d-2', 'Ask the SRE Agent', 'Show Incidents');
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it('stops asking a server without the incidents API', async () => {
    const incidents = vi.fn(async () => { throw new Error('Observer answered 404'); });
    const watch = new IncidentWatch({ incidents }, () => 'default', () => true);
    await watch.poll();
    await watch.poll();
    expect(incidents).toHaveBeenCalledTimes(1);
  });
});

describe('trace links', () => {
  it('find trace ids in log lines', () => {
    const id = '4bf92f3577b34da6a3ce929d0e0e4736';
    const text = `GET /api 200 trace_id=${id}\n{"traceId":"${id.toUpperCase()}"}\ntraceparent: 00-${id}-00f067aa0ba902b7-01\nnothing`;
    expect(findTraceIds(text).map((t) => [t.line, t.traceId, text.split('\n')[t.line].slice(t.start, t.end).toLowerCase()])).toEqual([[0, id, id], [1, id, id], [2, id, id]]);
  });

  it('read the component and environment from the log channel', () => {
    expect(channelScope({ path: 'extension-output-KavithLokuhewage.openchoreo-unofficial-%233-OpenChoreo%20Logs%3A%20api%20(staging)' })).toEqual({ component: 'api', environment: 'staging' });
    expect(channelScope({ path: 'tasks' })).toEqual({});
  });
});

describe('deploy health', () => {
  it('compares errors and latency with before the deploy', () => {
    const before = health({ requestCount: pts(100), unsuccessfulRequestCount: pts(1), latencyP90: pts(0.1) });
    expect(compare(before, health({ requestCount: pts(100), unsuccessfulRequestCount: pts(1), latencyP90: pts(0.11) }))).toEqual({ worse: false, summary: 'errors 1.0% (was 1.0%), p90 110 ms (was 100 ms)' });
    expect(compare(before, health({ requestCount: pts(100), unsuccessfulRequestCount: pts(8), latencyP90: pts(0.1) }))?.worse).toBe(true);
    expect(compare(before, health({ requestCount: pts(100), unsuccessfulRequestCount: pts(1), latencyP90: pts(0.3) }))?.worse).toBe(true);
    expect(compare(before, health({ requestCount: pts(0) }))).toBeUndefined();
  });
});

describe('right-sizing quick fix', () => {
  const text = ['apiVersion: openchoreo.dev/v1alpha1', 'kind: ReleaseBinding', 'metadata:', '  name: api-dev', 'spec:', '  owner:', '    projectName: shop', '    componentName: api', '  environment: dev',
    '  componentTypeEnvironmentConfigs:', '    resources:', '      requests:', '        cpu: 500m', '        memory: "512Mi"', '    replicas: 1', '    cpu: 1'].join('\n');
  const lines = text.split('\n');

  it('finds cpu and memory requests and limits', () => {
    expect(fieldAt(lines, 12)).toEqual({ resource: 'cpu', bound: 'requests', valueStart: 13, valueEnd: 17, value: '500m' });
    expect(fieldAt(lines, 13)).toMatchObject({ resource: 'memory', value: '512Mi', valueStart: 17 });
    expect(fieldAt(lines, 15)).toBeUndefined();
    expect(bindingAt(text, text.indexOf('cpu: 500m'))).toEqual({ namespace: undefined, project: 'shop', component: 'api', environment: 'dev' });
  });

  it('suggests the recommended value with the saving', () => {
    const p = (cpuRequest: string, cpuCost: number) => ({ cpuRequest, cpuLimit: '1', memoryRequest: '256Mi', memoryLimit: '512Mi', cpuCost, memoryCost: 0.1 });
    const rec = { component: 'api', environment: 'dev', project: 'shop', namespace: 'd', current: p('500m', 0.5), recommendation: p('150m', 0.2) };
    expect(suggestion(fieldAt(lines, 12)!, rec)).toEqual({ value: '150m', saving: expect.closeTo(0.3) });
    expect(suggestion({ ...fieldAt(lines, 12)!, value: '150m' }, rec)).toBeUndefined();
  });
});

describe('observability CodeLens', () => {
  it('shows usage and cost per day', () => {
    const target = { label: 'dev', type: 'release-binding' as const, contextValue: 'x', childrenMode: 'none' as const };
    expect(observabilityLenses(target, { cpu: 0.12, memory: 200 * 1024 * 1024 }, 0.42).map((l) => l.title)).toEqual(['$(pulse) CPU 120m · memory 200Mi', '$(credit-card) $0.42/day']);
    expect(observabilityLenses(target, undefined, undefined)).toEqual([]);
  });
});
