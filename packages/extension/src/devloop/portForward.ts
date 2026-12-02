// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Open Locally: reach a deployed component that isn't public. Finds the
 * Service its binding rendered on the data plane, runs `kubectl port-forward`
 * to it, and opens the forwarded port through VS Code (so it also works in
 * Remote and Codespaces). Needs kubectl access to the data plane.
 */
import { spawn, type ChildProcess } from 'child_process';
import * as vscode from 'vscode';
import type { ReleaseResourceTree } from '../services/releaseBindingService';
import type { ResourceNodeData } from '../treeView/types';

export interface ServicePort {
  namespace: string;
  service: string;
  port: number;
  portName?: string;
}

/** The Services a binding rendered on the data plane, one entry per port. */
export function servicePorts(releases: ReleaseResourceTree[]): ServicePort[] {
  const out: ServicePort[] = [];
  for (const release of releases) {
    if (release.targetPlane !== 'dataplane') continue;
    for (const node of release.nodes) {
      const o = node.object as { kind?: string; metadata?: { name?: string; namespace?: string }; spec?: { ports?: Array<{ port?: number; name?: string }> } };
      if (o?.kind !== 'Service' || !o.metadata?.name || !o.metadata.namespace) continue;
      for (const p of o.spec?.ports ?? []) {
        if (typeof p.port === 'number') out.push({ namespace: o.metadata.namespace, service: o.metadata.name, port: p.port, ...(p.name ? { portName: p.name } : {}) });
      }
    }
  }
  return out;
}

/** The local port from kubectl's "Forwarding from 127.0.0.1:54321 -> 8080". */
export function forwardedPort(output: string): number | undefined {
  const m = /Forwarding from (?:127\.0\.0\.1|\[::1\]|localhost):(\d+)/.exec(output);
  return m ? Number(m[1]) : undefined;
}

export function kubectlArgs(target: ServicePort, context?: string): string[] {
  return [...(context ? ['--context', context] : []), 'port-forward', '-n', target.namespace, `svc/${target.service}`, `:${target.port}`];
}

interface Forward {
  process: ChildProcess;
  item: vscode.StatusBarItem;
  label: string;
}

export function registerPortForward(
  context: vscode.ExtensionContext,
  deps: {
    resolveNode: (arg: unknown) => ResourceNodeData | undefined;
    tree: (namespace: string, binding: string) => Promise<{ renderedReleases: ReleaseResourceTree[] } | null>;
    bindings: (namespace: string, component: string) => Promise<Array<{ name: string; environment: string }>>;
  },
): void {
  const forwards = new Map<string, Forward>();
  const stop = (key: string) => {
    const f = forwards.get(key);
    if (!f) return;
    forwards.delete(key);
    f.item.dispose();
    f.process.kill();
  };
  context.subscriptions.push(
    { dispose: () => [...forwards.keys()].forEach(stop) },
    vscode.commands.registerCommand('openchoreo.stopPortForward', async (key?: string) => {
      const keys = key ? [key] : forwards.size <= 1 ? [...forwards.keys()]
        : ((await vscode.window.showQuickPick([...forwards].map(([k, f]) => ({ label: f.label, k })), { canPickMany: true, placeHolder: 'Stop which forwards?' })) ?? []).map((p) => p.k);
      keys.forEach(stop);
    }),
    vscode.commands.registerCommand('openchoreo.openLocally', async (arg: unknown) => {
      const node = deps.resolveNode(arg);
      if (!node?.namespace) return;
      let binding = node.type === 'release-binding' ? node.resourceName : undefined;
      if (!binding && node.component) {
        const list = await deps.bindings(node.namespace, node.component);
        if (!list.length) return void vscode.window.showInformationMessage(`${node.component} isn't deployed anywhere yet.`);
        binding = list.length === 1 ? list[0].name
          : (await vscode.window.showQuickPick(list.map((b) => ({ label: b.environment, description: b.name, name: b.name })), { placeHolder: 'Which environment?' }))?.name;
      }
      if (!binding) return;
      const tree = await deps.tree(node.namespace, binding);
      const ports = servicePorts(tree?.renderedReleases ?? []);
      if (!ports.length) return void vscode.window.showInformationMessage(`${binding} has no Service on the data plane to forward to.`);
      const target = ports.length === 1 ? ports[0]
        : (await vscode.window.showQuickPick(ports.map((p) => ({ label: `${p.service}:${p.port}`, description: p.portName, p })), { placeHolder: 'Which port?' }))?.p;
      if (!target) return;
      const key = `${target.namespace}/${target.service}:${target.port}`;
      stop(key);
      const kubeContext = vscode.workspace.getConfiguration('openchoreo.dataPlane').get<string>('kubeContext', '') || undefined;
      const child = spawn('kubectl', kubectlArgs(target, kubeContext));
      let output = '';
      const local = await new Promise<number | undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), 20_000);
        const read = (chunk: Buffer) => {
          output += String(chunk);
          const port = forwardedPort(output);
          if (port) { clearTimeout(timer); resolve(port); }
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.on('error', (err) => { output += err.message; clearTimeout(timer); resolve(undefined); });
        child.on('exit', () => { clearTimeout(timer); resolve(undefined); });
      });
      if (!local) {
        child.kill();
        const reason = output.trim().split('\n').pop() || 'kubectl gave no forwarding port';
        return void vscode.window.showErrorMessage(`Port forward to ${target.service}:${target.port} failed: ${reason}. It needs kubectl access to the data plane (openchoreo.dataPlane.kubeContext picks the context).`);
      }
      const label = `${node.component ?? target.service} → localhost:${local}`;
      const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 96);
      item.text = `$(plug) ${label}`;
      item.tooltip = `kubectl port-forward to ${target.service}:${target.port} in ${target.namespace}. Click to stop.`;
      item.command = { title: 'Stop', command: 'openchoreo.stopPortForward', arguments: [key] };
      item.show();
      forwards.set(key, { process: child, item, label });
      child.on('exit', () => forwards.get(key)?.process === child && stop(key));
      const external = await vscode.env.asExternalUri(vscode.Uri.parse(`http://localhost:${local}`));
      const OPEN = 'Open in Browser';
      const COPY = 'Copy URL';
      const choice = await vscode.window.showInformationMessage(`${node.component ?? target.service} is forwarded to ${external.toString(true)}.`, OPEN, COPY);
      if (choice === OPEN) void vscode.env.openExternal(external);
      if (choice === COPY) void vscode.env.clipboard.writeText(external.toString(true));
    }),
  );
}
