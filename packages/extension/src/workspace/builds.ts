// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The developer's outer loop from the editor: build the commit you're on,
 * and after a push, find the build auto-build started for it and follow it
 * in the status bar through to success or failure.
 */
import * as vscode from 'vscode';
import type { ApiClientManager } from '../api/apiClient';
import { newRunName, type WorkflowRunService } from '../services/workflowRunService';
import { log } from '../logging/logger';
import type { ComponentLink, ComponentLinkService, PushEvent } from './componentLinks';
import type { SourcedComponent } from './componentSources';
import { readPath, writePath } from './repositoryFields';
import type { GitRepository } from '../git/gitApi';
import type { ActivityFollower, ActivityStatus, Outcome } from '../notifications/activityFollower';
import { showActionError } from '../auth/sessionPrompt';

const POLL_MS = 5_000;
const FIND_TIMEOUT_MS = 3 * 60_000;

interface RunItem {
  metadata?: { name?: string; creationTimestamp?: string };
  spec?: { workflow?: { parameters?: Record<string, unknown> } };
  status?: { phase?: string };
}

export { runOutcome } from '../notifications/activityFollower';
export type RunOutcome = Outcome;

/** The run built from `commit`: its commit parameter matches, else the first run created after `since`. */
export function findRunForCommit(
  runs: RunItem[],
  component: Pick<SourcedComponent, 'paths'>,
  commit: string,
  since: number,
): RunItem | undefined {
  const commitPath = component.paths.commit;
  const matches = (run: RunItem) => {
    if (commitPath) {
      const value = readPath(run.spec?.workflow?.parameters, commitPath);
      if (typeof value === 'string' && value && (commit.startsWith(value) || value.startsWith(commit))) return true;
    }
    return false;
  };
  const byCommit = runs.find(matches);
  if (byCommit) return byCommit;
  // Auto-build may record the commit elsewhere; fall back to a run that started after the push.
  return runs
    .filter((r) => Date.parse(r.metadata?.creationTimestamp ?? '') >= since - 10_000)
    .sort((a, b) => Date.parse(a.metadata?.creationTimestamp ?? '') - Date.parse(b.metadata?.creationTimestamp ?? ''))[0];
}

/** Workflow parameters that build `commit` (and `branch`, when the workflow takes one). */
export function parametersForCommit(
  component: Pick<SourcedComponent, 'paths' | 'parameters'>,
  commit: string,
  branch?: string,
): Record<string, unknown> {
  const parameters = structuredClone(component.parameters ?? {});
  if (!component.paths.commit) throw new Error("This component's workflow doesn't take a commit parameter.");
  writePath(parameters, component.paths.commit, commit);
  if (branch && component.paths.branch) writePath(parameters, component.paths.branch, branch);
  return parameters;
}

export class BuildFollower implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly links: ComponentLinkService,
    private readonly apiClientManager: ApiClientManager,
    private readonly runs: WorkflowRunService,
    private readonly activity: ActivityFollower,
  ) {
    this.disposables.push(links.onDidPush((e) => void this.onPush(e)));
  }

  /** Build the HEAD commit of a linked component's repository. */
  async buildHead(link: ComponentLink): Promise<void> {
    const repo = this.links.repositoryFor(link);
    const head = repo?.state.HEAD;
    if (!repo || !head?.commit) {
      vscode.window.showWarningMessage(`No git commit found in ${link.repoRoot.fsPath}.`);
      return;
    }
    const component = link.component;
    if (!component.workflow) {
      vscode.window.showWarningMessage(`${component.name} has no build workflow.`);
      return;
    }
    if (!component.paths.commit) {
      vscode.window.showWarningMessage(
        `The ${component.workflow.name} workflow doesn't mark a commit parameter, so a specific commit can't be built. Use Trigger Build instead.`,
      );
      return;
    }
    if ((head.ahead ?? 0) > 0 || !head.upstream) {
      const PUSH = 'Push and Build';
      const choice = await vscode.window.showWarningMessage(
        `${short(head.commit)} isn't on the remote yet, so the build can't fetch it.`,
        PUSH,
        'Build Anyway',
      );
      if (!choice) return;
      if (choice === PUSH) {
        if (!(await push(repo))) return;
        // The push starts auto-build, which the push listener follows.
        if (component.autoBuild) return;
      }
    }
    if (component.branch && head.name && head.name !== component.branch) {
      const go = await vscode.window.showInformationMessage(
        `${component.name} builds from ${component.branch}; you're on ${head.name}. Build ${short(head.commit)} from ${head.name}?`,
        'Build',
      );
      if (go !== 'Build') return;
    }
    await this.createRun(component, head.commit, head.name);
  }

  private async createRun(component: SourcedComponent, commit: string, branch?: string): Promise<void> {
    try {
      const runName = newRunName(component.name);
      await this.runs.createWorkflowRun(component.namespace, {
        metadata: {
          name: runName,
          namespace: component.namespace,
          labels: { 'openchoreo.dev/project': component.project, 'openchoreo.dev/component': component.name },
        },
        spec: {
          workflow: {
            kind: component.workflow!.kind,
            name: component.workflow!.name,
            parameters: parametersForCommit(component, commit, branch),
          },
        },
      });
      void this.followRun(component, runName, commit);
    } catch (err) {
      showActionError('Build failed to start', err);
    }
  }

  private async onPush(event: PushEvent): Promise<void> {
    if (!vscode.workspace.getConfiguration('openchoreo.builds').get<boolean>('followAfterPush', true)) return;
    const since = Date.now();
    const affected = this.links.links.filter(
      (l) => l.repoRoot.toString() === event.repository.rootUri.toString() && (!l.component.branch || l.component.branch === event.branch),
    );
    const seen = new Set<string>();
    for (const link of affected) {
      const key = `${link.component.namespace}/${link.component.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (link.component.autoBuild) {
        void this.findAndFollow(link.component, event.commit, since);
      } else if (link.component.workflow && link.component.paths.commit) {
        const BUILD = `Build ${link.component.name}`;
        void vscode.window
          .showInformationMessage(`Pushed ${short(event.commit)} to ${event.branch}.`, BUILD)
          .then((choice) => {
            if (choice === BUILD) void this.createRun(link.component, event.commit, event.branch);
          });
      }
    }
  }

  private status(component: SourcedComponent): ActivityStatus {
    return this.activity.status(`build:${component.namespace}/${component.name}`);
  }

  private async findAndFollow(component: SourcedComponent, commit: string, since: number): Promise<void> {
    const status = this.status(component);
    status.show(`$(sync~spin) ${component.name}: waiting for the build of ${short(commit)}`, 'Waiting for auto-build to start');
    const deadline = Date.now() + FIND_TIMEOUT_MS;
    while (Date.now() < deadline && status.active && !this.activity.isDisposed) {
      try {
        const run = findRunForCommit(await this.listRuns(component), component, commit, since);
        const name = run?.metadata?.name;
        if (name) return this.followRun(component, name, commit, status);
      } catch (err) {
        log.error('Looking for the build after a push failed', err);
      }
      await delay(POLL_MS);
    }
    status.dispose();
  }

  private followRun(component: SourcedComponent, runName: string, commit: string, status = this.status(component)): Promise<void> {
    return this.activity.followBuild(
      { namespace: component.namespace, project: component.project, component: component.name },
      runName,
      { building: `${component.name}: building ${short(commit)}`, built: `${component.name} built from ${short(commit)}` },
      status,
    );
  }

  private async listRuns(component: SourcedComponent): Promise<RunItem[]> {
    const client = await this.apiClientManager.getClient();
    if (!client) return [];
    const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/workflowruns', {
      params: {
        path: { namespaceName: component.namespace },
        query: { labelSelector: `openchoreo.dev/project=${component.project},openchoreo.dev/component=${component.name}` },
      },
    });
    return (data?.items ?? []) as RunItem[];
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}

async function push(repo: GitRepository): Promise<boolean> {
  try {
    const head = repo.state.HEAD;
    if (head?.upstream) await repo.push();
    else await repo.push('origin', head?.name, true);
    return true;
  } catch (err) {
    vscode.window.showErrorMessage(`Push failed: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

const short = (commit: string) => commit.slice(0, 7);
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
