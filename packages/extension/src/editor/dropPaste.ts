// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Get YAML from what you already have:
 * - drop a source folder (or a file in it) into a YAML editor: Component and
 *   Workload documents for it, from the same detection as Scaffold Component;
 * - paste a `docker run` command or a Kubernetes Deployment: a Workload.
 */
import * as path from 'path';
import * as vscode from 'vscode';
import { parseAllDocuments, stringify } from 'yaml';
import { analyzeWorkspace } from '../scaffolder';
import { renderComponentYaml } from '../scaffolder/renderers/component';
import { renderWorkloadYaml } from '../scaffolder/renderers/workload';
import { folderSource } from '../scaffolder/source';

export interface WorkloadParts {
  name: string;
  image: string;
  env: Array<{ key: string; value: string }>;
  ports: number[];
  command?: string[];
  args?: string[];
}

/** Options of `docker run` that take a value (so the value isn't the image). */
const VALUE_OPTIONS = new Set([
  '-p', '--publish', '-e', '--env', '--name', '-v', '--volume', '--network', '--net', '-w', '--workdir', '--entrypoint', '--env-file',
  '-u', '--user', '--restart', '-m', '--memory', '--cpus', '-l', '--label', '--mount', '--platform', '-h', '--hostname', '--add-host',
]);

const tokens = (s: string) => [...s.replace(/\\\r?\n/g, ' ').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'app';
const imageName = (image: string) => slug(image.replace(/[@:][^/]*$/, '').split('/').pop() ?? 'app');

/** A `docker run …` command as Workload parts, or undefined if it isn't one. */
export function parseDockerRun(command: string): WorkloadParts | undefined {
  const args = tokens(command.trim());
  const run = args.findIndex((a, i) => a === 'run' && (args[i - 1] === 'docker' || args[i - 1] === 'podman' || args[i - 1] === 'container'));
  if (run < 0) return undefined;
  const parts: WorkloadParts = { name: '', image: '', env: [], ports: [] };
  let i = run + 1;
  let entrypoint: string | undefined;
  for (; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) break;
    const [opt, inline] = a.includes('=') && a.startsWith('--') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const value = inline ?? (VALUE_OPTIONS.has(opt) ? args[++i] : undefined);
    if ((opt === '-p' || opt === '--publish') && value) {
      const port = Number(value.split(':').pop()?.split('/')[0]);
      if (Number.isInteger(port) && port > 0) parts.ports.push(port);
    } else if ((opt === '-e' || opt === '--env') && value) {
      const eq = value.indexOf('=');
      parts.env.push(eq > 0 ? { key: value.slice(0, eq), value: value.slice(eq + 1) } : { key: value, value: '' });
    } else if (opt === '--name' && value) {
      parts.name = slug(value);
    } else if (opt === '--entrypoint' && value) {
      entrypoint = value;
    }
  }
  if (!args[i]) return undefined;
  parts.image = args[i];
  parts.name ||= imageName(parts.image);
  const rest = args.slice(i + 1);
  if (entrypoint) parts.command = [entrypoint];
  if (rest.length) parts.args = rest;
  return parts;
}

interface K8sContainer {
  image?: string;
  command?: string[];
  args?: string[];
  env?: Array<{ name?: string; value?: string }>;
  ports?: Array<{ containerPort?: number }>;
}

/** A Kubernetes Deployment (or StatefulSet, Pod, …) as Workload parts. */
export function parseKubernetesWorkload(text: string): WorkloadParts | undefined {
  if (!/^\s*kind:\s*(Deployment|StatefulSet|DaemonSet|Pod|Job|CronJob)\b/m.test(text) || /openchoreo\.dev\//.test(text)) return undefined;
  for (const doc of parseAllDocuments(text)) {
    const o = doc.toJS() as { kind?: string; metadata?: { name?: string }; spec?: Record<string, unknown> } | null;
    if (!o?.kind) continue;
    const podSpec = (o.kind === 'Pod' ? o.spec
      : o.kind === 'CronJob' ? ((o.spec?.jobTemplate as { spec?: { template?: { spec?: unknown } } })?.spec?.template?.spec)
      : (o.spec?.template as { spec?: unknown } | undefined)?.spec) as { containers?: K8sContainer[] } | undefined;
    const c = podSpec?.containers?.[0];
    if (!c?.image) continue;
    return {
      name: slug(o.metadata?.name ?? imageName(c.image)),
      image: c.image,
      env: (c.env ?? []).filter((e) => e.name && e.value !== undefined).map((e) => ({ key: e.name!, value: String(e.value) })),
      ports: (c.ports ?? []).map((p) => p.containerPort).filter((p): p is number => typeof p === 'number'),
      ...(c.command ? { command: c.command } : {}),
      ...(c.args ? { args: c.args } : {}),
    };
  }
  return undefined;
}

/** Workload YAML for the parts: an image-based component's runtime contract. */
export function workloadYaml(parts: WorkloadParts, opts: { namespace: string; project: string }): string {
  const container: Record<string, unknown> = { image: parts.image };
  if (parts.command) container.command = parts.command;
  if (parts.args) container.args = parts.args;
  if (parts.env.length) container.env = parts.env;
  const spec: Record<string, unknown> = { owner: { projectName: opts.project, componentName: parts.name }, container };
  if (parts.ports.length) {
    spec.endpoints = Object.fromEntries(parts.ports.map((port) => [parts.ports.length === 1 ? 'http' : `port-${port}`, { type: 'HTTP', port }]));
  }
  return stringify({ apiVersion: 'openchoreo.dev/v1alpha1', kind: 'Workload', metadata: { name: parts.name, namespace: opts.namespace }, spec }, { lineWidth: 0 });
}

/** Text to insert into a document: a `---` first unless it is empty or already ends with one. */
export function asNewDocuments(documentText: string, yaml: string): string {
  const trimmed = documentText.trimEnd();
  if (!trimmed) return yaml;
  return `${documentText.endsWith('\n') ? '' : '\n'}${/\n---$/.test(trimmed) || trimmed === '---' ? '' : '---\n'}${yaml}`;
}

const PASTE_KIND = vscode.DocumentDropOrPasteEditKind?.Empty?.append('openchoreo', 'workload');

export function registerDropAndPaste(context: vscode.ExtensionContext, session: () => { namespace: string; project: string }): void {
  const selector: vscode.DocumentSelector = { language: 'yaml' };
  context.subscriptions.push(
    vscode.languages.registerDocumentDropEditProvider(selector, {
      async provideDocumentDropEdits(document, _position, dataTransfer, token) {
        const list = await dataTransfer.get('text/uri-list')?.asString();
        const first = list?.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
        if (!first || token.isCancellationRequested) return undefined;
        let uri = vscode.Uri.parse(first);
        if (uri.scheme !== 'file') return undefined;
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.type !== vscode.FileType.Directory) uri = vscode.Uri.file(path.dirname(uri.fsPath));
        // A dropped YAML file into YAML is a plain drop: only source folders scaffold.
        if (/\.(ya?ml)$/i.test(first) && stat.type !== vscode.FileType.Directory) return undefined;
        const folder: vscode.WorkspaceFolder = { uri, name: path.basename(uri.fsPath), index: 0 };
        const profile = await analyzeWorkspace(folder);
        const { namespace, project } = session();
        const yaml = `${renderComponentYaml(profile, { namespace, projectRef: project, source: await folderSource(folder) })}---\n${renderWorkloadYaml(profile, { namespace, projectRef: project })}`;
        const edit = new vscode.DocumentDropEdit(asNewDocuments(document.getText(), yaml), `Scaffold Component and Workload for ${folder.name}`);
        return edit;
      },
    }),
  );
  // Paste edit providers are VS Code 1.97+.
  const registerPaste = (vscode.languages as Partial<typeof vscode.languages>).registerDocumentPasteEditProvider;
  if (!registerPaste || !PASTE_KIND) return;
  context.subscriptions.push(
    registerPaste(selector, {
      async provideDocumentPasteEdits(_document, _ranges, dataTransfer) {
        const text = await dataTransfer.get('text/plain')?.asString();
        if (!text) return undefined;
        const parts = parseDockerRun(text) ?? parseKubernetesWorkload(text);
        if (!parts) return undefined;
        const yaml = workloadYaml(parts, session());
        return [new vscode.DocumentPasteEdit(yaml, `Paste as OpenChoreo Workload (${parts.name})`, PASTE_KIND)];
      },
    }, { providedPasteEditKinds: [PASTE_KIND], pasteMimeTypes: ['text/plain'] }),
  );
}
