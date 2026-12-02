// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Drift in the Explorer: GitOps repository files whose resources differ from
 * the cluster, aren't on it yet, or that Argo CD sees out of sync get a badge
 * and a colour, as git marks changed files. The states come from the GitOps view.
 */
import * as vscode from 'vscode';
import type { GitOpsSyncView, SyncState } from './syncView';

export function decorationFor(state: { state: SyncState; argo?: string } | undefined): vscode.FileDecoration | undefined {
  if (!state) return undefined;
  const argo = state.argo ? ` Argo CD: ${state.argo}.` : '';
  switch (state.state) {
    case 'differs':
      return { badge: '≠', color: new vscode.ThemeColor('list.warningForeground'), tooltip: `Differs from the cluster.${argo}` };
    case 'missing':
      return { badge: '+', color: new vscode.ThemeColor('list.warningForeground'), tooltip: `Not on the cluster yet.${argo}` };
    case 'error':
      return state.argo ? { badge: 'A', color: new vscode.ThemeColor('list.warningForeground'), tooltip: argo.trim() } : undefined;
    default:
      return state.argo ? { badge: 'A', color: new vscode.ThemeColor('list.warningForeground'), tooltip: argo.trim() } : undefined;
  }
}

export class DriftDecorations implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this.changed.event;
  private readonly disposables: vscode.Disposable[] = [];
  private decorated: vscode.Uri[] = [];

  constructor(private readonly view: Pick<GitOpsSyncView, 'fileState' | 'files' | 'onDidChangeTreeData'>) {
    this.disposables.push(
      this.changed,
      view.onDidChangeTreeData(() => {
        // Files that lost their decoration (removed, now in sync) need refreshing too.
        const now = view.files();
        this.changed.fire([...this.decorated, ...now]);
        this.decorated = now;
      }),
    );
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (!vscode.workspace.getConfiguration('openchoreo.gitops').get<boolean>('explorerDecorations', true)) return undefined;
    return decorationFor(this.view.fileState(uri));
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
