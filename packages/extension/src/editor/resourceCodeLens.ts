// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * CodeLens above OpenChoreo resources in YAML: where a Component is deployed
 * and its latest build, a ReleaseBinding's state, an Endpoint's URLs, and a
 * link to the resource in the portal. Data comes from the connected control
 * plane and is cached briefly.
 */
import * as vscode from 'vscode';
import { formatBytes, formatCpu, formatMoney } from '../observability/charts';
import { average, type ObserverClient } from '../observability/observerClient';
import { parseAllDocuments } from 'yaml';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import { workflowRunPhase } from '../treeView/runPhase';
import { FS_SCHEME } from '../filesystem/fileSystemProvider';
import { endpointUrl } from '../treeView/resourceExplorer';
import type { ResourceNodeData } from '../treeView/types';

type Client = NonNullable<Awaited<ReturnType<ApiClientManager['getClient']>>>;
type Item = { metadata?: { name?: string; creationTimestamp?: string }; spec?: Record<string, unknown>; status?: Record<string, unknown> };

/** A resource declared in the file: where its document starts, and what it is. */
export interface DeclaredResource {
  line: number;
  kind: string;
  name: string;
  namespace?: string;
  project?: string;
  component?: string;
}

/** The OpenChoreo resources in YAML text, one per document. */
export function declaredResources(text: string): DeclaredResource[] {
  const out: DeclaredResource[] = [];
  let docs: ReturnType<typeof parseAllDocuments>;
  try { docs = parseAllDocuments(text); } catch { return out; }
  for (const doc of Array.isArray(docs) ? docs : []) {
    const js = doc.toJS() as { apiVersion?: unknown; kind?: unknown; metadata?: { name?: unknown; namespace?: unknown }; spec?: { owner?: Record<string, unknown> } } | null;
    if (js?.apiVersion !== 'openchoreo.dev/v1alpha1' || typeof js.kind !== 'string' || typeof js.metadata?.name !== 'string') continue;
    const start = doc.contents?.range?.[0] ?? 0;
    const owner = js.spec?.owner ?? {};
    out.push({
      line: text.slice(0, start).split('\n').length - 1,
      kind: js.kind,
      name: js.metadata.name,
      namespace: typeof js.metadata.namespace === 'string' ? js.metadata.namespace : undefined,
      project: typeof owner.projectName === 'string' ? owner.projectName : undefined,
      component: typeof owner.componentName === 'string' ? owner.componentName : undefined,
    });
  }
  return out;
}

export interface Lens { title: string; tooltip?: string; command: string; arguments?: unknown[] }

const ready = (item: Item) => {
  const conditions = (item.status?.conditions ?? []) as Array<{ type?: string; status?: string; reason?: string; message?: string }>;
  const c = conditions.find((x) => x.type === 'Ready');
  return { ok: c?.status === 'True', known: !!c, reason: c?.reason, message: c?.message };
};

const ago = (time: string | undefined, now: number) => {
  const ms = now - Date.parse(time ?? '');
  if (!Number.isFinite(ms)) return '';
  const m = Math.round(ms / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

/** A node the sidebar commands accept. */
const node = (data: Partial<ResourceNodeData> & Pick<ResourceNodeData, 'type' | 'label'>): ResourceNodeData =>
  ({ contextValue: data.type, childrenMode: 'none', ...data });

/** The lenses of a Component: its environments, latest build, portal link. */
export function componentLenses(r: DeclaredResource, namespace: string, bindings: Item[], runs: Item[], portal: string | undefined, now = Date.now()): Lens[] {
  const lenses: Lens[] = [];
  const own = bindings.filter((b) => (b.spec?.owner as { componentName?: string } | undefined)?.componentName === r.name);
  if (own.length) {
    const envs = own.map((b) => {
      const line = (b.spec?.owner as { releaseLine?: string } | undefined)?.releaseLine;
      const state = ready(b);
      return `${b.spec?.environment}${line ? ` (${line})` : ''} ${state.ok ? '✓' : state.known ? '✗' : '…'}`;
    });
    lenses.push({
      title: `$(server-environment) ${envs.join('  ')}`,
      tooltip: own.map((b) => `${b.spec?.environment}: ${b.spec?.releaseName ?? 'no release'}${ready(b).message ? ` — ${ready(b).message}` : ''}`).join('\n'),
      command: 'openchoreo.openBindingFromLens',
      arguments: [own.map((b) => node({
        type: 'release-binding', label: String(b.spec?.environment ?? b.metadata?.name), description: b.spec?.releaseName as string | undefined,
        namespace, project: r.project, component: r.name, resourceName: b.metadata?.name,
        extra: { environment: String(b.spec?.environment ?? '') },
      }))],
    });
  } else {
    lenses.push({ title: '$(server-environment) Not deployed', command: '' });
  }
  const latest = [...runs].sort((a, b) => Date.parse(b.metadata?.creationTimestamp ?? '') - Date.parse(a.metadata?.creationTimestamp ?? ''))[0];
  if (latest?.metadata?.name) {
    const phase = workflowRunPhase(latest.status as Parameters<typeof workflowRunPhase>[0]) ?? 'Pending';
    const icon = phase === 'Succeeded' ? '$(pass)' : phase === 'Failed' || phase === 'Error' ? '$(error)' : '$(sync)';
    lenses.push({
      title: `${icon} Build ${phase.toLowerCase()} ${ago(latest.metadata.creationTimestamp, now)}`.trim(),
      tooltip: `${latest.metadata.name}: view its logs`,
      command: 'openchoreo.viewWorkflowRunLogs',
      arguments: [node({ type: 'workflow-run', label: latest.metadata.name, namespace, project: r.project, component: r.name, resourceName: latest.metadata.name })],
    });
  }
  if (portal) lenses.push(portalLens(portal, namespace, 'component', r.name));
  return lenses;
}

/** The lenses of a ReleaseBinding: whether it is ready, and its logs. */
export function bindingLenses(r: DeclaredResource, namespace: string, live: Item | undefined): Lens[] {
  if (!live) return [{ title: '$(circle-outline) Not on the cluster yet', command: '' }];
  const state = ready(live);
  const environment = live.spec?.environment as string | undefined;
  const target = node({ type: 'release-binding', label: environment ?? r.name, namespace, project: r.project, component: r.component, resourceName: r.name, extra: environment ? { environment } : undefined });
  return [
    {
      title: state.ok ? `$(pass) Ready in ${environment}` : state.known ? `$(error) Not ready: ${state.reason ?? 'unknown'}` : '$(sync) Waiting for status',
      tooltip: state.message ? `${state.message}\nOpen the live binding` : 'Open the live binding',
      command: 'openchoreo.openResource',
      arguments: [target],
    },
    { title: '$(output) Logs', command: 'openchoreo.viewRuntimeLogs', arguments: [target] },
  ];
}

/** Live usage and cost of a binding's component (OpenChoreo 1.4 observer). */
export function observabilityLenses(target: ResourceNodeData, usage: { cpu?: number; memory?: number } | undefined, costPerDay: number | undefined): Lens[] {
  const out: Lens[] = [];
  if (usage && (usage.cpu !== undefined || usage.memory !== undefined)) {
    out.push({ title: `$(pulse) CPU ${formatCpu(usage.cpu)} · memory ${formatBytes(usage.memory)}`, tooltip: 'Average over the last 15 minutes. Show metrics', command: 'openchoreo.showMetrics', arguments: [target] });
  }
  if (costPerDay !== undefined) out.push({ title: `$(credit-card) ${formatMoney(costPerDay)}/day`, tooltip: 'CPU and memory cost over the last 24 hours. Show cost and right-sizing', command: 'openchoreo.showCosts', arguments: [target] });
  return out;
}

/** The lenses of an Endpoint (OpenChoreo 1.4): its URL in each environment. */
export function endpointLenses(bindings: Item[]): Lens[] {
  return bindings.flatMap((b) => {
    const url = endpointUrl((b.status as { urls?: Parameters<typeof endpointUrl>[0] } | undefined)?.urls);
    return url ? [{ title: `$(globe) ${b.spec?.environment}: ${url}`, tooltip: `Open ${url}`, command: 'vscode.open', arguments: [vscode.Uri.parse(url)] }] : [];
  });
}

function portalLens(portal: string, namespace: string, kind: string, name: string): Lens {
  const url = `${portal.replace(/\/$/, '')}/catalog/${namespace}/${kind}/${name}`;
  return { title: '$(link-external) Open in Portal', tooltip: url, command: 'vscode.open', arguments: [vscode.Uri.parse(url)] };
}

/** The portal's URL: the setting, else the control plane's with its `api.` prefix dropped (the default install). */
export function portalUrl(setting: string | undefined, controlPlaneUrl: string | undefined): string | undefined {
  if (setting) return setting;
  if (!controlPlaneUrl) return undefined;
  try {
    const url = new URL(controlPlaneUrl);
    if (!url.hostname.startsWith('api.')) return undefined;
    url.hostname = url.hostname.slice('api.'.length);
    return url.origin;
  } catch {
    return undefined;
  }
}

export class ResourceCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;
  private cache = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(
    private readonly authProvider: OccConfigAuthProvider,
    private readonly apiClientManager: ApiClientManager,
    private readonly observer?: Pick<ObserverClient, 'metrics' | 'costs'>,
  ) {}

  /** Drop cached data and ask the editor for new lenses (after a refresh or a deploy). */
  refresh(): void {
    this.cache.clear();
    this.changed.fire();
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (!vscode.workspace.getConfiguration('openchoreo').get<boolean>('codeLens', true)) return [];
    const session = this.authProvider.getSession();
    if (!session) return [];
    const resources = declaredResources(document.getText()).filter((r) => ['Component', 'ReleaseBinding', 'Endpoint'].includes(r.kind));
    if (!resources.length) return [];
    const client = await this.apiClientManager.getClient();
    if (!client) return [];
    const portal = portalUrl(vscode.workspace.getConfiguration('openchoreo').get<string>('portalUrl') || undefined, session.controlPlaneUrl);
    const fallbackNs = this.authProvider.getContextInfo()?.namespace;
    const lenses = await Promise.all(resources.map(async (r) => {
      const ns = r.namespace ?? fallbackNs;
      if (!ns) return [];
      try {
        const list = await this.lensesFor(client, r, ns, portal);
        const range = new vscode.Range(r.line, 0, r.line, 0);
        return list.map((l) => new vscode.CodeLens(range, l.command ? { title: l.title, tooltip: l.tooltip, command: l.command, arguments: l.arguments } : { title: l.title, command: '' }));
      } catch {
        return [];
      }
    }));
    return lenses.flat();
  }

  private async lensesFor(client: Client, r: DeclaredResource, ns: string, portal: string | undefined): Promise<Lens[]> {
    if (r.kind === 'Component') {
      const [bindings, runs] = await Promise.all([
        this.list(client, '/api/v1/namespaces/{namespaceName}/releasebindings', ns, { component: r.name }),
        r.project ? this.list(client, '/api/v1/namespaces/{namespaceName}/workflowruns', ns, { labelSelector: `openchoreo.dev/project=${r.project},openchoreo.dev/component=${r.name}` }) : Promise.resolve([]),
      ]);
      return componentLenses(r, ns, bindings, runs, portal);
    }
    if (r.kind === 'ReleaseBinding') {
      const bindings = r.component ? await this.list(client, '/api/v1/namespaces/{namespaceName}/releasebindings', ns, { component: r.component }) : [];
      const live = bindings.find((b) => b.metadata?.name === r.name);
      const lenses = bindingLenses(r, ns, live);
      const environment = live?.spec?.environment as string | undefined;
      if (live && environment && r.component && this.observer && vscode.workspace.getConfiguration('openchoreo').get<boolean>('codeLens.observability', true)) {
        const target = node({ type: 'release-binding', label: environment, namespace: ns, project: r.project, component: r.component, resourceName: r.name, extra: { environment } });
        const [usage, cost] = await this.observed(ns, r.project, r.component, environment);
        lenses.push(...observabilityLenses(target, usage, cost));
      }
      return lenses;
    }
    return endpointLenses(await this.list(client, '/api/v1/namespaces/{namespaceName}/endpointreleasebindings', ns, { endpoint: r.name }));
  }

  /** Mean CPU and memory over 15 minutes and the cost of the last day, cached for a minute; nothing when the observer can't say. */
  private observed(namespace: string, project: string | undefined, component: string, environment: string): Promise<[{ cpu?: number; memory?: number } | undefined, number | undefined]> {
    const key = `observed|${namespace}|${project}|${component}|${environment}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.value as Promise<[{ cpu?: number; memory?: number } | undefined, number | undefined]>;
    const scope = { namespace, project, component, environment };
    const end = new Date();
    const value = Promise.all([
      this.observer!.metrics(scope, 'resource', new Date(end.getTime() - 15 * 60_000), end, '1m')
        .then((m) => ({ cpu: average(m.cpuUsage), memory: average(m.memoryUsage) }), () => undefined),
      this.observer!.costs(scope, new Date(end.getTime() - 86_400_000), end)
        .then((items) => (items.length ? items.reduce((sum, c) => sum + c.cpuCost + c.memoryCost, 0) : undefined), () => undefined),
    ]) as Promise<[{ cpu?: number; memory?: number } | undefined, number | undefined]>;
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  /** A collection, cached for 30 seconds. */
  private list(client: Client, path: string, namespace: string, query: Record<string, string>): Promise<Item[]> {
    const key = `${path}|${namespace}|${JSON.stringify(query)}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 30_000) return hit.value as Promise<Item[]>;
    const value = (client.GET(path as never, { params: { path: { namespaceName: namespace }, query } } as never) as Promise<{ data?: { items?: Item[] } }>)
      .then((r) => r.data?.items ?? [], () => []);
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  dispose(): void {
    this.changed.dispose();
  }
}

/** Register the provider and the lens commands. */
export function registerResourceCodeLens(context: vscode.ExtensionContext, provider: ResourceCodeLensProvider): void {
  context.subscriptions.push(
    provider,
    vscode.languages.registerCodeLensProvider([{ language: 'yaml', scheme: 'file' }, { language: 'yaml', scheme: 'untitled' }, { scheme: FS_SCHEME }], provider),
    // A Component's environments: pick one to open its live ReleaseBinding.
    vscode.commands.registerCommand('openchoreo.openBindingFromLens', async (bindings: ResourceNodeData[]) => {
      const picked = bindings.length === 1 ? bindings[0] : (await vscode.window.showQuickPick(
        bindings.map((b) => ({ label: b.label, description: b.description, binding: b })),
        { placeHolder: 'Open the ReleaseBinding of…' },
      ))?.binding;
      if (picked) await vscode.commands.executeCommand('openchoreo.openResource', picked);
    }),
  );
}
