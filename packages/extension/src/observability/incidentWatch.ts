// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Watch the namespace's incidents (OpenChoreo 1.4 observer): components with
 * active incidents get a badge in the sidebar, and a new incident shows a
 * message with Ask the SRE Agent and Show Incidents.
 */
import * as vscode from 'vscode';
import { aiFeaturesEnabled, openChat } from '../ai/chatHandoffs';
import { log } from '../logging/logger';
import type { Incident, ObserverClient } from './observerClient';
import { incidentPrompt } from './panels';

const POLL_MS = 2 * 60_000;
const WINDOW_MS = 6 * 60 * 60_000;

export const componentKey = (namespace: string, project: string | undefined, component: string | undefined) => `${namespace}/${project ?? ''}/${component ?? ''}`;

/** Active incidents per component. */
export function countActive(incidents: Incident[], namespace: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const i of incidents) {
    if (i.status === 'resolved' || !i.labels?.componentName) continue;
    const key = componentKey(i.labels.namespaceName ?? namespace, i.labels.projectName, i.labels.componentName);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export class IncidentWatch implements vscode.Disposable {
  private counts = new Map<string, number>();
  private seen: Set<string> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private unsupported = false;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly observer: Pick<ObserverClient, 'incidents'>,
    private readonly namespace: () => string | undefined,
    private readonly active: () => boolean,
  ) {}

  start(): void {
    this.stop();
    this.unsupported = false;
    this.seen = undefined;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), POLL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  count(namespace: string, project: string, component: string): number {
    return this.counts.get(componentKey(namespace, project, component)) ?? 0;
  }

  async poll(): Promise<void> {
    const ns = this.namespace();
    if (!ns || this.unsupported || !this.active() || !vscode.workspace.getConfiguration('openchoreo.notifications').get<boolean>('incidents', true)) return;
    let incidents: Incident[];
    try {
      const end = new Date();
      incidents = await this.observer.incidents({ namespace: ns }, new Date(end.getTime() - WINDOW_MS), end, 200);
    } catch (err) {
      // Before 1.4, or no observer: stop asking until the next login.
      if (/404|No observer|403/.test(String(err))) this.unsupported = true;
      log.debug(`Incident watch: ${String(err)}`);
      return;
    }
    const counts = countActive(incidents, ns);
    const changed = counts.size !== this.counts.size || [...counts].some(([k, v]) => this.counts.get(k) !== v);
    this.counts = counts;
    if (changed) this.changed.fire();
    const fresh = this.seen ? incidents.filter((i) => i.status === 'active' && !this.seen!.has(i.incidentId)) : [];
    this.seen = new Set(incidents.map((i) => i.incidentId));
    for (const i of fresh.slice(0, 3)) void this.notify(i);
  }

  private async notify(i: Incident): Promise<void> {
    const where = [i.labels?.componentName, i.labels?.environmentName && `(${i.labels.environmentName})`].filter(Boolean).join(' ');
    const ASK = 'Ask the SRE Agent';
    const SHOW = 'Show Incidents';
    const choice = await vscode.window.showWarningMessage(`Incident in ${where || i.labels?.namespaceName || 'your namespace'}: ${i.description ?? i.incidentId}`, ...(aiFeaturesEnabled() ? [ASK] : []), SHOW);
    if (choice === ASK) await openChat(incidentPrompt(i));
    if (choice === SHOW) await vscode.commands.executeCommand('openchoreo.incidentActions', i);
  }

  dispose(): void {
    this.stop();
    this.changed.dispose();
  }
}
