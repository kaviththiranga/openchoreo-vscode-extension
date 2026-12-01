// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Report Issue: opens VS Code's issue reporter for this extension with the
 * versions that matter (extension, VS Code, occ, control plane, language
 * server) and the recent log, secrets removed. The user sees and edits it all
 * before anything is sent.
 */
import * as vscode from 'vscode';
import { recentLog } from '../logging/logger';

export interface IssueContext {
  extension: string;
  vscode: string;
  platform: string;
  occ?: string;
  controlPlane?: string;
  languageServer?: string;
  schemaVersion?: string;
  log: string[];
}

/** Tokens, passwords and JWTs out of a log line. */
export function redact(line: string): string {
  return line
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>')
    .replace(/\b(bearer)\s+\S+/gi, '$1 <redacted>')
    .replace(/\b(token|access_token|refresh_token|id_token|password|secret|client_secret|authorization)(["']?\s*[:=]\s*["']?)(?!bearer\b|<)[^\s"',}]+/gi, '$1$2<redacted>');
}

export function issueBody(ctx: IssueContext): string {
  const row = (name: string, value: string | undefined) => `| ${name} | ${value ?? 'unknown'} |`;
  return [
    '### What happened',
    '',
    '<!-- What did you do, what did you expect, and what happened instead? -->',
    '',
    '### Environment',
    '',
    '| | |',
    '|---|---|',
    row('Extension', ctx.extension),
    row('VS Code', ctx.vscode),
    row('OS', ctx.platform),
    row('occ', ctx.occ),
    row('Control plane', ctx.controlPlane),
    row('Language server', ctx.languageServer),
    row('Schema version setting', ctx.schemaVersion),
    '',
    '<details><summary>Recent log (secrets removed; check before sending)</summary>',
    '',
    '```',
    ...ctx.log.map(redact),
    '```',
    '',
    '</details>',
  ].join('\n');
}

export function registerReportIssue(context: vscode.ExtensionContext, gather: () => Promise<Omit<IssueContext, 'log' | 'extension' | 'vscode' | 'platform'>>): void {
  context.subscriptions.push(vscode.commands.registerCommand('openchoreo.reportIssue', async () => {
    const extension = context.extension;
    const body = issueBody({
      extension: `${extension.id} ${extension.packageJSON.version as string}`,
      vscode: `${vscode.version} (${vscode.env.appName})`,
      platform: `${process.platform} ${process.arch}`,
      ...(await gather()),
      log: recentLog(),
    });
    try {
      await vscode.commands.executeCommand('workbench.action.openIssueReporter', { extensionId: extension.id, issueBody: body });
    } catch {
      // Hosts without the issue reporter (some forks): GitHub's new-issue page, with the details on the clipboard.
      await vscode.env.clipboard.writeText(body);
      const url = `${(extension.packageJSON.bugs as { url: string }).url}/new`;
      await vscode.env.openExternal(vscode.Uri.parse(url));
      vscode.window.showInformationMessage('The issue details are on your clipboard: paste them into the new issue.');
    }
  }));
}
