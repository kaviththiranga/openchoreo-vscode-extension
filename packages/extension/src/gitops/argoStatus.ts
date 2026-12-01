// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Argo CD's view of the OpenChoreo resources it deploys: each Application's
 * sync and health, and the sync status of every OpenChoreo resource in it.
 * Read from the Argo CD API when a server is configured, else with kubectl
 * from the Application resources on the cluster.
 */
import { execFile } from 'child_process';
import * as vscode from 'vscode';

export interface ArgoResource {
  kind: string;
  name: string;
  namespace?: string;
  status?: string;
  health?: string;
}

export interface ArgoApp {
  name: string;
  namespace: string;
  project?: string;
  sync: string;
  health: string;
  revision?: string;
  repoURL?: string;
  path?: string;
  targetRevision?: string;
  /** The last sync operation, when it didn't succeed for the revision Argo CD has now. */
  failedSync?: { phase: string; message?: string; finishedAt?: string };
  lastSyncedAt?: string;
  /** OpenChoreo resources the Application manages. */
  resources: ArgoResource[];
}

interface RawApp {
  metadata?: { name?: string; namespace?: string };
  spec?: { project?: string; source?: RawSource; sources?: RawSource[] };
  status?: {
    sync?: { status?: string; revision?: string; revisions?: string[] };
    health?: { status?: string };
    operationState?: { phase?: string; message?: string; finishedAt?: string; syncResult?: { revision?: string }; operation?: { sync?: { revision?: string } } };
    reconciledAt?: string;
    resources?: Array<{ group?: string; kind?: string; name?: string; namespace?: string; status?: string; health?: { status?: string } }>;
  };
}

interface RawSource {
  repoURL?: string;
  path?: string;
  targetRevision?: string;
}

/** Applications from `kubectl get applications -o json` or the API's list, in one shape. */
export function parseApplications(list: unknown): ArgoApp[] {
  const items = ((list as { items?: RawApp[] } | undefined)?.items ?? []).filter((a) => a?.metadata?.name);
  return items.map((a) => {
    const status = a.status ?? {};
    const source = a.spec?.source ?? a.spec?.sources?.[0];
    const revision = status.sync?.revision ?? status.sync?.revisions?.[0];
    const op = status.operationState;
    const opRevision = op?.syncResult?.revision ?? op?.operation?.sync?.revision;
    const failed = op?.phase && /^(Failed|Error)$/.test(op.phase) && (!opRevision || !revision || opRevision === revision);
    return {
      name: a.metadata!.name!,
      namespace: a.metadata?.namespace ?? 'argocd',
      project: a.spec?.project,
      sync: status.sync?.status ?? 'Unknown',
      health: status.health?.status ?? 'Unknown',
      revision,
      repoURL: source?.repoURL,
      path: source?.path,
      targetRevision: source?.targetRevision,
      ...(failed ? { failedSync: { phase: op!.phase!, message: op!.message, finishedAt: op!.finishedAt } } : {}),
      lastSyncedAt: op?.phase === 'Succeeded' ? op.finishedAt : undefined,
      resources: (status.resources ?? [])
        .filter((r) => r.group === 'openchoreo.dev' && r.kind && r.name)
        .map((r) => ({ kind: r.kind!, name: r.name!, namespace: r.namespace || undefined, status: r.status, health: r.health?.status })),
    };
  });
}

/** The Application that manages a resource, and how Argo CD sees that resource. */
export function findManaging(apps: ArgoApp[], kind: string, name: string, namespace?: string): { app: ArgoApp; resource: ArgoResource } | undefined {
  for (const app of apps) {
    const resource = app.resources.find((r) => r.kind === kind && r.name === name && (!namespace || !r.namespace || r.namespace === namespace));
    if (resource) return { app, resource };
  }
  return undefined;
}

export function appSummary(app: ArgoApp): string {
  return [app.sync, app.health, app.revision?.slice(0, 7), app.failedSync ? `last sync ${app.failedSync.phase.toLowerCase()}` : undefined]
    .filter(Boolean)
    .join(' · ');
}

export function appTooltip(app: ArgoApp): string {
  return [
    `Argo CD Application ${app.namespace}/${app.name}${app.project ? ` (project ${app.project})` : ''}`,
    `Sync: ${app.sync}${app.revision ? ` at ${app.revision.slice(0, 7)}` : ''}`,
    `Health: ${app.health}`,
    app.repoURL ? `Source: ${app.repoURL}${app.path ? ` / ${app.path}` : ''}${app.targetRevision ? ` @ ${app.targetRevision}` : ''}` : undefined,
    app.lastSyncedAt ? `Last synced: ${new Date(app.lastSyncedAt).toLocaleString()}` : undefined,
    app.failedSync ? `Last sync ${app.failedSync.phase}: ${app.failedSync.message ?? ''}` : undefined,
  ]
    .filter(Boolean)
    .join('\n');
}

/** An icon and color for an Application or one of its resources. */
export function stateIcon(sync: string | undefined, health?: string, failed?: boolean): [string, string | undefined] {
  if (failed || health === 'Degraded' || health === 'Missing') return ['error', 'list.errorForeground'];
  if (sync === 'OutOfSync') return ['sync', 'list.warningForeground'];
  if (health === 'Progressing') return ['loading~spin', undefined];
  if (sync === 'Synced') return ['pass', 'testing.iconPassed'];
  return ['question', undefined];
}

const config = () => vscode.workspace.getConfiguration('openchoreo.gitops.argocd');
const TOKEN_KEY = 'openchoreo.argocd.token';

/** Reads Applications and starts syncs, through the API or kubectl. */
export class ArgoCdClient {
  constructor(
    private readonly secrets: vscode.SecretStorage,
    private readonly run: (cmd: string, args: string[]) => Promise<string> = execText,
  ) {}

  get server(): string | undefined {
    const url = config().get<string>('server')?.trim();
    return url ? url.replace(/\/+$/, '') : undefined;
  }

  enabled(): boolean {
    return config().get<boolean>('enabled', true);
  }

  async setToken(token: string | undefined): Promise<void> {
    if (token) await this.secrets.store(TOKEN_KEY, token);
    else await this.secrets.delete(TOKEN_KEY);
  }

  private kubectlArgs(): string[] {
    const ctx = config().get<string>('kubeContext')?.trim();
    return ctx ? ['--context', ctx] : [];
  }

  async list(): Promise<ArgoApp[]> {
    if (this.server) {
      return parseApplications(await this.api('GET', '/api/v1/applications'));
    }
    const out = await this.run('kubectl', [...this.kubectlArgs(), 'get', 'applications.argoproj.io', '--all-namespaces', '-o', 'json']);
    return parseApplications(JSON.parse(out));
  }

  async sync(app: ArgoApp): Promise<void> {
    if (this.server) {
      await this.api('POST', `/api/v1/applications/${encodeURIComponent(app.name)}/sync?appNamespace=${encodeURIComponent(app.namespace)}`, {});
      return;
    }
    // What `argocd app sync` does without the CLI: ask the controller for a sync operation.
    await this.run('kubectl', [
      ...this.kubectlArgs(), '-n', app.namespace, 'patch', 'applications.argoproj.io', app.name,
      '--type', 'merge', '-p', JSON.stringify({ operation: { initiatedBy: { username: 'openchoreo-vscode' }, sync: {} } }),
    ]);
  }

  /** The Application's page in the Argo CD UI, when the server is known. */
  webUrl(app: ArgoApp): string | undefined {
    return this.server ? `${this.server}/applications/${encodeURIComponent(app.namespace)}/${encodeURIComponent(app.name)}` : undefined;
  }

  private async api(method: string, path: string, body?: unknown): Promise<unknown> {
    const token = await this.secrets.get(TOKEN_KEY);
    const res = await fetch(`${this.server}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const hint = res.status === 401 || res.status === 403 ? ' Set a token with "OpenChoreo: Set Argo CD Token".' : '';
      throw new Error(`Argo CD answered ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}.${hint}`);
    }
    return res.json();
  }
}

function execText(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 20_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split('\n')[0]));
      else resolve(stdout);
    });
  });
}
