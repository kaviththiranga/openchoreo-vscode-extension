// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The OpenChoreo observer's newer APIs (OpenChoreo 1.4): metrics, traces,
 * alerts and incidents, runtime topology, delivery insights (DORA), the audit
 * trail and cost. The published client doesn't type these routes yet, so this
 * calls them directly, with the shapes from openapi/observer-api.yaml.
 */
import { ObservabilityUrlResolver } from '@openchoreo/openchoreo-client-node';
import * as vscode from 'vscode';
import type { OccConfigAuthProvider } from '../auth/authProvider';

export interface Scope {
  namespace: string;
  project?: string;
  component?: string;
  environment?: string;
  releaseLine?: string;
}

export interface Point { timestamp: string; value: number }

export interface ResourceMetrics {
  cpuUsage?: Point[]; cpuRequests?: Point[]; cpuLimits?: Point[];
  memoryUsage?: Point[]; memoryRequests?: Point[]; memoryLimits?: Point[];
  networkReceiveBytes?: Point[]; networkTransmitBytes?: Point[];
}

export interface HttpMetrics {
  requestCount?: Point[]; successfulRequestCount?: Point[]; unsuccessfulRequestCount?: Point[];
  meanLatency?: Point[]; latencyP50?: Point[]; latencyP90?: Point[]; latencyP99?: Point[];
}

export interface TraceInfo {
  traceId: string; traceName?: string; spanCount?: number; rootSpanName?: string;
  startTime?: string; endTime?: string; durationNs?: number; hasErrors?: boolean;
}

export interface SpanInfo {
  spanId: string; spanName?: string; spanKind?: string; startTime?: string; endTime?: string; durationNs?: number;
  parentSpanId?: string; status?: { code?: string; message?: string }; attributes?: Record<string, unknown>;
}

export interface Labels { componentName?: string; environmentName?: string; projectName?: string; namespaceName?: string; releaseLineName?: string }

export interface Incident {
  incidentId: string; alertId?: string; status?: 'active' | 'acknowledged' | 'resolved'; description?: string; notes?: string;
  triggeredAt?: string; acknowledgedAt?: string; resolvedAt?: string; labels?: Labels; incidentTriggerAiRca?: boolean;
}

export interface Alert {
  alertId: string; timestamp?: string; alertValue?: string;
  metadata?: { alertRule?: { name?: string; description?: string; severity?: 'info' | 'warning' | 'critical' }; labels?: Labels };
}

export interface TopologyMetrics { requestCount?: number; unsuccessfulRequestCount?: number; meanLatency?: number; latencyP50?: number; latencyP90?: number; latencyP99?: number }
export interface TopologyNodeRef { kind: 'component' | 'gateway' | 'external'; component?: string; service?: string; name?: string; host?: string; project?: string; namespace?: string }
export interface TopologyNode extends TopologyNodeRef { metrics?: TopologyMetrics }
export interface TopologyEdge { id: string; source: TopologyNodeRef; target: TopologyNodeRef; protocol?: string; metrics?: TopologyMetrics }
export interface Topology { nodes: TopologyNode[]; edges: TopologyEdge[] }

export type DoraClass = 'Elite' | 'High' | 'Medium' | 'Low' | 'Unknown';
export interface Dora {
  dataAvailability?: { collecting?: boolean; deliveryEvents?: boolean };
  summary?: {
    // The observer sends null for what it can't measure yet (no lead times, no previous window).
    deploymentFrequency?: { total?: number; perDay?: number | null; classification?: DoraClass; deltaPct?: number | null };
    leadTime?: { p50Ms?: number | null; p95Ms?: number | null; classification?: DoraClass; deltaPct?: number | null };
    changeFailureRate?: { rate?: number | null; failed?: number; total?: number; classification?: DoraClass; deltaPct?: number | null };
    mttr?: { meanMs?: number | null; p50Ms?: number | null; recoveries?: number; classification?: DoraClass; deltaPct?: number | null };
  };
  series?: { deploymentFrequency?: Array<{ bucketStart: string; count: number }> };
}

export interface AuditRecord {
  event_id: string; event_time: string; action: string; category: string; result: string;
  actor: { type: string; id: string }; surface?: string; source_ip?: string; user_agent?: string;
  http?: { method?: string; path?: string }; resource?: { type?: string; namespace?: string; project?: string; component?: string; name?: string };
}

export interface ComponentCost {
  component: string; environment: string; project: string; namespace: string; cpuCost: number; memoryCost: number; efficiency: number;
  startTime: string; endTime: string;
}

export interface ResourceProfile { cpuRequest: string; cpuLimit: string; memoryRequest: string; memoryLimit: string; cpuCost: number; memoryCost: number }
export interface Recommendation { component: string; environment: string; project: string; namespace: string; current: ResourceProfile; recommendation: ResourceProfile }

const scopeBody = (s: Scope) => ({
  namespace: s.namespace,
  ...(s.project ? { project: s.project } : {}),
  ...(s.component ? { component: s.component } : {}),
  ...(s.environment ? { environment: s.environment } : {}),
  ...(s.releaseLine ? { releaseLine: s.releaseLine } : {}),
});

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export interface Resolver {
  resolveForEnvironment(namespace: string, environment: string, token?: string): Promise<{ observerUrl?: string }>;
  resolveForPlatform(token?: string): Promise<{ observerUrl?: string }>;
}

export class ObserverClient {
  private readonly urls = new Map<string, { at: number; url: string }>();

  constructor(
    private readonly auth: Pick<OccConfigAuthProvider, 'getSession' | 'getToken'>,
    private readonly fetchImpl: Fetch = (url, init) => fetch(url, init) as never,
    private readonly resolverFor: (baseUrl: string) => Resolver = (baseUrl) => new ObservabilityUrlResolver({ baseUrl }),
  ) {}

  private async token(): Promise<string | undefined> {
    const session = this.auth.getSession();
    if (!session) throw new Error('Not connected to OpenChoreo. Run "OpenChoreo: Login" first.');
    return session.securityEnabled ? await this.auth.getToken() : undefined;
  }

  /** The observer for an environment, or the platform's for namespace-wide queries. Cached for five minutes. */
  async baseUrl(namespace: string, environment?: string): Promise<string> {
    const override = vscode.workspace.getConfiguration('openchoreo.mcp').get<string>('observerUrl', '')?.trim();
    if (override) return override.replace(/\/+$/, '');
    const key = `${namespace}/${environment ?? ''}`;
    const hit = this.urls.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.url;
    const session = this.auth.getSession();
    if (!session) throw new Error('Not connected to OpenChoreo. Run "OpenChoreo: Login" first.');
    const token = await this.token();
    const resolver = this.resolverFor(session.controlPlaneUrl);
    let url = environment ? (await resolver.resolveForEnvironment(namespace, environment, token).catch(() => ({ observerUrl: undefined }))).observerUrl : undefined;
    url ??= (await resolver.resolveForPlatform(token).catch(() => ({ observerUrl: undefined }))).observerUrl;
    if (!url) throw new Error(`No observer found${environment ? ` for environment "${environment}"` : ''}. Set openchoreo.mcp.observerUrl if your role can't read observability planes.`);
    url = url.replace(/\/+$/, '');
    this.urls.set(key, { at: Date.now(), url });
    return url;
  }

  async request<T>(method: 'GET' | 'POST', scope: { namespace: string; environment?: string }, path: string, body?: unknown, query?: Record<string, string | undefined>): Promise<T> {
    const base = await this.baseUrl(scope.namespace, scope.environment);
    const token = await this.token();
    const qs = query ? Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`).join('&') : '';
    const res = await this.fetchImpl(`${base}${path}${qs ? `?${qs}` : ''}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const hint = res.status === 404 ? ' (this needs OpenChoreo 1.4 or later)' : res.status === 403 ? " (your role can't read this)" : '';
      throw new Error(`Observer answered ${res.status}${hint}${text ? `: ${text.slice(0, 200)}` : ''}`);
    }
    return (await res.json()) as T;
  }

  metrics(scope: Scope, metric: 'resource', start: Date, end: Date, step?: string): Promise<ResourceMetrics>;
  metrics(scope: Scope, metric: 'http', start: Date, end: Date, step?: string): Promise<HttpMetrics>;
  metrics(scope: Scope, metric: 'resource' | 'http', start: Date, end: Date, step?: string): Promise<ResourceMetrics | HttpMetrics> {
    return this.request('POST', scope, '/api/v1/metrics/query', { metric, startTime: start.toISOString(), endTime: end.toISOString(), ...(step ? { step } : {}), searchScope: scopeBody(scope) });
  }

  /** Runtime log lines, oldest first, optionally filtered by text. */
  async logs(scope: Scope & { environment: string }, start: Date, end: Date, searchPhrase?: string, limit = 500): Promise<{ lines: Array<{ timestamp?: string; log: string }>; total: number }> {
    const r = await this.request<{ logs?: Array<{ timestamp?: string; log?: string; level?: string; metadata?: { podName?: string } }>; total?: number }>('POST', scope, '/api/v1/logs/query', {
      startTime: start.toISOString(), endTime: end.toISOString(), limit, sortOrder: 'asc', searchScope: scopeBody(scope), ...(searchPhrase ? { searchPhrase } : {}),
    });
    const lines = (r.logs ?? []).map((e) => ({ timestamp: e.timestamp, log: `${e.metadata?.podName ? `${e.metadata.podName} ` : ''}${e.level ? `${e.level} ` : ''}${e.log ?? ''}` }));
    return { lines, total: r.total ?? lines.length };
  }

  async traces(scope: Scope, start: Date, end: Date, limit = 50): Promise<TraceInfo[]> {
    const r = await this.request<{ traces?: TraceInfo[] }>('POST', scope, '/api/v1alpha1/traces/query', { startTime: start.toISOString(), endTime: end.toISOString(), limit, sortOrder: 'desc', searchScope: scopeBody(scope) });
    return r.traces ?? [];
  }

  async spans(scope: Scope, traceId: string, start: Date, end: Date): Promise<SpanInfo[]> {
    const r = await this.request<{ spans?: SpanInfo[] }>('POST', scope, `/api/v1alpha1/traces/${encodeURIComponent(traceId)}/spans/query`, { startTime: start.toISOString(), endTime: end.toISOString(), limit: 1000, sortOrder: 'asc', searchScope: scopeBody(scope), includeAttributes: true });
    return r.spans ?? [];
  }

  async incidents(scope: Scope, start: Date, end: Date, limit = 50): Promise<Incident[]> {
    const r = await this.request<{ incidents?: Incident[] }>('POST', scope, '/api/v1alpha1/incidents/query', { startTime: start.toISOString(), endTime: end.toISOString(), limit, sortOrder: 'desc', searchScope: scopeBody(scope) });
    return r.incidents ?? [];
  }

  async alerts(scope: Scope, start: Date, end: Date, limit = 50): Promise<Alert[]> {
    const r = await this.request<{ alerts?: Alert[] }>('POST', scope, '/api/v1alpha1/alerts/query', { startTime: start.toISOString(), endTime: end.toISOString(), limit, sortOrder: 'desc', searchScope: scopeBody(scope) });
    return r.alerts ?? [];
  }

  async topology(scope: Scope, start: Date, end: Date): Promise<Topology> {
    const r = await this.request<Partial<Topology>>('POST', scope, '/api/v1alpha1/metrics/runtime-topology', { searchScope: scopeBody(scope), startTime: start.toISOString(), endTime: end.toISOString(), includeGateways: true, includeExternal: true });
    return { nodes: r.nodes ?? [], edges: r.edges ?? [] };
  }

  dora(scope: Scope, start: Date, end: Date, granularity: 'daily' | 'weekly' | 'monthly' = 'daily'): Promise<Dora> {
    return this.request('POST', scope, '/api/v1alpha1/delivery-insights/dora/query', {
      searchScope: scopeBody(scope), granularity, startTime: start.toISOString(), endTime: end.toISOString(),
      metrics: ['deploymentFrequency', 'leadTime', 'changeFailureRate', 'mttr'],
    });
  }

  async audit(scope: { namespace: string }, filter: { type?: string; name?: string; project?: string; component?: string }, start: Date, end: Date, limit = 50): Promise<AuditRecord[]> {
    const resource: Record<string, string[]> = { namespace: [scope.namespace] };
    for (const [k, v] of Object.entries(filter)) if (v) resource[k] = [v];
    const r = await this.request<{ records?: AuditRecord[] }>('POST', scope, '/api/v1alpha1/audit-logs/query', {
      startTime: start.toISOString(), endTime: end.toISOString(), limit, sortOrder: 'desc', resource, category: ['management'],
    });
    return r.records ?? [];
  }

  async costs(scope: Scope & { environment: string }, start: Date, end: Date): Promise<ComponentCost[]> {
    const r = await this.request<{ items?: ComponentCost[] }>('GET', scope,
      `/api/v1alpha1/costs/namespaces/${encodeURIComponent(scope.namespace)}/environments/${encodeURIComponent(scope.environment)}`, undefined,
      { project: scope.project, component: scope.component, startTime: rfc3339(start), endTime: rfc3339(end) });
    return r.items ?? [];
  }

  async recommendations(scope: Scope & { environment: string }, start: Date, end: Date): Promise<Recommendation[]> {
    const r = await this.request<{ items?: Recommendation[] }>('GET', scope,
      `/api/v1alpha1/costs/namespaces/${encodeURIComponent(scope.namespace)}/environments/${encodeURIComponent(scope.environment)}/recommendations`, undefined,
      { project: scope.project, component: scope.component, startTime: rfc3339(start), endTime: rfc3339(end) });
    return r.items ?? [];
  }
}

/** RFC 3339 with second precision, as the cost API asks. */
export const rfc3339 = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The newest value of a series. */
export const latest = (series: Point[] | undefined): number | undefined => (series?.length ? Number(series[series.length - 1].value) : undefined);

/** The average of a series. */
export const average = (series: Point[] | undefined): number | undefined =>
  series?.length ? series.reduce((sum, p) => sum + Number(p.value), 0) / series.length : undefined;
