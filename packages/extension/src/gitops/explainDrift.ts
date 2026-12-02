// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Explain this Drift: hand chat the difference between a GitOps file and the
 * cluster, with who owns the resource, and ask why they differ, which side to
 * keep and how to bring them back together.
 */
import * as vscode from 'vscode';
import { parseAllDocuments, stringify } from 'yaml';
import type { ApiClientManager } from '../api/apiClient';
import { aiFeaturesEnabled, openChat } from '../ai/chatHandoffs';
import { fetchLive, liveYaml, resourceAt } from './compare';
import { describeOwner, gitopsOwner } from './managed';
import type { RepoEntry } from './repoIndex';

/** A unified diff of two texts, line by line (LCS), with `context` lines around changes. */
export function unifiedDiff(before: string, after: string, labels: [string, string], context = 3): string {
  const a = before.replace(/\n$/, '').split('\n');
  const b = after.replace(/\n$/, '').split('\n');
  const n = a.length, m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops: Array<{ t: ' ' | '-' | '+'; line: string }> = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { ops.push({ t: ' ', line: a[i] }); i++; j++; }
    // Removals before additions, as diff tools write them.
    else if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) { ops.push({ t: '-', line: a[i] }); i++; }
    else { ops.push({ t: '+', line: b[j] }); j++; }
  }
  if (!ops.some((o) => o.t !== ' ')) return '';
  const keep = ops.map((o, k) => o.t !== ' ' || ops.slice(Math.max(0, k - context), k + context + 1).some((x) => x.t !== ' '));
  const out = [`--- ${labels[0]}`, `+++ ${labels[1]}`];
  let gap = false;
  ops.forEach((o, k) => {
    if (!keep[k]) { gap = true; return; }
    if (gap) out.push('@@');
    gap = false;
    out.push(`${o.t}${o.line}`);
  });
  return out.join('\n');
}

export function driftPrompt(opts: { kind: string; name: string; file: string; diff: string; owner?: string; missing?: boolean }): string {
  const who = opts.owner ? ` It is managed by ${opts.owner}.` : ' No GitOps tool marks it as managed.';
  if (opts.missing) {
    return `The GitOps repository declares OpenChoreo ${opts.kind} "${opts.name}" in ${opts.file}, but it is not on the cluster.${who} Explain the likely reasons (not synced yet, sync failing, excluded from the sync path, created under another name) and how to check and fix it.`;
  }
  return `The GitOps file ${opts.file} declares OpenChoreo ${opts.kind} "${opts.name}", and the cluster has a different version.${who} `
    + 'Below is the diff from the repository (---) to the cluster (+++), without status and server-set fields. '
    + 'Explain why they might differ (an edit through the API or portal, controller defaulting, a sync that has not run or failed, an unpushed change), which side should win, and the exact steps to reconcile: change the file and push, or sync from Git.\n\n'
    + `\`\`\`diff\n${opts.diff}\n\`\`\``;
}

export function registerExplainDrift(context: vscode.ExtensionContext, apiClientManager: ApiClientManager): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.explainDrift', async (arg?: unknown) => {
      if (!aiFeaturesEnabled()) return;
      const entry = (arg as { kind?: string; entry?: RepoEntry } | undefined)?.kind === 'entry' ? (arg as { entry: RepoEntry }).entry : undefined;
      const editor = vscode.window.activeTextEditor;
      const uri = entry?.uri ?? (arg instanceof vscode.Uri ? arg : editor?.document.uri);
      if (!uri) return void vscode.window.showInformationMessage('Open a GitOps file, or pick a resource in the GitOps view.');
      const document = await vscode.workspace.openTextDocument(uri);
      const offset = entry ? document.offsetAt(new vscode.Position(entry.line, 0)) : editor?.document === document ? document.offsetAt(editor.selection.active) : undefined;
      const key = resourceAt(document.getText(), offset);
      if (!key) return void vscode.window.showInformationMessage('No OpenChoreo resource in this file.');
      const declared = parseAllDocuments(document.getText())[key.docIndex]?.toJS() as Record<string, unknown> | undefined;
      const file = vscode.workspace.asRelativePath(uri);
      let live: Record<string, unknown> | undefined;
      try {
        live = await fetchLive(apiClientManager, key);
      } catch (err) {
        return void vscode.window.showErrorMessage(`Could not read ${key.kind} "${key.name}" from the cluster: ${err instanceof Error ? err.message : err}`);
      }
      const owner = gitopsOwner(live?.metadata as Parameters<typeof gitopsOwner>[0]);
      if (!live) {
        await openChat(driftPrompt({ kind: key.kind, name: key.name, file, diff: '', missing: true, owner: owner && describeOwner(owner) }), { attach: [uri] });
        return;
      }
      const diff = unifiedDiff(stringify(declared ?? {}, { lineWidth: 0 }), liveYaml(live, declared), [`${file} (repository)`, `${key.kind}/${key.name} (cluster)`]);
      if (!diff) return void vscode.window.showInformationMessage(`${key.kind} "${key.name}" matches the cluster.`);
      await openChat(driftPrompt({ kind: key.kind, name: key.name, file, diff, owner: owner && describeOwner(owner) }), { attach: [uri] });
    }),
  );
}
