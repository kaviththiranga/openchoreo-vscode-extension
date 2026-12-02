// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * OpenChoreo runbooks: `.ocnb` notebooks for on-call steps and onboarding
 * guides that run. Markdown cells explain; `occ` cells run occ commands with
 * your login; OpenChoreo API cells call the API (`GET /api/v1/namespaces/${namespace}/components`).
 * Only occ runs: a runbook can't start arbitrary programs, and API calls that
 * change something ask first.
 */
import { spawn } from 'child_process';
import * as vscode from 'vscode';
import { parse as parseYaml } from 'yaml';
import type { ApiClientManager } from '../api/apiClient';
import { occTerminalEnv } from '../cli/cliPath';

export const NOTEBOOK_TYPE = 'openchoreo-runbook';
export const API_LANGUAGE = 'openchoreo-api';
const OCC_LANGUAGE = 'shellscript';

interface StoredCell { kind: 'markdown' | 'code'; language?: string; value: string; outputs?: Array<{ mime: string; data: string }> }
interface Stored { version: 1; cells: StoredCell[] }

export function deserialize(text: string): vscode.NotebookData {
  let stored: Stored = { version: 1, cells: [] };
  if (text.trim()) {
    try {
      stored = JSON.parse(text) as Stored;
    } catch {
      stored = { version: 1, cells: [{ kind: 'markdown', value: `This runbook could not be read as JSON:\n\n\`\`\`\n${text.slice(0, 2000)}\n\`\`\`` }] };
    }
  }
  const data = new vscode.NotebookData((stored.cells ?? []).map((c) => {
    const cell = new vscode.NotebookCellData(c.kind === 'markdown' ? vscode.NotebookCellKind.Markup : vscode.NotebookCellKind.Code, c.value ?? '', c.kind === 'markdown' ? 'markdown' : c.language ?? OCC_LANGUAGE);
    if (c.outputs?.length) cell.outputs = [new vscode.NotebookCellOutput(c.outputs.map((o) => new vscode.NotebookCellOutputItem(Buffer.from(o.data, 'utf8'), o.mime)))];
    return cell;
  }));
  return data;
}

export function serialize(data: vscode.NotebookData, keepOutputs: boolean): string {
  const cells: StoredCell[] = data.cells.map((c) => ({
    kind: c.kind === vscode.NotebookCellKind.Markup ? 'markdown' : 'code',
    ...(c.kind === vscode.NotebookCellKind.Code ? { language: c.languageId } : {}),
    value: c.value,
    ...(keepOutputs && c.outputs?.length ? { outputs: c.outputs.flatMap((o) => o.items.filter((i) => i.mime.startsWith('text/') || i.mime === 'application/json').map((i) => ({ mime: i.mime, data: Buffer.from(i.data).toString('utf8') }))) } : {}),
  }));
  return `${JSON.stringify({ version: 1, cells } satisfies Stored, null, 2)}\n`;
}

/** Replace `${namespace}`, `${project}` and `${component}` with the session's values. */
export function substitute(text: string, vars: Record<string, string | undefined>): string {
  return text.replace(/\$\{(namespace|project|component)\}/g, (all, k: string) => vars[k] ?? all);
}

/** The occ commands of a cell, each as arguments; any other command is an error. */
export function occCommands(cell: string): string[][] {
  const out: string[][] = [];
  const lines = cell.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const words = [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
    if (words[0] !== 'occ') throw new Error(`Line ${i + 1}: only occ commands run in OpenChoreo runbooks ("${words[0]}").`);
    if (/[|;&><`$]/.test(line.replace(/'[^']*'|"[^"]*"/g, ''))) throw new Error(`Line ${i + 1}: pipes, redirects and shell syntax aren't run; use one occ command per line.`);
    out.push(words.slice(1));
  });
  return out;
}

export interface ApiCall { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; body?: unknown }

/** `METHOD /path` on the first line, then an optional JSON or YAML body. */
export function parseApiCell(cell: string): ApiCall {
  const lines = cell.split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim() && !l.trim().startsWith('#'));
  const m = /^(GET|POST|PUT|PATCH|DELETE)\s+(\/api\/\S+)$/i.exec(lines[first]?.trim() ?? '');
  if (!m) throw new Error('Start an API cell with a method and an /api/… path, e.g. GET /api/v1/namespaces/${namespace}/components');
  const rest = lines.slice(first + 1).join('\n').trim();
  return { method: m[1].toUpperCase() as ApiCall['method'], path: m[2], ...(rest ? { body: parseYaml(rest) } : {}) };
}

export const SAMPLE: Stored = {
  version: 1,
  cells: [
    { kind: 'markdown', value: '# Runbook: is `api` healthy?\n\nRun each cell with ▶. `${namespace}` is your occ context\'s namespace. Only `occ` commands run in code cells; API cells use the OpenChoreo API with your login.' },
    { kind: 'code', language: OCC_LANGUAGE, value: 'occ component list --namespace ${namespace}' },
    { kind: 'code', language: API_LANGUAGE, value: 'GET /api/v1/namespaces/${namespace}/releasebindings' },
    { kind: 'markdown', value: '## Recent logs\n\nChange the component and environment, then run.' },
    { kind: 'code', language: OCC_LANGUAGE, value: 'occ component logs api --namespace ${namespace} --env development' },
  ],
};

export function registerRunbooks(
  context: vscode.ExtensionContext,
  deps: { resolveBinary: () => string; apiClientManager: ApiClientManager; vars: () => Record<string, string | undefined> },
): void {
  const controller = vscode.notebooks.createNotebookController('openchoreo-runbook-controller', NOTEBOOK_TYPE, 'OpenChoreo');
  controller.supportedLanguages = [OCC_LANGUAGE, API_LANGUAGE];
  controller.supportsExecutionOrder = true;
  let order = 0;
  const running = new Map<string, () => void>();
  controller.interruptHandler = () => running.forEach((stop) => stop());

  const runOcc = (args: string[], cwd: string | undefined, write: (text: string) => void, token: vscode.CancellationToken) =>
    new Promise<number>((resolve) => {
      const child = spawn(deps.resolveBinary(), args, { cwd, env: { ...process.env, ...occTerminalEnv() } });
      const id = Math.random().toString(36);
      running.set(id, () => child.kill());
      const sub = token.onCancellationRequested(() => child.kill());
      child.stdout.on('data', (d: Buffer) => write(String(d)));
      child.stderr.on('data', (d: Buffer) => write(String(d)));
      child.on('error', (err) => write(`${err.message}\n`));
      child.on('close', (code) => { running.delete(id); sub.dispose(); resolve(code ?? 1); });
    });

  controller.executeHandler = async (cells) => {
    for (const cell of cells) {
      const execution = controller.createNotebookCellExecution(cell);
      execution.executionOrder = ++order;
      execution.start(Date.now());
      await execution.clearOutput();
      let ok = true;
      try {
        const text = substitute(cell.document.getText(), deps.vars());
        if (cell.document.languageId === API_LANGUAGE) {
          const call = parseApiCell(text);
          if (call.method !== 'GET') {
            const go = await vscode.window.showWarningMessage(`${call.method} ${call.path}: this changes the cluster. Run it?`, { modal: true }, 'Run');
            if (go !== 'Run') throw new Error('Not run.');
          }
          const client = await deps.apiClientManager.getClient();
          if (!client) throw new Error('Not connected to OpenChoreo. Run "OpenChoreo: Login" first.');
          const method = client[call.method] as unknown as (path: string, init: unknown) => Promise<{ data?: unknown; error?: unknown; response?: { status?: number } }>;
          const result = await method(call.path as never, (call.body !== undefined ? { body: call.body } : {}) as never);
          const payload = result.error ?? result.data ?? null;
          ok = !result.error;
          await execution.replaceOutput(new vscode.NotebookCellOutput([
            vscode.NotebookCellOutputItem.json(payload),
            vscode.NotebookCellOutputItem.text(`${result.response?.status ?? ''} ${JSON.stringify(payload, null, 2)}`.trim()),
          ]));
        } else {
          let output = '';
          const cwd = cell.notebook.uri.scheme === 'file' ? vscode.Uri.joinPath(cell.notebook.uri, '..').fsPath : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
          const write = (t: string) => {
            output += t;
            void execution.replaceOutput(new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.stdout(output)]));
          };
          for (const args of occCommands(text)) {
            write(`$ occ ${args.join(' ')}\n`);
            const code = await runOcc(args, cwd, write, execution.token);
            if (code !== 0) { ok = false; break; }
          }
        }
      } catch (err) {
        ok = false;
        await execution.replaceOutput(new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.error(err instanceof Error ? err : new Error(String(err)))]));
      }
      execution.end(ok, Date.now());
    }
  };

  context.subscriptions.push(
    controller,
    vscode.workspace.registerNotebookSerializer(NOTEBOOK_TYPE, {
      deserializeNotebook: (content) => deserialize(Buffer.from(content).toString('utf8')),
      serializeNotebook: (data) => Buffer.from(serialize(data, vscode.workspace.getConfiguration('openchoreo.runbooks').get<boolean>('saveOutputs', false)), 'utf8'),
    }, { transientOutputs: false }),
    vscode.commands.registerCommand('openchoreo.newRunbook', async () => {
      const doc = await vscode.workspace.openNotebookDocument(NOTEBOOK_TYPE, deserialize(JSON.stringify(SAMPLE)));
      await vscode.window.showNotebookDocument(doc);
    }),
  );
}
