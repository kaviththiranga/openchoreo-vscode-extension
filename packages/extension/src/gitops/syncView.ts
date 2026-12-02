// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The GitOps view: every OpenChoreo resource the repository declares, grouped
 * by namespace and kind, with whether the cluster matches it, plus resources
 * of the same kinds that exist only on the cluster.
 */
import * as vscode from 'vscode';
import { parseAllDocuments } from 'yaml';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import { collectionPathParams, kindSpec } from '../kinds/registry';
import { log } from '../logging/logger';
import { fetchLive } from './compare';
import { isZero, toDesiredState } from './managed';
import type { GitOpsRepoIndex, RepoEntry } from './repoIndex';
import { appSummary, appTooltip, findManaging, stateIcon, type ArgoApp, type ArgoCdClient, type ArgoResource } from './argoStatus';

export type SyncState = 'synced' | 'differs' | 'missing' | 'error' | 'unchecked';

/** Whether every field the repository sets has the same value on the cluster. */
export function isSubset(declared: unknown, live: unknown): boolean {
  // The API omits zero values (omitempty), so `isProduction: false` or `env: []` match a missing key.
  if ((live === undefined || live === null) && isZero(declared)) return true;
  if (Array.isArray(declared)) {
    return Array.isArray(live) && declared.length === live.length && declared.every((d, i) => isSubset(d, live[i]));
  }
  if (declared && typeof declared === 'object') {
    if (!live || typeof live !== 'object' || Array.isArray(live)) return false;
    return Object.entries(declared).every(([k, v]) => isSubset(v, (live as Record<string, unknown>)[k]));
  }
  if (declared === null || declared === undefined) return live === null || live === undefined;
  // YAML may say 8080 where the API returns "8080", or the other way round.
  return declared === live || String(declared) === String(live);
}

type Node =
  | { kind: 'namespace'; namespace: string }
  | { kind: 'group'; namespace: string; resourceKind: string }
  | { kind: 'entry'; entry: RepoEntry; state: SyncState; detail?: string }
  | { kind: 'clusterOnly'; namespace: string; resourceKind: string; name: string }
  | { kind: 'message'; text: string }
  | { kind: 'argoRoot' }
  | { kind: 'argoApp'; app: ArgoApp }
  | { kind: 'argoResource'; app: ArgoApp; resource: ArgoResource };

const CLUSTER = '(cluster-scoped)';
const STATE_ICON: Record<SyncState, [string, string | undefined, string]> = {
  synced: ['pass', 'testing.iconPassed', 'Matches the cluster'],
  differs: ['diff', 'list.warningForeground', 'Differs from the cluster'],
  missing: ['cloud-upload', 'list.warningForeground', 'Not on the cluster'],
  error: ['warning', 'list.errorForeground', 'Could not check'],
  unchecked: ['circle-outline', undefined, 'Not checked yet'],
};

export class GitOpsSyncView implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly states = new Map<string, { state: SyncState; detail?: string }>();
  private readonly clusterOnly = new Map<string, string[]>();
  private checking: Promise<void> | undefined;
  private shown = false;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly view: vscode.TreeView<Node>;
  private apps: ArgoApp[] = [];
  /** Check edited files even while the view is hidden (for the Explorer's drift badges). */
  keepChecked = false;
  private argoError: string | undefined;
  private argoTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly repoIndex: GitOpsRepoIndex,
    private readonly apiClientManager: ApiClientManager,
    private readonly authProvider: OccConfigAuthProvider,
    private readonly argo?: ArgoCdClient,
  ) {
    this.view = vscode.window.createTreeView('openchoreo.gitops', { treeDataProvider: this, showCollapseAll: true });
    this.disposables.push(
      this.view,
      this.changed,
      repoIndex.onDidChange(() => {
        // Edited files need checking again; the rest keep their state.
        const known = new Set(repoIndex.entries().map(entryKey));
        for (const key of this.states.keys()) if (!known.has(key)) this.states.delete(key);
        this.changed.fire(undefined);
        if (this.view.visible || this.keepChecked) void this.check(false);
      }),
      vscode.workspace.onDidSaveTextDocument((doc) => {
        for (const e of repoIndex.entries()) if (e.uri.toString() === doc.uri.toString()) this.states.delete(entryKey(e));
      }),
      // The first time the view shows, scan the workspace again: files created
      // while the file watcher was still starting are otherwise missed.
      this.view.onDidChangeVisibility((e) => {
        this.watchArgo(e.visible);
        if (!e.visible) return;
        void this.check(!this.shown);
        this.shown = true;
      }),
      { dispose: () => this.watchArgo(false) },
      authProvider.onDidChangeSession(() => {
        this.states.clear();
        this.clusterOnly.clear();
        this.changed.fire(undefined);
      }),
    );
  }

  /** Check entries against the cluster; `all` scans the workspace again and re-checks everything. */
  check(all: boolean): Promise<void> {
    if (this.checking) return this.checking;
    if (all) {
      this.states.clear();
      this.clusterOnly.clear();
    }
    this.checking = (all ? this.repoIndex.rebuild() : Promise.resolve())
      .then(async () => { await Promise.all([this.runCheck(), this.loadArgo()]); })
      .catch((err) => log.error('GitOps sync check failed', err))
      .finally(() => {
        this.checking = undefined;
        this.changed.fire(undefined);
      });
    return this.checking;
  }

  private async runCheck(): Promise<void> {
    if (!this.authProvider.getSession()) return;
    const pending = this.repoIndex.entries().filter((e) => !this.states.has(entryKey(e)) && kindSpec(e.kind)?.nodeType);
    const texts = new Map<string, string>();
    const docAt = async (e: RepoEntry) => {
      const k = e.uri.toString();
      if (!texts.has(k)) texts.set(k, new TextDecoder().decode(await vscode.workspace.fs.readFile(e.uri)));
      return parseAllDocuments(texts.get(k)!)[e.docIndex]?.toJS() as Record<string, unknown> | undefined;
    };
    await pool(pending, 6, async (e) => {
      try {
        const declared = await docAt(e);
        const live = await fetchLive(this.apiClientManager, { kind: e.kind, name: e.name, namespace: e.namespace });
        const state: SyncState = !live ? 'missing' : declared && isSubset(declared, toDesiredState(live)) ? 'synced' : 'differs';
        this.states.set(entryKey(e), { state });
      } catch (err) {
        this.states.set(entryKey(e), { state: 'error', detail: err instanceof Error ? err.message : String(err) });
      }
      this.changed.fire(undefined);
    });
    await this.findClusterOnly();
  }

  /** Argo CD Applications and what they say about OpenChoreo resources. */
  async loadArgo(): Promise<void> {
    if (!this.argo?.enabled()) {
      this.apps = [];
      return;
    }
    try {
      this.apps = (await this.argo.list()).sort((a, b) => a.name.localeCompare(b.name));
      this.argoError = undefined;
    } catch (err) {
      this.apps = [];
      // Without Argo CD on the cluster (no Application kind, no kubectl) there is nothing to say,
      // unless a server was configured on purpose.
      this.argoError = this.argo.server ? (err instanceof Error ? err.message : String(err)) : undefined;
    }
    this.changed.fire(undefined);
  }

  /** While the view is visible, read Argo CD again every 30 seconds: syncs happen on their own. */
  private watchArgo(visible: boolean): void {
    if (this.argoTimer) clearInterval(this.argoTimer);
    this.argoTimer = visible && this.argo ? setInterval(() => void this.loadArgo(), 30_000) : undefined;
  }

  /** Applications managing at least one OpenChoreo resource. */
  private argoApps(): ArgoApp[] {
    return this.apps.filter((a) => a.resources.length > 0);
  }

  /**
   * How a repository file stands against the cluster: the worst state of its
   * documents (differs or missing over synced), and Argo CD's view when it
   * sees a resource of the file out of sync. Undefined when nothing was checked.
   */
  fileState(uri: vscode.Uri): { state: SyncState; argo?: string } | undefined {
    const order: SyncState[] = ['differs', 'missing', 'error', 'synced'];
    const entries = this.repoIndex.entries().filter((e) => e.uri.toString() === uri.toString());
    const states = entries.map((e) => this.states.get(entryKey(e))?.state).filter((s): s is SyncState => !!s && s !== 'unchecked');
    const argo = entries
      .map((e) => findManaging(this.apps, e.kind, e.name, e.namespace)?.resource.status)
      .find((s) => s && s !== 'Synced');
    if (!states.length && !argo) return undefined;
    const state = order.find((o) => states.includes(o)) ?? 'unchecked';
    return { state, ...(argo ? { argo } : {}) };
  }

  /** Every repository file, for refreshing their decorations. */
  files(): vscode.Uri[] {
    const seen = new Map<string, vscode.Uri>();
    for (const e of this.repoIndex.entries()) seen.set(e.uri.toString(), e.uri);
    return [...seen.values()];
  }

  argoAppOf(node: unknown): ArgoApp | undefined {
    const n = node as Node | undefined;
    return n && (n.kind === 'argoApp' || n.kind === 'argoResource') ? n.app : undefined;
  }

  /** Resources of the kinds the repository declares that exist only on the cluster. */
  private async findClusterOnly(): Promise<void> {
    const client = await this.apiClientManager.getClient();
    if (!client) return;
    const declared = new Map<string, Set<string>>();
    for (const e of this.repoIndex.entries()) {
      const group = `${this.namespaceOf(e)}|${e.kind}`;
      if (!declared.has(group)) declared.set(group, new Set());
      declared.get(group)!.add(e.name);
    }
    // Releases and runs are generated history, not declared state.
    const skip = new Set(['ComponentRelease', 'ProjectRelease', 'ResourceRelease', 'WorkflowRun']);
    for (const [group, names] of declared) {
      const [namespace, kind] = group.split('|');
      const spec = kindSpec(kind);
      if (!spec || skip.has(kind) || this.clusterOnly.has(group)) continue;
      try {
        const { data, error } = (await client.GET(spec.collectionPath as never, {
          params: { path: collectionPathParams(spec, namespace === CLUSTER ? undefined : namespace) },
        } as never)) as { data?: { items?: Array<{ metadata?: { name?: string } }> }; error?: unknown };
        if (error) continue;
        this.clusterOnly.set(
          group,
          (data?.items ?? []).map((i) => i.metadata?.name ?? '').filter((n) => n && !names.has(n)),
        );
      } catch {
        // Listing is best effort.
      }
    }
  }

  private namespaceOf(e: RepoEntry): string {
    if (kindSpec(e.kind)?.scope === 'cluster') return CLUSTER;
    return e.namespace ?? this.authProvider.getContextInfo()?.namespace ?? 'default';
  }

  getChildren(node?: Node): Node[] {
    const entries = this.repoIndex.entries();
    if (!node) {
      if (entries.length === 0) {
        const argo: Node[] = this.argoApps().length ? [{ kind: 'argoRoot' }] : [];
        return [...argo, { kind: 'message', text: 'No OpenChoreo resources in this workspace.' }];
      }
      const namespaces = [...new Set(entries.map((e) => this.namespaceOf(e)))].sort((a, b) =>
        a === CLUSTER ? -1 : b === CLUSTER ? 1 : a.localeCompare(b),
      );
      const header: Node[] = this.authProvider.getSession() ? [] : [{ kind: 'message', text: 'Log in to compare with the cluster.' }];
      const argo: Node[] = this.argoApps().length || this.argoError ? [{ kind: 'argoRoot' }] : [];
      return [...header, ...argo, ...namespaces.map((namespace) => ({ kind: 'namespace' as const, namespace }))];
    }
    if (node.kind === 'argoRoot') {
      if (this.argoError) return [{ kind: 'message', text: `Argo CD: ${this.argoError}` }];
      return this.argoApps().map((app) => ({ kind: 'argoApp' as const, app }));
    }
    if (node.kind === 'argoApp') {
      return node.app.resources.map((resource) => ({ kind: 'argoResource' as const, app: node.app, resource }));
    }
    if (node.kind === 'namespace') {
      const kinds = new Set(entries.filter((e) => this.namespaceOf(e) === node.namespace).map((e) => e.kind));
      for (const group of this.clusterOnly.keys()) {
        const [ns, kind] = group.split('|');
        if (ns === node.namespace && this.clusterOnly.get(group)!.length) kinds.add(kind);
      }
      return [...kinds].sort().map((resourceKind) => ({ kind: 'group' as const, namespace: node.namespace, resourceKind }));
    }
    if (node.kind === 'group') {
      const declared: Node[] = entries
        .filter((e) => e.kind === node.resourceKind && this.namespaceOf(e) === node.namespace)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => ({ kind: 'entry' as const, entry, ...(this.states.get(entryKey(entry)) ?? { state: 'unchecked' as const }) }));
      const extra: Node[] = (this.clusterOnly.get(`${node.namespace}|${node.resourceKind}`) ?? []).map((name) => ({
        kind: 'clusterOnly' as const,
        namespace: node.namespace,
        resourceKind: node.resourceKind,
        name,
      }));
      return [...declared, ...extra];
    }
    return [];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.kind) {
      case 'message':
        return new vscode.TreeItem(node.text);
      case 'argoRoot': {
        const apps = this.argoApps();
        const item = new vscode.TreeItem('Argo CD', vscode.TreeItemCollapsibleState.Expanded);
        item.iconPath = new vscode.ThemeIcon('cloud');
        const out = apps.filter((a) => a.sync !== 'Synced' || a.health !== 'Healthy' || a.failedSync).length;
        item.description = this.argoError ? 'not available' : out ? `${out} of ${apps.length} need attention` : `${apps.length} synced`;
        item.contextValue = 'argocdRoot';
        return item;
      }
      case 'argoApp': {
        const { app } = node;
        const item = new vscode.TreeItem(app.name, vscode.TreeItemCollapsibleState.Collapsed);
        const [icon, color] = stateIcon(app.sync, app.health, !!app.failedSync);
        item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
        item.description = appSummary(app);
        item.tooltip = appTooltip(app);
        item.contextValue = this.argo?.webUrl(app) ? 'argocdApp_web' : 'argocdApp';
        return item;
      }
      case 'argoResource': {
        const { resource } = node;
        const item = new vscode.TreeItem(`${resource.kind} ${resource.name}`);
        const [icon, color] = stateIcon(resource.status, resource.health);
        item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
        item.description = [resource.status, resource.health].filter(Boolean).join(' · ');
        item.tooltip = `${resource.kind} ${resource.namespace ? `${resource.namespace}/` : ''}${resource.name} in Argo CD Application ${node.app.name}`;
        const entry = this.repoIndex.entries().find((e) => e.kind === resource.kind && e.name === resource.name && (!resource.namespace || !e.namespace || e.namespace === resource.namespace));
        const spec = kindSpec(resource.kind);
        if (entry) {
          item.command = { title: 'Open', command: 'vscode.open', arguments: [entry.uri, { selection: new vscode.Range(entry.line, 0, entry.line, 0) }] };
        } else if (spec?.nodeType) {
          item.command = {
            title: 'Open',
            command: 'vscode.open',
            arguments: [vscode.Uri.from({
              scheme: 'openchoreo',
              path: spec.scope === 'cluster' || !resource.namespace ? `/${spec.nodeType}/${resource.name}.yaml` : `/namespaces/${resource.namespace}/${spec.nodeType}/${resource.name}.yaml`,
              query: 'readonly',
            })],
          };
        }
        return item;
      }
      case 'namespace': {
        const item = new vscode.TreeItem(node.namespace, vscode.TreeItemCollapsibleState.Expanded);
        item.iconPath = new vscode.ThemeIcon(node.namespace === CLUSTER ? 'globe' : 'folder-library');
        return item;
      }
      case 'group': {
        const item = new vscode.TreeItem(node.resourceKind, vscode.TreeItemCollapsibleState.Collapsed);
        const states = this.getChildren(node).map((n) => (n.kind === 'entry' ? n.state : n.kind === 'clusterOnly' ? 'differs' : 'synced'));
        const drift = states.filter((s) => s === 'differs' || s === 'missing').length;
        item.description = drift ? `${drift} out of sync` : undefined;
        item.iconPath = new vscode.ThemeIcon('symbol-class');
        return item;
      }
      case 'entry': {
        const item = new vscode.TreeItem(node.entry.name);
        const [icon, color, label] = STATE_ICON[node.state];
        item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
        const managed = findManaging(this.apps, node.entry.kind, node.entry.name, node.entry.namespace);
        const argoNote = managed && managed.resource.status && managed.resource.status !== 'Synced' ? ` · Argo CD: ${managed.resource.status}` : '';
        item.description = `${vscode.workspace.asRelativePath(node.entry.uri)}${argoNote}`;
        item.tooltip = `${node.entry.kind} ${node.entry.name}: ${label}${node.detail ? `\n${node.detail}` : ''}${
          managed ? `\nArgo CD Application ${managed.app.name}: ${[managed.resource.status, managed.resource.health].filter(Boolean).join(', ') || 'unknown'}` : ''}`;
        item.contextValue = `gitopsEntry_${node.state}`;
        item.resourceUri = node.entry.uri;
        item.command = {
          title: 'Open',
          command: 'vscode.open',
          arguments: [node.entry.uri, { selection: new vscode.Range(node.entry.line, 0, node.entry.line, 0) }],
        };
        return item;
      }
      case 'clusterOnly': {
        const item = new vscode.TreeItem(node.name);
        item.iconPath = new vscode.ThemeIcon('cloud', new vscode.ThemeColor('list.warningForeground'));
        item.description = 'only on the cluster';
        item.tooltip = `${node.resourceKind} ${node.name} exists on the cluster but no file in the repository declares it.`;
        item.contextValue = 'gitopsClusterOnly';
        const spec = kindSpec(node.resourceKind);
        if (spec?.nodeType) {
          item.command = {
            title: 'Open',
            command: 'vscode.open',
            arguments: [
              vscode.Uri.from({
                scheme: 'openchoreo',
                path: spec.scope === 'cluster' ? `/${spec.nodeType}/${node.name}.yaml` : `/namespaces/${node.namespace}/${spec.nodeType}/${node.name}.yaml`,
                query: 'readonly',
              }),
            ],
          };
        }
        return item;
      }
    }
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}

/** Arguments a view item passes to Compare with Cluster: the file and the document's line. */
export function entryOfNode(node: unknown): RepoEntry | undefined {
  return node && typeof node === 'object' && (node as Node).kind === 'entry' ? (node as { entry: RepoEntry }).entry : undefined;
}

const entryKey = (e: RepoEntry) => `${e.uri.toString()}#${e.docIndex}`;

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await run(items[next++]);
    }),
  );
}
