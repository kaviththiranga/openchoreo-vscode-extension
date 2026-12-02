// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/** GitOps support: the repository index, Compare commands and the save guard. */
import * as vscode from 'vscode';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import type { OpenChoreoFileSystemProvider } from '../filesystem/fileSystemProvider';
import type { ResourceNodeData } from '../treeView/types';
import { fetchLive, registerCompareCommands } from './compare';
import { confirmApiWrite, gitopsOwner } from './managed';
import { registerDefinitions } from './definitions';
import { registerGenerateCommands } from './generate';
import { GitOpsRepoIndex } from './repoIndex';
import { GitOpsSyncView } from './syncView';
import { ArgoCdClient } from './argoStatus';
import { DriftDecorations } from './driftDecorations';
import { registerClusterQuickDiff } from './clusterQuickDiff';
import { registerExplainDrift } from './explainDrift';

export function registerGitOps(
  context: vscode.ExtensionContext,
  deps: {
    authProvider: OccConfigAuthProvider;
    apiClientManager: ApiClientManager;
    fsProvider: OpenChoreoFileSystemProvider;
    resolveNode: (arg: unknown) => ResourceNodeData | undefined;
    resolveBinary: () => string;
    onModeChange: () => void;
    languageServerActive?: () => boolean;
  },
): GitOpsRepoIndex {
  const repoIndex = new GitOpsRepoIndex();
  context.subscriptions.push(repoIndex);
  void repoIndex.rebuild();

  registerCompareCommands(context, {
    apiClientManager: deps.apiClientManager,
    repoIndex,
    namespace: () => deps.authProvider.getContextInfo()?.namespace,
    resolveNode: deps.resolveNode,
  });

  const argo = new ArgoCdClient(context.secrets);
  const syncView = new GitOpsSyncView(repoIndex, deps.apiClientManager, deps.authProvider, argo);
  const drift = new DriftDecorations(syncView);
  context.subscriptions.push(
    syncView,
    drift,
    vscode.window.registerFileDecorationProvider(drift),
    // Drift badges need checks while the GitOps view is closed: a first one once logged in, then on edits.
    deps.authProvider.onDidChangeSession(() => startBackgroundChecks()),
    vscode.commands.registerCommand('openchoreo.gitopsCheckSync', () => syncView.check(true)),
    vscode.commands.registerCommand('openchoreo.argocdSync', async (node: unknown) => {
      const app = syncView.argoAppOf(node);
      if (!app) return;
      const SYNC = 'Sync';
      const choice = await vscode.window.showInformationMessage(
        `Sync Argo CD Application ${app.name}?`,
        { modal: true, detail: `Argo CD applies ${app.repoURL ?? 'its source'}${app.path ? ` / ${app.path}` : ''} at ${app.targetRevision ?? 'the target revision'} to the cluster now.` },
        SYNC,
      );
      if (choice !== SYNC) return;
      try {
        await argo.sync(app);
        vscode.window.showInformationMessage(`Argo CD is syncing ${app.name}.`);
        setTimeout(() => void syncView.loadArgo(), 3_000);
      } catch (err) {
        vscode.window.showErrorMessage(`Sync failed: ${err instanceof Error ? err.message : err}`);
      }
    }),
    vscode.commands.registerCommand('openchoreo.argocdOpen', (node: unknown) => {
      const app = syncView.argoAppOf(node);
      const url = app && argo.webUrl(app);
      if (url) void vscode.env.openExternal(vscode.Uri.parse(url));
    }),
    vscode.commands.registerCommand('openchoreo.argocdRefresh', () => syncView.loadArgo()),
    vscode.commands.registerCommand('openchoreo.setArgoCdToken', async () => {
      const token = await vscode.window.showInputBox({
        title: 'Argo CD token',
        prompt: 'An Argo CD API token (argocd account generate-token). Leave empty to remove the saved one.',
        password: true,
        ignoreFocusOut: true,
      });
      if (token === undefined) return;
      await argo.setToken(token.trim() || undefined);
      if (!argo.server && token.trim()) {
        vscode.window.showInformationMessage('Token saved. Set openchoreo.gitops.argocd.server to read Argo CD through its API.');
      }
      void syncView.loadArgo();
    }),
  );
  registerClusterQuickDiff(context, { apiClientManager: deps.apiClientManager, repoIndex, syncView });
  registerExplainDrift(context, deps.apiClientManager);
  let started = false;
  const startBackgroundChecks = () => {
    syncView.keepChecked = vscode.workspace.getConfiguration('openchoreo.gitops').get<boolean>('explorerDecorations', true);
    if (started || !syncView.keepChecked || !deps.authProvider.getSession()) return;
    started = true;
    void repoIndex.whenReady().then(() => { if (repoIndex.hasRepository) void syncView.check(false); });
  };
  setTimeout(startBackgroundChecks, 5_000);
  registerGenerateCommands(context, { repoIndex, resolveBinary: deps.resolveBinary });
  registerDefinitions(context, { repoIndex, namespace: () => deps.authProvider.getContextInfo()?.namespace, enabled: () => !deps.languageServerActive?.() });

  deps.fsProvider.writeGuard = async (resource, isNew) => {
    const kind = String(resource.kind);
    const meta = (resource.metadata ?? {}) as { name?: string; namespace?: string };
    const name = meta.name ?? '';
    const decision = await confirmApiWrite(
      { kind, name, owner: gitopsOwner(meta as Parameters<typeof gitopsOwner>[0]), isNew },
      isNew ? 'Create' : 'Save',
      repoIndex.hasRepository,
    );
    if (decision === 'api') return undefined;
    const cancelled = 'Save cancelled; the cluster is unchanged.';
    if (decision === 'cancel') return cancelled;
    const before = isNew
      ? undefined
      : await fetchLive(deps.apiClientManager, { kind, name, namespace: meta.namespace }).catch(() => undefined);
    const file = await repoIndex.writeResource(resource, before);
    if (!file) return cancelled;
    const message = `Changed in the GitOps repository, ready to commit: ${vscode.workspace.asRelativePath(file)}. The cluster is unchanged until it syncs.`;
    // A new resource has nothing on the cluster to show again, so its editor keeps the draft.
    return isNew ? message : { handled: message };
  };

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('openchoreo.gitops')) deps.onModeChange();
    }),
  );
  return repoIndex;
}
