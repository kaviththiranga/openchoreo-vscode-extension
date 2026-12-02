// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * What you run in the integrated terminal counts too: after an occ or kubectl
 * command that changes OpenChoreo resources, the sidebar refreshes, and builds
 * and deployments it started are followed like those started from the editor.
 * Needs terminal shell integration (VS Code 1.93+).
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { parseAllDocuments } from 'yaml';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import { log } from '../logging/logger';
import type { ActivityFollower } from '../notifications/activityFollower';

export type ShellAction =
  | { type: 'none' }
  | { type: 'refresh' }
  | { type: 'apply'; files: string[] }
  | { type: 'deploy'; component: string; namespace?: string; project?: string; to?: string; releaseLine?: string }
  | { type: 'build'; component: string; namespace?: string; project?: string };

const MUTATING = /\b(apply|create|delete|patch|edit|replace|deploy|promote|undeploy|scale|run|generate|label|annotate)\b/;

/** Split a command line into words, honouring simple quotes. */
export function words(commandLine: string): string[] {
  return [...commandLine.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

function flag(args: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    for (const n of names) {
      if (args[i] === n) return args[i + 1];
      if (args[i].startsWith(`${n}=`)) return args[i].slice(n.length + 1);
    }
  }
  return undefined;
}

/** What a finished command means for the extension. Only the last command of a `&&` chain is read. */
export function classify(commandLine: string): ShellAction {
  const last = commandLine.split(/&&|;|\|\|/).map((s) => s.trim()).filter(Boolean).pop() ?? '';
  const args = words(last);
  const tool = path.basename(args[0] ?? '');
  if (tool !== 'occ' && tool !== 'kubectl') return { type: 'none' };
  const rest = args.slice(1);
  if (tool === 'kubectl' && !/openchoreo/.test(last) && !(rest[0] === 'apply' || rest[0] === 'create')) return { type: 'none' };
  if (rest[0] === 'apply' || (tool === 'kubectl' && rest[0] === 'create')) {
    const files: string[] = [];
    for (let i = 0; i < rest.length; i++) if ((rest[i] === '-f' || rest[i] === '--filename' || rest[i] === '--file') && rest[i + 1]) files.push(rest[++i]);
    return files.length ? { type: 'apply', files } : { type: 'refresh' };
  }
  const positional = rest.filter((a, i) => !a.startsWith('-') && !(i > 0 && rest[i - 1].startsWith('-') && !rest[i - 1].includes('=')));
  if (tool === 'occ' && positional[0] === 'component' && positional[1] === 'deploy' && positional[2]) {
    return {
      type: 'deploy', component: positional[2], namespace: flag(rest, '-n', '--namespace'), project: flag(rest, '-p', '--project'),
      to: flag(rest, '--to'), releaseLine: flag(rest, '--release-line'),
    };
  }
  if (tool === 'occ' && positional[0] === 'component' && positional[1] === 'workflow' && positional[2] === 'run' && positional[3]) {
    return { type: 'build', component: positional[3], namespace: flag(rest, '-n', '--namespace'), project: flag(rest, '-p', '--project') };
  }
  return MUTATING.test(last) ? { type: 'refresh' } : { type: 'none' };
}

interface Item {
  metadata?: { name?: string; namespace?: string; generation?: number; creationTimestamp?: string; labels?: Record<string, string> };
  spec?: { environment?: string; releaseName?: string; owner?: { projectName?: string; componentName?: string; releaseLine?: string } };
  status?: { conditions?: Array<{ type?: string; observedGeneration?: number }> };
}

/** Bindings a deploy just changed: the target environment's, else those the controller hasn't caught up with. */
export function changedBindings(items: Item[], action: Extract<ShellAction, { type: 'deploy' }>, since: number): Item[] {
  const onLine = (b: Item) => (b.spec?.owner?.releaseLine ?? 'main') === (action.releaseLine ?? 'main');
  const mine = items.filter((b) => b.spec?.owner?.componentName === action.component && onLine(b));
  if (action.to) return mine.filter((b) => b.spec?.environment === action.to);
  return mine.filter((b) => {
    const ready = b.status?.conditions?.find((c) => c.type === 'Ready');
    const created = Date.parse(b.metadata?.creationTimestamp ?? '');
    return (ready?.observedGeneration ?? 0) < (b.metadata?.generation ?? 0) || created >= since - 10_000;
  });
}

export function registerShellIntegration(
  context: vscode.ExtensionContext,
  deps: { activity: ActivityFollower; apiClientManager: ApiClientManager; authProvider: OccConfigAuthProvider; refresh: () => void },
): void {
  // Shell integration events are VS Code 1.93+; older hosts simply don't get this.
  const onEnd = (vscode.window as Partial<typeof vscode.window>).onDidEndTerminalShellExecution;
  if (!onEnd) return;
  context.subscriptions.push(
    onEnd(async (e) => {
      if (!vscode.workspace.getConfiguration('openchoreo.terminal').get<boolean>('followCommands', true)) return;
      if (e.exitCode !== undefined && e.exitCode !== 0) return;
      const action = classify(e.execution.commandLine.value);
      if (action.type === 'none') return;
      const started = Date.now();
      deps.refresh();
      try {
        const namespace = (action.type === 'deploy' || action.type === 'build' ? action.namespace : undefined) ?? deps.authProvider.getContextInfo()?.namespace ?? 'default';
        if (action.type === 'apply') {
          const cwd = e.execution.cwd?.fsPath ?? e.terminal.shellIntegration?.cwd?.fsPath ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '.';
          for (const file of action.files) {
            const full = path.resolve(cwd, file);
            if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) continue;
            for (const doc of parseAllDocuments(fs.readFileSync(full, 'utf8'))) {
              const resource = doc.toJS() as Record<string, unknown> | null;
              if (resource && typeof resource === 'object') {
                const meta = (resource.metadata ?? {}) as { namespace?: string };
                deps.activity.followSaved({ ...resource, metadata: { ...meta, namespace: meta.namespace ?? namespace } });
              }
            }
          }
        }
        const client = await deps.apiClientManager.getClient();
        if (!client) return;
        if (action.type === 'deploy') {
          const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/releasebindings', {
            params: { path: { namespaceName: namespace }, query: { component: action.component } },
          });
          for (const b of changedBindings((data?.items ?? []) as Item[], action, started)) deps.activity.followSaved({ kind: 'ReleaseBinding', ...b, metadata: { ...b.metadata, namespace } });
        }
        if (action.type === 'build') {
          const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/workflowruns', {
            params: { path: { namespaceName: namespace }, query: { labelSelector: `openchoreo.dev/component=${action.component}` } },
          });
          const newest = ((data?.items ?? []) as Item[])
            .filter((r) => Date.parse(r.metadata?.creationTimestamp ?? '') >= started - 60_000)
            .sort((a, b) => Date.parse(b.metadata?.creationTimestamp ?? '') - Date.parse(a.metadata?.creationTimestamp ?? ''))[0];
          if (newest) deps.activity.followSaved({ kind: 'WorkflowRun', ...newest, metadata: { ...newest.metadata, namespace } });
        }
      } catch (err) {
        log.error('Following a terminal command failed', err);
      }
    }),
  );
}
