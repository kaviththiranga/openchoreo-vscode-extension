// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Follow work the developer started from the editor — a build or a deployment —
 * in the status bar, and say when it finishes, with the next useful step:
 * logs after a build, runtime logs or the error after a deployment.
 */
import * as vscode from 'vscode';
import type { ApiClientManager } from '../api/apiClient';
import { log } from '../logging/logger';
import type { WorkflowRunService } from '../services/workflowRunService';
import type { ResourceNodeData } from '../treeView/types';

const POLL_MS = 5_000;
const BUILD_TIMEOUT_MS = 60 * 60_000;
const DEPLOY_TIMEOUT_MS = 15 * 60_000;

export type Outcome = 'succeeded' | 'failed' | 'running';

export function runOutcome(phase: string | undefined): Outcome {
  if (!phase) return 'running';
  if (/^(succeeded|completed|success)$/i.test(phase)) return 'succeeded';
  if (/^(failed|error|cancelled|canceled|aborted)$/i.test(phase)) return 'failed';
  return 'running';
}

interface Condition {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
  observedGeneration?: number;
}

export interface BindingLike {
  metadata?: { generation?: number };
  status?: { conditions?: Condition[] };
}

/**
 * Ready reasons that won't fix themselves: the controller keeps retrying, but
 * the developer has to change something. Every other not-ready reason
 * (progressing, pending connections, …) is still on its way.
 */
const FAILED_REASONS = new Set([
  'ComponentReleaseNotFound', 'EnvironmentNotFound', 'DataPlaneNotFound', 'DataPlaneNotConfigured',
  'ComponentNotFound', 'ProjectNotFound', 'InvalidReleaseConfiguration', 'ReleaseLineNotFound',
  'ReleaseLineNameCollision', 'ReleaseLinePodLabelOverlap', 'ProjectReleaseBindingConflict',
  'RenderingFailed', 'ReleaseOwnershipConflict', 'ReleaseUpdateFailed', 'ResourceApplyFailed',
  'ResourcesDegraded', 'JobFailed',
]);

/** Where a ReleaseBinding is after a change: its Ready condition, once the controller has seen the change. */
export function deploymentOutcome(binding: BindingLike | undefined): { outcome: Outcome; reason?: string; message?: string } {
  const ready = binding?.status?.conditions?.find((c) => c.type === 'Ready');
  if (!ready) return { outcome: 'running' };
  const generation = binding?.metadata?.generation;
  // A Ready condition from before the change says nothing about it.
  if (generation !== undefined && ready.observedGeneration !== undefined && ready.observedGeneration < generation) {
    return { outcome: 'running' };
  }
  if (ready.status === 'True') return { outcome: 'succeeded', reason: ready.reason, message: ready.message };
  if (ready.reason && FAILED_REASONS.has(ready.reason)) return { outcome: 'failed', reason: ready.reason, message: ready.message };
  return { outcome: 'running', reason: ready.reason, message: ready.message };
}

export interface BuildTarget {
  namespace: string;
  project?: string;
  component?: string;
}

export interface DeploymentTarget {
  namespace: string;
  project?: string;
  component?: string;
  environment?: string;
  binding: string;
  releaseName?: string;
}

const setting = (key: 'builds' | 'deployments') =>
  vscode.workspace.getConfiguration('openchoreo.notifications').get<boolean>(key, true);

export class ActivityFollower implements vscode.Disposable {
  private readonly following = new Map<string, ActivityStatus>();
  private disposed = false;

  constructor(
    private readonly apiClientManager: ApiClientManager,
    private readonly runs: WorkflowRunService,
  ) {}

  /** A status bar item for `key`; a newer follow of the same thing replaces the older one. */
  status(key: string): ActivityStatus {
    this.following.get(key)?.dispose();
    const status = new ActivityStatus(() => this.following.get(key) === status && this.following.delete(key));
    this.following.set(key, status);
    return status;
  }

  /** Called when a followed deployment is ready (e.g. to check its health a few minutes later). */
  afterDeploy?: (target: DeploymentTarget, readyAt: Date) => void;

  get isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Follow a workflow run to its end. `what` names it in messages, e.g.
   * "api: building 1a2b3c4"; the default is the run's component or name.
   */
  async followBuild(target: BuildTarget, runName: string, what?: { building: string; built: string }, status?: ActivityStatus): Promise<void> {
    if (!setting('builds')) {
      status?.dispose();
      return;
    }
    const subject = target.component ?? runName;
    const words = what ?? { building: `${subject}: building`, built: `${subject} built` };
    status ??= this.status(`build:${target.namespace}/${subject}`);
    const node = runNode(target, runName);
    const deadline = Date.now() + BUILD_TIMEOUT_MS;
    status.show(`$(sync~spin) ${words.building}`, `Workflow run ${runName}. Click for logs.`, logsCommand(node));
    while (Date.now() < deadline && status.active && !this.disposed) {
      let phase: string | undefined;
      try {
        phase = (await this.runs.getStatus(target.namespace, runName))?.status;
      } catch (err) {
        log.error(`Reading build ${runName} failed`, err);
      }
      const outcome = runOutcome(phase);
      if (outcome === 'succeeded') {
        status.finish(`$(check) ${words.built}`);
        const LOGS = 'View Logs';
        const choice = await vscode.window.showInformationMessage(`${words.built} (${runName}).`, LOGS);
        if (choice === LOGS) void vscode.commands.executeCommand('openchoreo.viewWorkflowRunLogs', node);
        return;
      }
      if (outcome === 'failed') {
        const verb = phase?.toLowerCase() ?? 'failed';
        status.finish(`$(error) ${subject}: build ${verb}`);
        const LOGS = 'View Logs';
        const ASK = 'Troubleshoot with Copilot';
        const choice = await vscode.window.showErrorMessage(`The build of ${subject} ${verb} (${runName}).`, LOGS, ASK);
        if (choice === LOGS) void vscode.commands.executeCommand('openchoreo.viewWorkflowRunLogs', node);
        if (choice === ASK) void vscode.commands.executeCommand('openchoreo.troubleshootWithCopilot', { ...node, statusPhase: phase });
        return;
      }
      if (phase) status.show(`$(sync~spin) ${words.building} (${phase})`, `Workflow run ${runName}. Click for logs.`, logsCommand(node));
      await delay(POLL_MS);
    }
    status.dispose();
  }

  /** Follow a ReleaseBinding after a change until it is ready or stuck. */
  async followDeployment(target: DeploymentTarget): Promise<void> {
    if (!setting('deployments')) return;
    const subject = target.component ?? target.binding;
    const where = target.environment ? ` to ${target.environment}` : '';
    const status = this.status(`deploy:${target.namespace}/${target.binding}`);
    const node = bindingNode(target);
    const open = { title: 'Open', command: 'openchoreo.openResource', arguments: [node] };
    const started = Date.now();
    const deadline = started + DEPLOY_TIMEOUT_MS;
    status.show(`$(sync~spin) ${subject}: deploying${where}`, `ReleaseBinding ${target.binding}`, open);
    while (Date.now() < deadline && status.active && !this.disposed) {
      // Give the controller a moment: right after the save, Ready still describes the old release.
      await delay(POLL_MS);
      let binding: (BindingLike & { metadata?: { generation?: number } }) | undefined;
      try {
        binding = await this.getBinding(target);
      } catch (err) {
        log.error(`Reading ReleaseBinding ${target.binding} failed`, err);
        continue;
      }
      const result = deploymentOutcome(binding);
      // Without a generation to compare, trust only conditions from after the first poll.
      if (binding?.metadata?.generation === undefined && Date.now() - started < 2 * POLL_MS) continue;
      if (result.outcome === 'succeeded') {
        const release = target.releaseName ? ` (${target.releaseName})` : '';
        status.finish(`$(check) ${subject}: deployed${where}`);
        this.afterDeploy?.(target, new Date());
        const LOGS = 'Follow Logs';
        const RESOURCES = 'Show Resources';
        const choice = await vscode.window.showInformationMessage(`${subject} is deployed${where}${release}.`, LOGS, RESOURCES);
        if (choice === LOGS) void vscode.commands.executeCommand('openchoreo.followRuntimeLogs', node);
        if (choice === RESOURCES) void vscode.commands.executeCommand('openchoreo.showRendered', node);
        return;
      }
      if (result.outcome === 'failed') {
        status.finish(`$(error) ${subject}: deployment${where} failed`);
        const OPEN = 'Open Binding';
        const ASK = 'Troubleshoot with Copilot';
        const choice = await vscode.window.showErrorMessage(
          `The deployment of ${subject}${where} failed: ${result.reason}${result.message ? ` — ${result.message}` : ''}`,
          OPEN,
          ASK,
        );
        if (choice === OPEN) void vscode.commands.executeCommand('openchoreo.openResource', node);
        if (choice === ASK) void vscode.commands.executeCommand('openchoreo.troubleshootWithCopilot', node);
        return;
      }
      if (result.reason) status.show(`$(sync~spin) ${subject}: deploying${where} (${result.reason})`, result.message ?? `ReleaseBinding ${target.binding}`, open);
    }
    if (status.active && !this.disposed) {
      status.finish(`$(watch) ${subject}: still deploying${where}`);
      void vscode.window.showWarningMessage(`${subject} is not ready${where} after ${DEPLOY_TIMEOUT_MS / 60_000} minutes. Check the binding's status.`);
    }
  }

  private async getBinding(target: DeploymentTarget): Promise<BindingLike | undefined> {
    const client = await this.apiClientManager.getClient();
    if (!client) return undefined;
    const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/releasebindings/{releaseBindingName}', {
      params: { path: { namespaceName: target.namespace, releaseBindingName: target.binding } },
    });
    return data as BindingLike | undefined;
  }

  /** Start following whatever a save in the editor created or changed. */
  followSaved(resource: Record<string, unknown>): void {
    const meta = (resource.metadata ?? {}) as { name?: string; namespace?: string; labels?: Record<string, string> };
    const spec = (resource.spec ?? {}) as { environment?: string; releaseName?: string; owner?: { projectName?: string; componentName?: string } };
    if (!meta.name || !meta.namespace) return;
    if (resource.kind === 'ReleaseBinding') {
      void this.followDeployment({
        namespace: meta.namespace,
        project: spec.owner?.projectName,
        component: spec.owner?.componentName,
        environment: spec.environment,
        binding: meta.name,
        releaseName: spec.releaseName,
      });
    } else if (resource.kind === 'WorkflowRun') {
      void this.followBuild(
        { namespace: meta.namespace, project: meta.labels?.['openchoreo.dev/project'], component: meta.labels?.['openchoreo.dev/component'] },
        meta.name,
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    this.following.forEach((status) => status.dispose());
  }
}

export class ActivityStatus implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 98);
  active = true;

  constructor(private readonly onDispose: () => void) {
    this.item.name = 'OpenChoreo Activity';
  }

  show(text: string, tooltip: string, command?: vscode.Command): void {
    this.item.text = text;
    this.item.tooltip = tooltip;
    this.item.command = command;
    this.item.show();
  }

  /** Show the result for a minute, then go away. */
  finish(text: string): void {
    this.item.text = text;
    this.active = false;
    setTimeout(() => this.dispose(), 60_000);
  }

  dispose(): void {
    this.active = false;
    this.item.dispose();
    this.onDispose();
  }
}

export function runNode(target: BuildTarget, runName: string): ResourceNodeData {
  return {
    label: runName,
    type: 'workflow-run',
    contextValue: 'workflow-run',
    namespace: target.namespace,
    project: target.project,
    component: target.component,
    resourceName: runName,
    childrenMode: 'none',
  };
}

function bindingNode(target: DeploymentTarget): ResourceNodeData {
  return {
    label: target.binding,
    type: 'release-binding',
    contextValue: 'release-binding',
    namespace: target.namespace,
    project: target.project,
    component: target.component,
    resourceName: target.binding,
    childrenMode: 'none',
    extra: { ...(target.environment ? { environment: target.environment } : {}), ...(target.releaseName ? { releaseName: target.releaseName } : {}) },
  };
}

const logsCommand = (node: ResourceNodeData): vscode.Command => ({ title: 'View Logs', command: 'openchoreo.viewWorkflowRunLogs', arguments: [node] });
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
