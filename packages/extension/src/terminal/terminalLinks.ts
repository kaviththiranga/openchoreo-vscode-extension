// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * OpenChoreo resources in terminal output become links: `kind/name`
 * (`componentrelease/api-20261201-1`, `releasebinding.openchoreo.dev/api-dev
 * configured`) opens the resource, or a workflow run's logs.
 */
import * as vscode from 'vscode';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import { KIND_REGISTRY, type KindSpec } from '../kinds/registry';
import type { ResourceNodeData } from '../treeView/types';

export interface ResourceLink extends vscode.TerminalLink {
  spec: KindSpec;
  name: string;
}

const byWord = new Map<string, KindSpec>();
for (const spec of KIND_REGISTRY) {
  if (!spec.nodeType || spec.parent) continue;
  const word = spec.kind.toLowerCase();
  byWord.set(word, spec);
  byWord.set(word.endsWith('s') ? `${word}es` : `${word}s`, spec);
}
const PATTERN = /\b([a-z]+)(?:\.openchoreo\.dev)?\/([a-z0-9](?:[-a-z0-9.]*[a-z0-9])?)\b/g;

/** The resource references in a line of terminal output. */
export function findResourceLinks(line: string): ResourceLink[] {
  const links: ResourceLink[] = [];
  for (const m of line.matchAll(PATTERN)) {
    const spec = byWord.get(m[1]);
    if (!spec) continue;
    links.push({ startIndex: m.index!, length: m[0].length, tooltip: `Open ${spec.kind} ${m[2]}`, spec, name: m[2] });
  }
  return links;
}

export function registerTerminalLinks(context: vscode.ExtensionContext, authProvider: OccConfigAuthProvider): void {
  context.subscriptions.push(
    vscode.window.registerTerminalLinkProvider({
      provideTerminalLinks: (ctx: vscode.TerminalLinkContext) => findResourceLinks(ctx.line),
      handleTerminalLink: async (terminalLink: vscode.TerminalLink) => {
        const link = terminalLink as ResourceLink;
        const namespace = link.spec.scope === 'namespace' ? (authProvider.getContextInfo()?.namespace ?? 'default') : undefined;
        const node: ResourceNodeData = {
          label: link.name, type: link.spec.nodeType!, contextValue: link.spec.nodeType!, namespace, resourceName: link.name, childrenMode: 'none',
        };
        if (link.spec.kind === 'WorkflowRun') {
          const choice = await vscode.window.showQuickPick(['View Logs', 'Open Resource'], { placeHolder: `Workflow run ${link.name}` });
          if (choice === 'View Logs') return void vscode.commands.executeCommand('openchoreo.viewWorkflowRunLogs', node);
          if (!choice) return;
        }
        await vscode.commands.executeCommand('openchoreo.openResource', node);
      },
    }),
  );
}
