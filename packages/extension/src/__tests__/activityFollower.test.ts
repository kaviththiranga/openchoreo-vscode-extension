// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { ActivityFollower, deploymentOutcome, runOutcome } from '../notifications/activityFollower';
import type { ApiClientManager } from '../api/apiClient';
import type { WorkflowRunService } from '../services/workflowRunService';

const settings: Record<string, boolean> = {};
const items: Array<{ text: string; disposed: boolean }> = [];
vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode')>();
  return {
    ...actual,
    StatusBarAlignment: { Left: 1 },
    workspace: { getConfiguration: () => ({ get: (key: string, fallback: unknown) => settings[key] ?? fallback }) },
    window: {
      ...actual.window,
      createStatusBarItem: () => {
        const item = { text: '', disposed: false, show() {}, dispose() { item.disposed = true; } };
        items.push(item);
        return item;
      },
      showInformationMessage: vi.fn(async () => undefined),
      showErrorMessage: vi.fn(async () => undefined),
      showWarningMessage: vi.fn(async () => undefined),
    },
    commands: { ...actual.commands, executeCommand: vi.fn() },
  };
});

const ready = (status: string, reason: string, observedGeneration = 2, generation = 2) => ({
  metadata: { generation },
  status: { conditions: [{ type: 'Ready', status, reason, message: `${reason} message`, observedGeneration }] },
});

describe('outcomes', () => {
  it('reads workflow run phases', () => {
    expect(runOutcome('Succeeded')).toBe('succeeded');
    expect(runOutcome('Cancelled')).toBe('failed');
    expect(runOutcome('Pending')).toBe('running');
  });

  it('reads a ReleaseBinding by its Ready condition, once the controller has seen the change', () => {
    expect(deploymentOutcome(undefined).outcome).toBe('running');
    expect(deploymentOutcome({ status: {} }).outcome).toBe('running');
    expect(deploymentOutcome(ready('True', 'Ready')).outcome).toBe('succeeded');
    expect(deploymentOutcome(ready('True', 'Ready', 1, 2)).outcome).toBe('running');
    expect(deploymentOutcome(ready('False', 'ResourcesProgressing'))).toEqual({ outcome: 'running', reason: 'ResourcesProgressing', message: 'ResourcesProgressing message' });
    expect(deploymentOutcome(ready('False', 'ConnectionsPending')).outcome).toBe('running');
    expect(deploymentOutcome(ready('False', 'RenderingFailed'))).toMatchObject({ outcome: 'failed', reason: 'RenderingFailed' });
    expect(deploymentOutcome(ready('False', 'ReleaseLineNotFound')).outcome).toBe('failed');
  });
});

describe('ActivityFollower', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    items.length = 0;
    for (const k of Object.keys(settings)) delete settings[k];
    vi.mocked(vscode.window.showInformationMessage).mockClear();
    vi.mocked(vscode.window.showErrorMessage).mockClear();
  });
  afterEach(() => vi.useRealTimers());

  const follower = (phases: string[], binding: unknown[] = []) => {
    const runs = { getStatus: vi.fn(async () => ({ status: phases.shift() })) } as unknown as WorkflowRunService;
    const GET = vi.fn(async () => ({ data: binding.shift() }));
    const manager = { getClient: async () => ({ GET }) } as unknown as ApiClientManager;
    return { activity: new ActivityFollower(manager, runs), GET };
  };

  it('follows a build to the end and offers its logs', async () => {
    const { activity } = follower(['Running', 'Succeeded']);
    const done = activity.followBuild({ namespace: 'default', project: 'shop', component: 'api' }, 'api-build-1');
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(items[0].text).toBe('$(check) api built');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('api built (api-build-1).', 'View Logs');
  });

  it('reports a failed build with logs and Copilot', async () => {
    const { activity } = follower(['Failed']);
    await activity.followBuild({ namespace: 'default', component: 'api' }, 'api-build-2');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('The build of api failed (api-build-2).', 'View Logs', 'Troubleshoot with Copilot');
  });

  it('follows a saved ReleaseBinding until it is ready', async () => {
    const { activity, GET } = follower([], [ready('False', 'ResourcesProgressing'), ready('True', 'Ready')]);
    activity.followSaved({
      kind: 'ReleaseBinding',
      metadata: { name: 'api-staging', namespace: 'default' },
      spec: { owner: { projectName: 'shop', componentName: 'api' }, environment: 'staging', releaseName: 'api-2' },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(items[0].text).toBe('$(sync~spin) api: deploying to staging (ResourcesProgressing)');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(GET).toHaveBeenCalledTimes(2);
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith('api is deployed to staging (api-2).', 'View Runtime Logs', 'Show Resources');
  });

  it('says why a deployment is stuck', async () => {
    const { activity } = follower([], [ready('False', 'ResourceApplyFailed')]);
    const done = activity.followDeployment({ namespace: 'default', component: 'api', environment: 'dev', binding: 'api-dev' });
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      'The deployment of api to dev failed: ResourceApplyFailed — ResourceApplyFailed message', 'Open Binding', 'Troubleshoot with Copilot',
    );
  });

  it('stays quiet when notifications are turned off, and a newer follow replaces an older one', async () => {
    settings.builds = false;
    const { activity } = follower(['Succeeded']);
    await activity.followBuild({ namespace: 'default', component: 'api' }, 'r1');
    expect(items).toHaveLength(0);
    const first = activity.status('build:default/api');
    activity.status('build:default/api');
    expect(first.active).toBe(false);
    expect(items[0].disposed).toBe(true);
  });

  it('ignores saves of other kinds', () => {
    const { activity, GET } = follower([]);
    activity.followSaved({ kind: 'Component', metadata: { name: 'api', namespace: 'default' } });
    expect(items).toHaveLength(0);
    expect(GET).not.toHaveBeenCalled();
  });
});
