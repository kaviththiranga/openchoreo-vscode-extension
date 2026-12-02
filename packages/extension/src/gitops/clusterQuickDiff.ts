// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The cluster as a second "original" for GitOps files: the editor gutter can
 * show what differs from the live resources as you type (like git changes),
 * and the Source Control view lists the files that differ from the cluster.
 */
import * as vscode from 'vscode';
import { parseDocument } from 'yaml';
import type { ApiClientManager } from '../api/apiClient';
import { fetchLive, liveYaml, type ResourceKey } from './compare';
import type { GitOpsRepoIndex } from './repoIndex';
import type { GitOpsSyncView } from './syncView';

export const CLUSTER_SCHEME = 'openchoreo-cluster';
const CACHE_MS = 30_000;

/** A file split into its YAML documents, each with the separator line that follows it. */
export function chunks(text: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  for (const line of text.split('\n')) {
    current.push(line);
    if (/^---\s*$/.test(line)) {
      out.push(current.join('\n'));
      current = [];
    }
  }
  out.push(current.join('\n'));
  return out;
}

export type LiveState = Record<string, unknown> | 'missing' | 'unreadable';

/** The OpenChoreo resource a chunk declares, if any. */
export function chunkKey(chunk: string): (ResourceKey & { data: unknown }) | undefined {
  const body = chunk.replace(/^---\s*$/m, '');
  if (!/^apiVersion:\s*["']?openchoreo\.dev\//m.test(body)) return undefined;
  try {
    const data = parseDocument(body).toJS() as { kind?: string; metadata?: { name?: string; namespace?: string } } | null;
    if (!data?.kind || !data.metadata?.name) return undefined;
    return { kind: data.kind, name: data.metadata.name, namespace: data.metadata.namespace, data };
  } catch {
    return undefined;
  }
}

/**
 * The file as the cluster has it: each OpenChoreo document replaced by its
 * live resource (keys in the file's order), documents not on the cluster left
 * out, and everything else (other kinds, unreadable resources) as it is.
 */
export function clusterVersion(text: string, live: (key: ResourceKey) => LiveState | undefined): string {
  return chunks(text)
    .map((chunk) => {
      const key = chunkKey(chunk);
      if (!key) return chunk;
      const state = live(key);
      if (!state || state === 'unreadable') return chunk;
      const separator = /\n---\s*$/.test(chunk) ? '---' : '';
      if (state === 'missing') return separator;
      return `${liveYaml(state, key.data).replace(/\n$/, '')}${separator ? `\n${separator}` : ''}`;
    })
    .join('\n');
}

class ClusterContent implements vscode.TextDocumentContentProvider {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;
  private readonly cache = new Map<string, { at: number; state: LiveState }>();

  constructor(private readonly apiClientManager: ApiClientManager) {}

  refreshAll(uris: vscode.Uri[]): void {
    this.cache.clear();
    for (const uri of uris) this.emitter.fire(clusterUri(uri));
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const file = vscode.Uri.parse(uri.query);
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === file.toString());
    const text = open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
    const keys = chunks(text).map(chunkKey).filter((k): k is NonNullable<typeof k> => !!k);
    const states = new Map<string, LiveState>();
    await Promise.all(keys.map(async (k) => states.set(cacheKey(k), await this.live(k))));
    return clusterVersion(text, (k) => states.get(cacheKey(k)));
  }

  private async live(key: ResourceKey): Promise<LiveState> {
    const id = cacheKey(key);
    const hit = this.cache.get(id);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.state;
    let state: LiveState;
    try {
      state = (await fetchLive(this.apiClientManager, key)) ?? 'missing';
    } catch {
      state = 'unreadable';
    }
    this.cache.set(id, { at: Date.now(), state });
    return state;
  }
}

const cacheKey = (k: ResourceKey) => `${k.kind}/${k.namespace ?? ''}/${k.name}`;
export const clusterUri = (file: vscode.Uri) => vscode.Uri.from({ scheme: CLUSTER_SCHEME, path: file.path, query: file.toString() });

export function registerClusterQuickDiff(
  context: vscode.ExtensionContext,
  deps: { apiClientManager: ApiClientManager; repoIndex: GitOpsRepoIndex; syncView: GitOpsSyncView },
): void {
  const content = new ClusterContent(deps.apiClientManager);
  const controls = new Map<string, { scm: vscode.SourceControl; drift: vscode.SourceControlResourceGroup }>();
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const enabled = () => vscode.workspace.getConfiguration('openchoreo.gitops').get<boolean>('clusterQuickDiff', true);

  const sync = () => {
    const folders = enabled() ? deps.repoIndex.repositoryFolders() : [];
    const wanted = new Set(folders.map(String));
    for (const [key, c] of controls) {
      if (!wanted.has(key)) {
        c.scm.dispose();
        controls.delete(key);
      }
    }
    for (const folder of folders) {
      if (controls.has(folder.toString())) continue;
      const scm = vscode.scm.createSourceControl('openchoreo-cluster', 'OpenChoreo Cluster', folder);
      scm.quickDiffProvider = {
        provideOriginalResource: (uri) => (deps.repoIndex.isInRepository(uri) && deps.repoIndex.entries().some((e) => e.uri.toString() === uri.toString()) ? clusterUri(uri) : undefined),
      };
      const drift = scm.createResourceGroup('drift', 'Differs from the Cluster');
      drift.hideWhenEmpty = true;
      controls.set(folder.toString(), { scm, drift });
    }
    for (const [key, { scm, drift }] of controls) {
      const states: vscode.SourceControlResourceState[] = [];
      for (const file of deps.syncView.files()) {
        if (!file.toString().startsWith(key)) continue;
        const s = deps.syncView.fileState(file);
        if (!s || (s.state !== 'differs' && s.state !== 'missing' && !s.argo)) continue;
        states.push({
          resourceUri: file,
          command: { title: 'Compare with Cluster', command: 'openchoreo.compareWithCluster', arguments: [file] },
          decorations: {
            tooltip: s.state === 'missing' ? 'Not on the cluster yet' : s.state === 'differs' ? 'Differs from the cluster' : `Argo CD: ${s.argo}`,
            iconPath: new vscode.ThemeIcon(s.state === 'missing' ? 'cloud-upload' : 'diff'),
          },
        });
      }
      drift.resourceStates = states;
      scm.count = states.length;
    }
  };

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(CLUSTER_SCHEME, content),
    deps.repoIndex.onDidChange(sync),
    deps.syncView.onDidChangeTreeData(() => {
      sync();
      // A check fires once per resource: refresh the gutter once it settles.
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => content.refreshAll(deps.syncView.files()), 2_000);
    }),
    { dispose: () => refreshTimer && clearTimeout(refreshTimer) },
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('openchoreo.gitops.clusterQuickDiff') && sync()),
    { dispose: () => controls.forEach((c) => c.scm.dispose()) },
  );
  void deps.repoIndex.whenReady().then(sync);
}
