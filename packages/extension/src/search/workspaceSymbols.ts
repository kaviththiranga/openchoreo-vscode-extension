// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Go to Symbol in Workspace (Ctrl+T / Cmd+T) for OpenChoreo: every project,
 * component, environment, type and binding on the cluster (current namespace
 * and cluster-scoped), and every resource the workspace's GitOps repository declares.
 */
import * as vscode from 'vscode';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import { buildResourceUri } from '../filesystem/fileSystemProvider';
import type { GitOpsRepoIndex } from '../gitops/repoIndex';
import { collectionPathParams, KIND_REGISTRY, servedByServer, type KindSpec } from '../kinds/registry';
import { log } from '../logging/logger';

/** Generated history: too many to be useful in search. */
const HISTORY = new Set(['WorkflowRun', 'ComponentRelease', 'ProjectRelease', 'ResourceRelease', 'EndpointRelease']);
const TTL_MS = 60_000;

export interface ClusterResource {
  kind: string;
  name: string;
  namespace?: string;
  project?: string;
  component?: string;
}

/** Whether every character of the query appears in the name, in order (how VS Code matches symbols). */
export function fuzzyMatch(query: string, name: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  const n = name.toLowerCase();
  let i = 0;
  for (const c of n) if (c === q[i]) i++;
  return i === q.length;
}

export function symbolKind(kind: string): vscode.SymbolKind {
  if (kind === 'Project' || kind === 'Namespace') return vscode.SymbolKind.Module;
  if (kind === 'Component' || kind === 'Resource' || kind === 'Endpoint') return vscode.SymbolKind.Class;
  if (/Type$/.test(kind) || /Trait$/.test(kind)) return vscode.SymbolKind.Interface;
  if (/Workflow$/.test(kind)) return vscode.SymbolKind.Function;
  if (/Binding$/.test(kind)) return vscode.SymbolKind.Event;
  if (kind === 'Environment' || kind === 'DeploymentPipeline') return vscode.SymbolKind.Package;
  return vscode.SymbolKind.Object;
}

/** Where a symbol lives, for its second line: kind, namespace and owner. */
export function container(r: ClusterResource, source: 'cluster' | 'repository'): string {
  return [r.kind, r.namespace, r.project && r.component ? `${r.project}/${r.component}` : r.project, source === 'repository' ? 'repository' : undefined]
    .filter(Boolean)
    .join(' · ');
}

export class OpenChoreoWorkspaceSymbols implements vscode.WorkspaceSymbolProvider, vscode.Disposable {
  private cache: { at: number; key: string; items: ClusterResource[] } | undefined;
  private loading: Promise<ClusterResource[]> | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly apiClientManager: ApiClientManager,
    private readonly authProvider: OccConfigAuthProvider,
    private readonly repoIndex?: GitOpsRepoIndex,
  ) {
    this.disposables.push(authProvider.onDidChangeSession(() => (this.cache = undefined)));
  }

  async provideWorkspaceSymbols(query: string, token: vscode.CancellationToken): Promise<vscode.SymbolInformation[]> {
    const out: vscode.SymbolInformation[] = [];
    for (const e of this.repoIndex?.entries() ?? []) {
      if (!fuzzyMatch(query, e.name)) continue;
      out.push(new vscode.SymbolInformation(e.name, symbolKind(e.kind), container(e, 'repository'), new vscode.Location(e.uri, new vscode.Position(e.line, 0))));
    }
    const cluster = await this.clusterResources().catch((err) => {
      log.error('Listing resources for symbol search failed', err);
      return [];
    });
    if (token.isCancellationRequested) return out;
    for (const r of cluster) {
      if (!fuzzyMatch(query, r.name)) continue;
      const spec = KIND_REGISTRY.find((k) => k.kind === r.kind);
      if (!spec?.nodeType) continue;
      const uri = buildResourceUri({ label: r.name, type: spec.nodeType, contextValue: spec.nodeType, namespace: r.namespace, resourceName: r.name, childrenMode: 'none' });
      out.push(new vscode.SymbolInformation(r.name, symbolKind(r.kind), container(r, 'cluster'), new vscode.Location(uri, new vscode.Position(0, 0))));
    }
    return out;
  }

  /** The cluster's resources, listed once a minute per namespace. */
  clusterResources(): Promise<ClusterResource[]> {
    const namespace = this.authProvider.getContextInfo()?.namespace ?? 'default';
    const key = `${this.authProvider.getSession()?.controlPlaneUrl}|${namespace}`;
    if (this.cache && this.cache.key === key && Date.now() - this.cache.at < TTL_MS) return Promise.resolve(this.cache.items);
    this.loading ??= this.list(namespace)
      .then((items) => {
        this.cache = { at: Date.now(), key, items };
        return items;
      })
      .finally(() => (this.loading = undefined));
    return this.loading;
  }

  private async list(namespace: string): Promise<ClusterResource[]> {
    const client = await this.apiClientManager.getClient();
    if (!client) return [];
    const kinds = KIND_REGISTRY.filter((k) => k.nodeType && !k.parent && !HISTORY.has(k.kind) && servedByServer(k.kind));
    const lists = await Promise.all(
      kinds.map(async (spec: KindSpec) => {
        try {
          const { data, error } = (await client.GET(spec.collectionPath as never, {
            params: { path: collectionPathParams(spec, spec.scope === 'namespace' ? namespace : undefined) },
          } as never)) as { data?: { items?: Array<{ metadata?: { name?: string; namespace?: string }; spec?: { owner?: { projectName?: string; componentName?: string } } }> }; error?: unknown };
          if (error) return [];
          return (data?.items ?? []).flatMap((i) => (i.metadata?.name ? [{
            kind: spec.kind,
            name: i.metadata.name,
            namespace: spec.scope === 'namespace' ? (i.metadata.namespace ?? namespace) : undefined,
            project: i.spec?.owner?.projectName,
            component: i.spec?.owner?.componentName,
          }] : []));
        } catch {
          return []; // Kinds the role can't list are left out.
        }
      }),
    );
    return lists.flat();
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
