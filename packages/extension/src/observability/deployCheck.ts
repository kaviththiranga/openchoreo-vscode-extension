// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * A few minutes after a deployment is ready, compare its error rate and p90
 * latency with the half hour before it, and say whether it looks healthy.
 */
import * as vscode from 'vscode';
import { log } from '../logging/logger';
import type { DeploymentTarget } from '../notifications/activityFollower';
import { formatPercent, formatSeconds } from './charts';
import { average, type HttpMetrics, type ObserverClient } from './observerClient';

export const CHECK_AFTER_MS = 5 * 60_000;
const BEFORE_MS = 30 * 60_000;

export interface Health { requests: number; errorRate?: number; p90?: number }

export function health(m: HttpMetrics): Health {
  const requests = average(m.requestCount) ?? 0;
  const failed = average(m.unsuccessfulRequestCount) ?? 0;
  return { requests, errorRate: requests ? failed / requests : undefined, p90: average(m.latencyP90) };
}

/** Whether the new release looks worse: errors up by a point and doubled, or p90 up by half and 50 ms. */
export function compare(before: Health, after: Health): { worse: boolean; summary: string } | undefined {
  if (!after.requests) return undefined;
  const errorsWorse = after.errorRate !== undefined && after.errorRate > (before.errorRate ?? 0) + 0.01 && after.errorRate > 2 * (before.errorRate ?? 0);
  const latencyWorse = after.p90 !== undefined && before.p90 !== undefined && after.p90 > before.p90 * 1.5 && after.p90 - before.p90 > 0.05;
  const was = (now: string, then: string | undefined) => (then && before.requests ? `${now} (was ${then})` : now);
  const summary = [
    `errors ${was(formatPercent(after.errorRate ?? 0), before.errorRate !== undefined ? formatPercent(before.errorRate) : undefined)}`,
    after.p90 !== undefined ? `p90 ${was(formatSeconds(after.p90), before.p90 !== undefined ? formatSeconds(before.p90) : undefined)}` : undefined,
  ].filter(Boolean).join(', ');
  return { worse: errorsWorse || latencyWorse, summary };
}

export function scheduleDeployCheck(observer: Pick<ObserverClient, 'metrics'>, target: DeploymentTarget, readyAt: Date, delay = CHECK_AFTER_MS): ReturnType<typeof setTimeout> | undefined {
  if (!target.component || !target.environment) return undefined;
  if (!vscode.workspace.getConfiguration('openchoreo.notifications').get<boolean>('deploymentHealth', true)) return undefined;
  return setTimeout(async () => {
    const scope = { namespace: target.namespace, project: target.project, component: target.component, environment: target.environment };
    try {
      const [before, after] = await Promise.all([
        observer.metrics(scope, 'http', new Date(readyAt.getTime() - BEFORE_MS), readyAt, '1m'),
        observer.metrics(scope, 'http', readyAt, new Date(readyAt.getTime() + delay), '1m'),
      ]);
      const result = compare(health(before), health(after));
      if (!result) return;
      const METRICS = 'Show Metrics';
      const node = {
        label: target.component, type: 'release-binding', contextValue: 'release-binding', namespace: target.namespace, project: target.project,
        component: target.component, resourceName: target.binding, childrenMode: 'none', extra: { environment: target.environment },
      };
      const text = `${target.component} in ${target.environment}, ${Math.round(delay / 60_000)} min after the deploy: ${result.summary}.`;
      const choice = result.worse ? await vscode.window.showWarningMessage(`${text} Worse than before.`, METRICS) : await vscode.window.showInformationMessage(text, METRICS);
      if (choice === METRICS) void vscode.commands.executeCommand('openchoreo.showMetrics', node);
    } catch (err) {
      log.debug(`Deploy health check skipped: ${String(err)}`);
    }
  }, delay);
}
