// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Observability in the editor, from the OpenChoreo observer (1.4): metrics,
 * traces with a span waterfall, the runtime topology, cost with right-sizing,
 * delivery insights (DORA), incidents with an SRE-agent hand-off, and who
 * changed a resource (audit trail).
 */
import * as crypto from 'crypto';
import * as vscode from 'vscode';
import type { ApiClientManager } from '../api/apiClient';
import { aiFeaturesEnabled, openChat } from '../ai/chatHandoffs';
import type { ResourceNodeData } from '../treeView/types';
import { kindSpecForNode } from '../kinds/registry';
import {
  barChart, esc, formatBytes, formatCpu, formatMoney, formatMs, formatPercent, formatSeconds, lineChart, STYLE, topologySvg, waterfall, waterfallHtml,
} from './charts';
import { average, type HttpMetrics, type Incident, type ObserverClient, type Scope } from './observerClient';

export const RANGES: Record<string, { ms: number; step: string; label: string }> = {
  '15m': { ms: 15 * 60_000, step: '1m', label: '15 min' },
  '1h': { ms: 60 * 60_000, step: '1m', label: '1 hour' },
  '6h': { ms: 6 * 60 * 60_000, step: '5m', label: '6 hours' },
  '24h': { ms: 24 * 60 * 60_000, step: '15m', label: '24 hours' },
  '7d': { ms: 7 * 24 * 60 * 60_000, step: '1h', label: '7 days' },
};

export interface PanelState { range: string }

/** A webview page with a range picker and a refresh button around `body`. */
export function page(title: string, subtitle: string, body: string, state: PanelState, nonce: string, cspSource: string, ranges = true): string {
  const buttons = ranges
    ? Object.entries(RANGES).map(([k, r]) => `<button data-range="${k}" class="${k === state.range ? 'active' : ''}">${r.label}</button>`).join('')
    : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${esc(title)}</title><style nonce="${nonce}">${STYLE}</style></head>
<body><h2>${esc(title)}</h2><p class="sub">${esc(subtitle)}</p>
<div class="toolbar">${buttons}<button data-refresh>Refresh</button></div>
${body}
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-range],[data-refresh],[data-command]');
  if (!t) return;
  if (t.dataset.range) vscode.postMessage({ type: 'range', value: t.dataset.range });
  else if (t.dataset.refresh !== undefined) vscode.postMessage({ type: 'refresh' });
  else vscode.postMessage({ type: 'command', command: t.dataset.command, args: JSON.parse(t.dataset.args || '[]') });
});
</script></body></html>`;
}

const panels = new Map<string, vscode.WebviewPanel>();

/** Show (or reveal) a panel whose body `render` builds for the chosen range; re-renders on range, refresh and every minute while visible. */
export function showPanel(key: string, title: string, subtitle: string, render: (state: PanelState) => Promise<string>, opts: { ranges?: boolean; range?: string; autoRefresh?: boolean } = {}): void {
  const existing = panels.get(key);
  if (existing) {
    existing.reveal();
    return;
  }
  const panel = vscode.window.createWebviewPanel('openchoreo.observability', title, vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
  panels.set(key, panel);
  const state: PanelState = { range: opts.range ?? '1h' };
  const draw = async () => {
    let body: string;
    try {
      body = await render(state);
    } catch (err) {
      body = `<div class="error-box">${esc(err instanceof Error ? err.message : String(err))}</div>`;
    }
    panel.webview.html = page(title, subtitle, body, state, crypto.randomBytes(16).toString('base64'), panel.webview.cspSource, opts.ranges ?? true);
  };
  panel.webview.html = page(title, subtitle, '<div class="note" id="loading">Loading…</div>', state, crypto.randomBytes(16).toString('base64'), panel.webview.cspSource, opts.ranges ?? true);
  void draw();
  const timer = opts.autoRefresh ? setInterval(() => panel.visible && void draw(), 60_000) : undefined;
  panel.webview.onDidReceiveMessage((m: { type: string; value?: string; command?: string; args?: unknown[] }) => {
    if (m.type === 'range' && m.value && RANGES[m.value]) state.range = m.value;
    if (m.type === 'command' && m.command?.startsWith('openchoreo.')) return void vscode.commands.executeCommand(m.command, ...(m.args ?? []));
    void draw();
  });
  panel.onDidDispose(() => {
    panels.delete(key);
    if (timer) clearInterval(timer);
  });
}

const window = (state: PanelState) => {
  const end = new Date();
  return { start: new Date(end.getTime() - RANGES[state.range].ms), end, step: RANGES[state.range].step };
};

/** Metrics charts for a component in an environment. */
export async function metricsBody(observer: ObserverClient, scope: Scope, state: PanelState): Promise<string> {
  const { start, end, step } = window(state);
  const [res, http] = await Promise.all([
    observer.metrics(scope, 'resource', start, end, step),
    observer.metrics(scope, 'http', start, end, step).catch((): HttpMetrics => ({})),
  ]);
  const total = average(http.requestCount);
  const failed = average(http.unsuccessfulRequestCount);
  const errorRate = total ? (failed ?? 0) / total : undefined;
  return `<p class="note">Error rate in this window: <b>${formatPercent(errorRate)}</b> · mean CPU ${formatCpu(average(res.cpuUsage))} · mean memory ${formatBytes(average(res.memoryUsage))}</p><div class="grid">`
    + lineChart('CPU', [{ label: 'usage', points: res.cpuUsage }, { label: 'request', points: res.cpuRequests, dashed: true }, { label: 'limit', points: res.cpuLimits, dashed: true }], formatCpu)
    + lineChart('Memory', [{ label: 'usage', points: res.memoryUsage }, { label: 'request', points: res.memoryRequests, dashed: true }, { label: 'limit', points: res.memoryLimits, dashed: true }], formatBytes)
    + lineChart('Requests', [{ label: 'all', points: http.requestCount }, { label: 'failed', points: http.unsuccessfulRequestCount, color: 'var(--vscode-charts-red)' }], (v) => v.toFixed(v < 10 ? 1 : 0))
    + lineChart('Latency', [{ label: 'p50', points: http.latencyP50 }, { label: 'p90', points: http.latencyP90 }, { label: 'p99', points: http.latencyP99 }], formatSeconds)
    + lineChart('Network', [{ label: 'received', points: res.networkReceiveBytes }, { label: 'sent', points: res.networkTransmitBytes }], formatBytes)
    + '</div>';
}

export async function topologyBody(observer: ObserverClient, scope: Scope, state: PanelState): Promise<string> {
  const { start, end } = window(state);
  return `<div class="topology-wrap">${topologySvg(await observer.topology(scope, start, end))}</div>`;
}

export async function doraBody(observer: ObserverClient, scope: Scope, state: PanelState): Promise<string> {
  const { start, end } = window(state.range === '15m' || state.range === '1h' || state.range === '6h' || state.range === '24h' ? { range: '7d' } : state);
  const d = await observer.dora(scope, start, end, 'daily');
  if (d.dataAvailability && !d.dataAvailability.deliveryEvents) return '<p class="note">No delivery events recorded yet for this scope. DORA needs deployments observed by OpenChoreo.</p>';
  const s = d.summary ?? {};
  const card = (title: string, value: string, c?: { classification?: string; deltaPct?: number | null }, note = '') =>
    `<div class="card"><div class="k">${esc(title)}</div><div class="v">${esc(value)}</div><span class="badge ${esc(c?.classification ?? '')}">${esc(c?.classification ?? 'Unknown')}</span>${typeof c?.deltaPct === 'number' ? ` <span class="k">${c.deltaPct >= 0 ? '+' : ''}${c.deltaPct.toFixed(0)}% vs previous</span>` : ''}${note ? `<div class="k">${esc(note)}</div>` : ''}</div>`;
  return `<div class="cards">`
    + card('Deployment frequency', typeof s.deploymentFrequency?.perDay === 'number' ? `${s.deploymentFrequency.perDay.toFixed(2)}/day` : '–', s.deploymentFrequency, `${s.deploymentFrequency?.total ?? 0} deployments`)
    + card('Lead time for changes', formatMs(s.leadTime?.p50Ms), s.leadTime, `p95 ${formatMs(s.leadTime?.p95Ms)}`)
    + card('Change failure rate', formatPercent(s.changeFailureRate?.rate), s.changeFailureRate, `${s.changeFailureRate?.failed ?? 0} of ${s.changeFailureRate?.total ?? 0}`)
    + card('Time to restore', formatMs(s.mttr?.meanMs), s.mttr, `${s.mttr?.recoveries ?? 0} recoveries`)
    + `</div>${barChart('Deployments per day', (d.series?.deploymentFrequency ?? []).map((b) => ({ label: b.bucketStart.slice(0, 10), value: b.count })))}`
    + (state.range !== '7d' ? '<p class="note">Delivery insights use at least a 7-day window.</p>' : '');
}

export async function costBody(observer: ObserverClient, scope: Scope, environments: string[], state: PanelState): Promise<string> {
  const { start, end } = window(state.range === '15m' || state.range === '1h' ? { range: '24h' } : state);
  const days = (end.getTime() - start.getTime()) / 86_400_000;
  const rows: string[] = [];
  let total = 0;
  for (const environment of environments) {
    const [costs, recs] = await Promise.all([
      observer.costs({ ...scope, environment }, start, end).catch(() => []),
      observer.recommendations({ ...scope, environment }, start, end).catch(() => []),
    ]);
    for (const c of costs) {
      const sum = c.cpuCost + c.memoryCost;
      total += sum;
      const rec = recs.find((r) => r.component === c.component);
      const saving = rec ? (rec.current.cpuCost + rec.current.memoryCost) - (rec.recommendation.cpuCost + rec.recommendation.memoryCost) : 0;
      const advice = rec && saving > 0.001
        ? `CPU ${esc(rec.current.cpuRequest)} → <b>${esc(rec.recommendation.cpuRequest)}</b>, memory ${esc(rec.current.memoryRequest)} → <b>${esc(rec.recommendation.memoryRequest)}</b> (saves ${formatMoney(saving)})`
        : '<span class="k">sized well</span>';
      rows.push(`<tr><td>${esc(c.component)}</td><td>${esc(environment)}</td><td class="num">${formatMoney(c.cpuCost)}</td><td class="num">${formatMoney(c.memoryCost)}</td><td class="num"><b>${formatMoney(sum)}</b></td><td class="num">${formatMoney(sum / Math.max(days, 1 / 24))}</td><td class="num">${formatPercent(c.efficiency > 1 ? c.efficiency / 100 : c.efficiency)}</td><td>${advice}</td></tr>`);
    }
  }
  if (!rows.length) return '<p class="note">No cost data for this scope and window. Cost needs the observability plane\'s FinOps adapter.</p>';
  return `<p class="note">Total for the window: <b>${formatMoney(total)}</b></p><table><thead><tr><th>Component</th><th>Environment</th><th class="num">CPU</th><th class="num">Memory</th><th class="num">Total</th><th class="num">Per day</th><th class="num">Efficiency</th><th>Right-sizing</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

/** The incident as a prompt for the SRE agent. */
export function incidentPrompt(i: Incident): string {
  const where = [i.labels?.componentName && `component \`${i.labels.componentName}\``, i.labels?.environmentName && `environment \`${i.labels.environmentName}\``, i.labels?.projectName && `project \`${i.labels.projectName}\``, i.labels?.namespaceName && `namespace \`${i.labels.namespaceName}\``].filter(Boolean).join(', ');
  return `Investigate OpenChoreo incident ${i.incidentId} (${i.status ?? 'active'}) in ${where}, triggered ${i.triggeredAt ?? 'recently'}: ${i.description ?? 'no description'}. `
    + 'Use the openchoreo-sre and openchoreo-obs tools to find the root cause from logs, metrics and traces around that time, and suggest a fix.';
}

export const ago = (iso: string | undefined, now = Date.now()) => {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const m = Math.round((now - t) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

/** Component, project and environment of a tree node, asking for the environment when it's needed and not known. */
export async function scopeOf(
  node: ResourceNodeData | undefined,
  apiClientManager: ApiClientManager,
  fallbackNamespace: string | undefined,
  needEnvironment: boolean,
): Promise<Scope | undefined> {
  const namespace = node?.namespace ?? fallbackNamespace;
  if (!namespace) return undefined;
  const scope: Scope = { namespace, project: node?.project ?? (node?.type === 'project' ? node.resourceName : undefined), component: node?.component };
  if (node?.type === 'component') scope.component = node.resourceName ?? node.component;
  if (node?.extra?.releaseLine) scope.releaseLine = node.extra.releaseLine;
  scope.environment = node?.extra?.environment;
  if (!needEnvironment || scope.environment) return scope;
  const client = await apiClientManager.getClient();
  let environments: string[] = [];
  if (client && scope.component) {
    const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/releasebindings', { params: { path: { namespaceName: namespace }, query: { component: scope.component } } });
    environments = [...new Set((data?.items ?? []).map((b) => (b as { spec?: { environment?: string } }).spec?.environment).filter((e): e is string => !!e))];
  } else if (client) {
    const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/environments', { params: { path: { namespaceName: namespace } } });
    environments = (data?.items ?? []).map((e) => e.metadata?.name).filter((e): e is string => !!e);
  }
  if (!environments.length) {
    void vscode.window.showInformationMessage(scope.component ? `${scope.component} isn't deployed anywhere yet.` : 'No environments found.');
    return undefined;
  }
  scope.environment = environments.length === 1 ? environments[0] : await vscode.window.showQuickPick(environments, { placeHolder: 'Which environment?' });
  return scope.environment ? scope : undefined;
}

export async function environmentsOf(apiClientManager: ApiClientManager, scope: Scope): Promise<string[]> {
  if (scope.environment) return [scope.environment];
  const client = await apiClientManager.getClient();
  if (!client) return [];
  if (scope.component) {
    const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/releasebindings', { params: { path: { namespaceName: scope.namespace }, query: { component: scope.component } } });
    return [...new Set((data?.items ?? []).map((b) => (b as { spec?: { environment?: string } }).spec?.environment).filter((e): e is string => !!e))];
  }
  const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/environments', { params: { path: { namespaceName: scope.namespace } } });
  return (data?.items ?? []).map((e) => e.metadata?.name).filter((e): e is string => !!e);
}

const describe = (s: Scope) => [s.component ?? s.project ?? s.namespace, s.environment && `in ${s.environment}`].filter(Boolean).join(' ');

export function registerObservabilityPanels(
  context: vscode.ExtensionContext,
  deps: { observer: ObserverClient; apiClientManager: ApiClientManager; resolveNode: (arg: unknown) => ResourceNodeData | undefined; namespace: () => string | undefined },
): void {
  const { observer } = deps;
  const scope = (arg: unknown, needEnv: boolean) => scopeOf(deps.resolveNode(arg), deps.apiClientManager, deps.namespace(), needEnv);
  const register = (id: string, fn: (...args: unknown[]) => Promise<void>) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      try {
        await fn(...args);
      } catch (err) {
        void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
      }
    }));

  register('openchoreo.showMetrics', async (arg) => {
    const s = await scope(arg, true);
    if (!s) return;
    showPanel(`metrics:${JSON.stringify(s)}`, `Metrics: ${describe(s)}`, 'CPU and memory against requests and limits, requests, errors and latency, from the observability plane.',
      (state) => metricsBody(observer, s, state), { autoRefresh: true });
  });

  register('openchoreo.showTopology', async (arg) => {
    const s = await scope(arg, true);
    if (!s) return;
    const projectScope = { namespace: s.namespace, project: s.project, environment: s.environment, releaseLine: s.releaseLine };
    showPanel(`topology:${JSON.stringify(projectScope)}`, `Runtime topology: ${s.project ?? s.namespace} in ${s.environment}`, 'Who calls whom, with request counts, errors and p90 latency, from real traffic.',
      (state) => topologyBody(observer, projectScope, state), { autoRefresh: true });
  });

  register('openchoreo.showDeliveryInsights', async (arg) => {
    const s = await scope(arg, false);
    if (!s) return;
    showPanel(`dora:${JSON.stringify(s)}`, `Delivery insights: ${describe(s)}`, 'The four DORA measures: how often you deploy, how long changes take, how often they fail, and how fast you recover.',
      (state) => doraBody(observer, s, state), { range: '7d' });
  });

  register('openchoreo.showCosts', async (arg) => {
    const s = await scope(arg, false);
    if (!s) return;
    const environments = await environmentsOf(deps.apiClientManager, s);
    showPanel(`cost:${JSON.stringify(s)}`, `Cost: ${describe(s)}`, 'CPU and memory cost per component and environment, with right-sizing from the FinOps adapter.',
      (state) => costBody(observer, s, environments, state), { range: '7d' });
  });

  register('openchoreo.showTraces', async (arg) => {
    const s = await scope(arg, true);
    if (!s) return;
    const end = new Date();
    const start = new Date(end.getTime() - RANGES['1h'].ms);
    const traces = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Reading traces for ${describe(s)}…` }, () => observer.traces(s, start, end, 100));
    if (!traces.length) return void vscode.window.showInformationMessage(`No traces for ${describe(s)} in the last hour.`);
    const picked = await vscode.window.showQuickPick(traces.map((t) => ({
      label: `${t.hasErrors ? '$(error) ' : ''}${t.rootSpanName ?? t.traceName ?? t.traceId}`,
      description: `${formatSeconds((t.durationNs ?? 0) / 1e9)} · ${t.spanCount ?? '?'} spans`,
      detail: `${ago(t.startTime)} · ${t.traceId}`,
      traceId: t.traceId,
    })), { placeHolder: `Traces for ${describe(s)} (last hour)`, matchOnDetail: true });
    if (picked) await vscode.commands.executeCommand('openchoreo.openTrace', { ...s, traceId: picked.traceId });
  });

  register('openchoreo.openTrace', async (arg) => {
    const a = (arg ?? {}) as Scope & { traceId?: string };
    const traceId = a.traceId ?? (await vscode.window.showInputBox({ prompt: 'Trace ID', validateInput: (v) => (/^[0-9a-f]{16,32}$/i.test(v.trim()) ? undefined : 'A hex trace id') }))?.trim();
    if (!traceId) return;
    const s: Scope = { namespace: a.namespace ?? deps.namespace() ?? 'default', project: a.project, component: a.component, environment: a.environment };
    showPanel(`trace:${traceId}`, `Trace ${traceId.slice(0, 12)}…`, `Spans of trace ${traceId}. Hover a span for its attributes.`, async () => {
      const end = new Date();
      const spans = await observer.spans(s, traceId, new Date(end.getTime() - RANGES['7d'].ms), end);
      return waterfallHtml(waterfall(spans));
    }, { ranges: false });
  });

  register('openchoreo.showIncidents', async (arg) => {
    const s = await scope(arg, false);
    if (!s) return;
    const end = new Date();
    const incidents = await observer.incidents(s, new Date(end.getTime() - RANGES['7d'].ms), end, 100);
    if (!incidents.length) return void vscode.window.showInformationMessage(`No incidents for ${describe(s)} in the last 7 days.`);
    const order = { active: 0, acknowledged: 1, resolved: 2 } as const;
    const picked = await vscode.window.showQuickPick(incidents.sort((a, b) => order[a.status ?? 'active'] - order[b.status ?? 'active']).map((i) => ({
      label: `${i.status === 'resolved' ? '$(pass)' : i.status === 'acknowledged' ? '$(eye)' : '$(flame)'} ${i.description ?? i.incidentId}`,
      description: [i.labels?.componentName, i.labels?.environmentName].filter(Boolean).join(' · '),
      detail: `${i.status ?? 'active'} · ${ago(i.triggeredAt)}`,
      incident: i,
    })), { placeHolder: `Incidents for ${describe(s)} (last 7 days)` });
    if (picked) await incidentActions(picked.incident);
  });

  register('openchoreo.incidentActions', async (arg) => incidentActions(arg as Incident));

  register('openchoreo.whoChangedThis', async (arg) => {
    const node = deps.resolveNode(arg) ?? nodeFromEditor();
    if (!node?.resourceName) return void vscode.window.showInformationMessage('Select a resource in the sidebar, or open one from it.');
    const namespace = node.namespace ?? deps.namespace() ?? 'default';
    const kind = kindSpecForNode(node.type)?.kind;
    const end = new Date();
    const records = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Reading the audit trail for ${node.resourceName}…` },
      () => observer.audit({ namespace }, { name: node.resourceName }, new Date(end.getTime() - 30 * 86_400_000), end, 100));
    const mine = records.filter((r) => !kind || !r.resource?.type || r.resource.type.toLowerCase().replace(/s$/, '') === kind.toLowerCase());
    if (!mine.length) return void vscode.window.showInformationMessage(`No recorded changes to ${node.resourceName} in the last 30 days.`);
    const picked = await vscode.window.showQuickPick(mine.map((r) => ({
      label: `${r.result === 'success' ? '$(person)' : '$(warning)'} ${r.actor.id}`,
      description: `${r.action}${r.result === 'success' ? '' : ` (${r.result})`}`,
      detail: `${new Date(r.event_time).toLocaleString()} · ${ago(r.event_time)} · via ${r.surface ?? r.http?.method ?? 'api'}`,
      record: r,
    })), { placeHolder: `Changes to ${kind ?? ''} ${node.resourceName} (last 30 days)`, matchOnDescription: true });
    if (!picked) return;
    const doc = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(picked.record, null, 2) });
    await vscode.window.showTextDocument(doc, { preview: true });
  });

  async function incidentActions(i: Incident): Promise<void> {
    const node: ResourceNodeData = {
      label: i.labels?.componentName ?? i.incidentId, type: 'release-binding', contextValue: 'release-binding',
      namespace: i.labels?.namespaceName, project: i.labels?.projectName, component: i.labels?.componentName,
      childrenMode: 'none', extra: i.labels?.environmentName ? { environment: i.labels.environmentName } : undefined,
    };
    const items = [
      ...(aiFeaturesEnabled() ? [{ label: '$(sparkle) Ask the SRE Agent', run: () => openChat(incidentPrompt(i), { send: false }) }] : []),
      ...(node.component && node.extra?.environment ? [
        { label: '$(output) Follow Logs', run: () => vscode.commands.executeCommand('openchoreo.followRuntimeLogs', node) },
        { label: '$(pulse) Show Metrics', run: () => vscode.commands.executeCommand('openchoreo.showMetrics', node) },
      ] : []),
      { label: '$(json) Show Details', run: async () => vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(i, null, 2) })) },
    ];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: i.description ?? i.incidentId });
    await picked?.run();
  }
}

/** The resource in the active openchoreo:// editor, as a tree node. */
function nodeFromEditor(): ResourceNodeData | undefined {
  const uri = vscode.window.activeTextEditor?.document.uri;
  if (uri?.scheme !== 'openchoreo') return undefined;
  const parts = uri.path.split('/').filter(Boolean);
  const [namespace, type, file] = parts[0] === 'namespaces' ? [parts[1], parts[2], parts[3]] : [undefined, parts[0], parts[1]];
  if (!type || !file) return undefined;
  const name = file.replace(/\.yaml$/, '');
  return { label: name, type: type as ResourceNodeData['type'], contextValue: type, namespace, resourceName: name, childrenMode: 'none' };
}
