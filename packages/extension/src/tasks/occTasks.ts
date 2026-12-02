// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * occ as VS Code tasks: Run Task lists generating releases and promoting in
 * the GitOps repository, building and deploying linked components, and
 * applying the current file. They work in tasks.json too
 * (`{"type": "openchoreo", "action": "promote", "environment": "staging"}`).
 * Generate errors show in the Problems panel on the component's file.
 */
import * as vscode from 'vscode';
import { occTerminalEnv } from '../cli/cliPath';
import { generateInRepository, type GenerateRequest } from '../gitops/generate';
import type { GitOpsRepoIndex } from '../gitops/repoIndex';
import type { ComponentLinkService } from '../workspace/componentLinks';

export const TASK_TYPE = 'openchoreo';

export interface OccTaskDefinition extends vscode.TaskDefinition {
  type: typeof TASK_TYPE;
  action: 'generate-releases' | 'promote' | 'build' | 'deploy' | 'apply';
  namespace?: string;
  project?: string;
  component?: string;
  environment?: string;
  file?: string;
}

/** Arguments of the occ command a terminal task runs (generate and promote run in-process instead). */
export function occArgs(d: OccTaskDefinition): string[] {
  const scope = [...(d.namespace ? ['--namespace', d.namespace] : []), ...(d.project ? ['--project', d.project] : [])];
  switch (d.action) {
    case 'build':
      if (!d.component) throw new Error('A build task needs "component".');
      return ['component', 'workflow', 'run', d.component, ...scope];
    case 'deploy':
      if (!d.component) throw new Error('A deploy task needs "component".');
      return ['component', 'deploy', d.component, ...scope, ...(d.environment ? ['--to', d.environment] : [])];
    case 'apply':
      return ['apply', '-f', d.file ?? '${file}'];
    default:
      throw new Error(`${d.action} runs in the GitOps repository, not as an occ command.`);
  }
}

export function taskLabel(d: OccTaskDefinition): string {
  const what = d.component ? ` ${d.component}` : d.project ? ` project ${d.project}` : '';
  switch (d.action) {
    case 'generate-releases': return `generate releases${what || ' (all components)'}`;
    case 'promote': return `promote${what} to ${d.environment ?? '?'}`;
    case 'build': return `build${what}`;
    case 'deploy': return `deploy${what}${d.environment ? ` to ${d.environment}` : ''}`;
    case 'apply': return 'apply current file';
  }
}

/** The component an occ generate error is about ("… component shop/api: …"). */
export function errorComponent(line: string): { project: string; component: string } | undefined {
  const m = /component\s+([a-z0-9-]+)\/([a-z0-9-]+)/i.exec(line);
  return m ? { project: m[1], component: m[2] } : undefined;
}

export class OccTaskProvider implements vscode.TaskProvider {
  private readonly diagnostics = vscode.languages.createDiagnosticCollection('openchoreo-tasks');

  constructor(
    private readonly deps: { repoIndex: GitOpsRepoIndex; links?: ComponentLinkService; resolveBinary: () => string },
  ) {}

  async provideTasks(): Promise<vscode.Task[]> {
    const defs: OccTaskDefinition[] = [];
    await this.deps.repoIndex.whenReady();
    if (this.deps.repoIndex.hasRepository) {
      defs.push({ type: TASK_TYPE, action: 'generate-releases' });
      const environments = [...new Set(this.deps.repoIndex.entries().filter((e) => e.kind === 'Environment').map((e) => e.name))].sort();
      for (const environment of environments) defs.push({ type: TASK_TYPE, action: 'promote', environment });
    }
    const seen = new Set<string>();
    for (const link of this.deps.links?.links ?? []) {
      const c = link.component;
      const key = `${c.namespace}/${c.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (c.workflow) defs.push({ type: TASK_TYPE, action: 'build', namespace: c.namespace, project: c.project, component: c.name });
      defs.push({ type: TASK_TYPE, action: 'deploy', namespace: c.namespace, project: c.project, component: c.name });
    }
    defs.push({ type: TASK_TYPE, action: 'apply' });
    return defs.map((d) => this.task(d));
  }

  resolveTask(task: vscode.Task): vscode.Task | undefined {
    const d = task.definition as OccTaskDefinition;
    return d.type === TASK_TYPE && d.action ? this.task(d, task.scope) : undefined;
  }

  private task(d: OccTaskDefinition, scope: vscode.TaskScope | vscode.WorkspaceFolder = vscode.TaskScope.Workspace): vscode.Task {
    const label = taskLabel(d);
    if (d.action === 'generate-releases' || d.action === 'promote') {
      const task = new vscode.Task(d, scope, label, 'openchoreo', new vscode.CustomExecution(async () => this.inRepository(d)));
      task.presentationOptions = { reveal: vscode.TaskRevealKind.Always };
      return task;
    }
    const execution = new vscode.ShellExecution(this.deps.resolveBinary(), occArgs(d), { env: occTerminalEnv() as Record<string, string> });
    return new vscode.Task(d, scope, label, 'openchoreo', execution);
  }

  /** Generate or promote in the repository, with the output in the task terminal and errors in Problems. */
  private inRepository(d: OccTaskDefinition): vscode.Pseudoterminal {
    const write = new vscode.EventEmitter<string>();
    const close = new vscode.EventEmitter<number>();
    const out = (text: string) => write.fire(text.replace(/\r?\n/g, '\r\n'));
    return {
      onDidWrite: write.event,
      onDidClose: close.event,
      open: () => {
        const req: GenerateRequest & { environment?: string } = { namespace: d.namespace, project: d.project, component: d.component, ...(d.action === 'promote' ? { environment: d.environment ?? '' } : {}) };
        if (d.action === 'promote' && !d.environment) {
          out('A promote task needs "environment".\n');
          close.fire(1);
          return;
        }
        generateInRepository(this.deps, req as never, out)
          .then(({ result, command }) => {
            out(`\n${command}: ${result.generated.length} written${result.unchanged?.length ? `, ${result.unchanged.length} unchanged` : ''}, ${result.errors.length} errors.\n`);
            this.report(result.errors);
            close.fire(result.errors.length ? 1 : 0);
          })
          .catch((err) => {
            out(`${err instanceof Error ? err.message : String(err)}\n`);
            close.fire(1);
          });
      },
      close: () => undefined,
    };
  }

  private report(errors: string[]): void {
    this.diagnostics.clear();
    const byFile = new Map<string, { uri: vscode.Uri; list: vscode.Diagnostic[] }>();
    for (const line of errors) {
      const target = errorComponent(line);
      const entry = target && this.deps.repoIndex.find('Component', target.component)[0];
      if (!entry) continue;
      const d = new vscode.Diagnostic(new vscode.Range(entry.line, 0, entry.line, 200), line.replace(/^Error\s*/, ''), vscode.DiagnosticSeverity.Error);
      d.source = 'occ';
      const key = entry.uri.toString();
      if (!byFile.has(key)) byFile.set(key, { uri: entry.uri, list: [] });
      byFile.get(key)!.list.push(d);
    }
    for (const { uri, list } of byFile.values()) this.diagnostics.set(uri, list);
  }
}

export function registerOccTasks(context: vscode.ExtensionContext, deps: ConstructorParameters<typeof OccTaskProvider>[0]): void {
  context.subscriptions.push(vscode.tasks.registerTaskProvider(TASK_TYPE, new OccTaskProvider(deps)));
}
