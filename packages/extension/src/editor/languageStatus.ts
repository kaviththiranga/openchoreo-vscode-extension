// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The `{}` item in the status bar for YAML files: which OpenChoreo version the
 * files are checked against, which language server checks them, and the
 * session. Click to pick the schema version.
 */
import * as vscode from 'vscode';

export interface StatusFacts {
  /** The version files are checked against ('1.3', '1.4.0-m.3', …), if known. */
  version?: string;
  /** 'auto', '1.3' or '1.4'. */
  setting: string;
  backend?: 'occ' | 'bundled';
  context?: string;
  namespace?: string;
}

export function statusText(f: StatusFacts): { text: string; detail: string; severity: 'ok' | 'warning' } {
  const version = f.version ? /^\d+\.\d+/.exec(f.version)?.[0] ?? f.version : '1.3';
  const text = `OpenChoreo ${version}${f.setting === 'auto' ? '' : ' (set)'}`;
  const server = f.backend === 'occ' ? 'occ lsp' : f.backend === 'bundled' ? 'bundled language server' : 'language server not running';
  const session = f.context ? `${f.context}${f.namespace ? ` · ${f.namespace}` : ''}` : 'not connected';
  return { text, detail: `${server} · ${session}`, severity: f.backend ? 'ok' : 'warning' };
}

export function registerLanguageStatus(context: vscode.ExtensionContext, facts: () => StatusFacts): () => void {
  const item = vscode.languages.createLanguageStatusItem('openchoreo.status', { language: 'yaml' });
  item.name = 'OpenChoreo';
  item.command = { title: 'Schema Version', command: 'openchoreo.pickSchemaVersion' };
  const update = () => {
    const s = statusText(facts());
    item.text = s.text;
    item.detail = s.detail;
    item.severity = s.severity === 'ok' ? vscode.LanguageStatusSeverity.Information : vscode.LanguageStatusSeverity.Warning;
  };
  context.subscriptions.push(
    item,
    vscode.commands.registerCommand('openchoreo.pickSchemaVersion', async () => {
      const config = vscode.workspace.getConfiguration('openchoreo');
      const current = config.get<string>('schemaVersion', 'auto');
      const picked = await vscode.window.showQuickPick(
        [
          { label: 'auto', description: "The connected control plane's version" },
          { label: '1.3', description: 'OpenChoreo 1.3' },
          { label: '1.4', description: 'OpenChoreo 1.4 (release lines, endpoints)' },
        ].map((o) => ({ ...o, picked: o.label === current, detail: o.label === current ? 'Current' : undefined })),
        { placeHolder: 'Check OpenChoreo YAML against…' },
      );
      if (picked && picked.label !== current) await config.update('schemaVersion', picked.label, vscode.ConfigurationTarget.Workspace);
      update();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('openchoreo') && update()),
  );
  update();
  return update;
}
