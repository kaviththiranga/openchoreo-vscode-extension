// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Visual editors for OpenChoreo YAML, next to the text editor (Open With…, or
 * the editor title button): a DeploymentPipeline as a promotion graph, and a
 * Component's parameters as the form of its component type. Both edit the
 * YAML in place, so undo, git and the text editor see every change.
 */
import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { parseDocument } from 'yaml';
import type { ApiClientManager } from '../api/apiClient';
import { fetchLive } from '../gitops/compare';
import type { GitOpsRepoIndex } from '../gitops/repoIndex';
import { esc, STYLE } from '../observability/charts';
import { FORM_CORE } from './formPreviewPanel';
import { formModel, initialValues, renderForm } from './portalForm';
import { addPromotion, findChunk, pipelineGraph, promotionOrder, pruneDefaults, removePromotion, setComponentParameters } from './visualEdits';

export const PIPELINE_EDITOR = 'openchoreo.pipelineEditor';
export const COMPONENT_EDITOR = 'openchoreo.componentEditor';

const FORM_STYLE = `
.field { margin: 10px 0; display: flex; flex-direction: column; gap: 4px; } .field.check { flex-direction: row; align-items: center; gap: 6px; }
fieldset.field { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 6px 12px 10px; } legend { font-weight: 600; }
input[type=text], input[type=number], input[type=password], select, textarea, .map-key { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); padding: 4px 6px; font: inherit; }
.help { color: var(--vscode-descriptionForeground); font-size: 0.92em; } .req { color: var(--vscode-errorForeground); } .item { display: flex; gap: 6px; } .item > .field { flex: 1; }
button.add, button.remove, .actions button, .paths button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 3px 10px; cursor: pointer; border-radius: 2px; align-self: flex-start; font: inherit; }
.actions button, .paths button { border: 1px solid var(--vscode-button-border, var(--vscode-panel-border)); }
.actions button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); } .tag { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 0 6px; font-size: 0.85em; }
.hidden { display: none; } .tabbar { display: flex; gap: 4px; border-bottom: 1px solid var(--vscode-panel-border); } .tab { background: none; border: none; color: inherit; padding: 6px 12px; cursor: pointer; }
.tab.active { border-bottom: 2px solid var(--vscode-focusBorder); font-weight: 600; } .paths li { margin: 4px 0; } .paths button { margin-left: 8px; }
.actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 12px 0; }
.env rect { fill: var(--vscode-editorWidget-background); stroke: var(--vscode-charts-blue); } .env text { fill: var(--vscode-foreground); font-weight: 600; } .link { stroke: var(--vscode-descriptionForeground); fill: none; } .arrow { fill: var(--vscode-descriptionForeground); }
`;

function shell(title: string, body: string, script: string, nonce: string, csp: string): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${esc(title)}</title><style nonce="${nonce}">${STYLE}${FORM_STYLE}</style></head>
<body>${body}<script nonce="${nonce}">${script}</script></body></html>`;
}

/** The promotion graph as SVG: environments in columns, arrows for promotion paths. */
export function pipelineSvg(graph: ReturnType<typeof pipelineGraph>): string {
  if (!graph.environments.length) return '<p class="note">No promotion paths yet. Add one below.</p>';
  const columns = promotionOrder(graph);
  const W = 150, H = 44, GX = 70, GY = 22;
  const pos = new Map<string, { x: number; y: number }>();
  columns.forEach((col, c) => col.forEach((env, r) => pos.set(env, { x: 12 + c * (W + GX), y: 12 + r * (H + GY) })));
  const width = 24 + columns.length * W + (columns.length - 1) * GX;
  const height = 24 + Math.max(...columns.map((c) => c.length)) * (H + GY) - GY;
  const links = graph.edges.map(([s, t]) => {
    const a = pos.get(s)!, b = pos.get(t)!;
    const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2;
    return `<path class="link" d="M${x1},${y1} C${x1 + GX / 2},${y1} ${x2 - GX / 2},${y2} ${x2},${y2}" marker-end="url(#arrow)"/>`;
  }).join('');
  const nodes = [...pos].map(([env, p]) => `<g class="env"><rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="6"/><text x="${p.x + 12}" y="${p.y + 27}">${esc(env)}</text></g>`).join('');
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}"><defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="arrow"/></marker></defs>${links}${nodes}</svg>`;
}

export function pipelinePage(text: string, candidates: string[], nonce: string, csp: string): string {
  const found = findChunk(text, 'DeploymentPipeline');
  if (!found) return shell('Pipeline', '<p class="note">No DeploymentPipeline in this file.</p>', '', nonce, csp);
  let data: { metadata?: { name?: string }; spec?: unknown } = {};
  try { data = parseDocument(found.parts[found.index].replace(/\n---\s*$/, '')).toJS() ?? {}; } catch { /* half-typed */ }
  const graph = pipelineGraph(data.spec);
  const envs = [...new Set([...graph.environments, ...candidates])].sort();
  const options = envs.map((e) => `<option value="${esc(e)}">${esc(e)}</option>`).join('');
  const paths = graph.edges.map(([s, t]) => `<li>${esc(s)} → ${esc(t)} <button data-remove='${esc(JSON.stringify([s, t]))}'>Remove</button></li>`).join('');
  const body = `<h2>DeploymentPipeline ${esc(data.metadata?.name ?? '')}</h2><p class="sub">Where releases can be promoted. Changes are written to the YAML.</p>
<div class="topology-wrap">${pipelineSvg(graph)}</div>
<h3>Promotion paths</h3><ul class="paths">${paths || '<li class="note">None</li>'}</ul>
<div class="actions">Promote from <select id="source">${options}</select> to <input id="target" list="envs" placeholder="environment"><datalist id="envs">${options}</datalist>
<button class="primary" id="add">Add Path</button><button id="text">Open as Text</button></div>`;
  const script = `const vscode = acquireVsCodeApi();
document.getElementById('add').addEventListener('click', () => vscode.postMessage({ type: 'add', source: document.getElementById('source').value, target: document.getElementById('target').value.trim() }));
document.getElementById('text').addEventListener('click', () => vscode.postMessage({ type: 'text' }));
document.addEventListener('click', (e) => { const b = e.target.closest('[data-remove]'); if (b) { const [source, target] = JSON.parse(b.dataset.remove); vscode.postMessage({ type: 'remove', source, target }); } });`;
  return shell('Pipeline', body, script, nonce, csp);
}

export function componentPage(text: string, schema: unknown, typeLabel: string, nonce: string, csp: string, problem?: string): string {
  const found = findChunk(text, 'Component');
  let data: { metadata?: { name?: string }; spec?: { parameters?: Record<string, unknown> } } = {};
  try { data = found ? parseDocument(found.parts[found.index].replace(/\n---\s*$/, '')).toJS() ?? {} : {}; } catch { /* half-typed */ }
  const head = `<h2>Component ${esc(data.metadata?.name ?? '')}</h2><p class="sub">Parameters of ${esc(typeLabel)}, as in the portal. Changes are written to <code>spec.parameters</code>.</p>`;
  const actions = '<div class="actions"><button id="text">Open as Text</button></div>';
  if (problem || !schema) return shell('Component', `${head}<p class="note">${esc(problem ?? 'No parameter schema found.')}</p>${actions}`, `const vscode = acquireVsCodeApi(); document.getElementById('text').addEventListener('click', () => vscode.postMessage({ type: 'text' }));`, nonce, csp);
  const form = renderForm(formModel(schema), data.spec?.parameters ?? {});
  const script = `(() => {
const vscode = acquireVsCodeApi();
${FORM_CORE}
const section = document.querySelector('.section');
let timer;
const send = () => { clearTimeout(timer); timer = setTimeout(() => {
  const out = {}; for (const f of own(section, '.field')) { const v = value(f); if (v !== undefined) out[f.dataset.key] = v; }
  vscode.postMessage({ type: 'values', values: out });
}, 300); };
document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.id === 'text') return vscode.postMessage({ type: 'text' });
  if (t.classList.contains('add')) { const f = t.closest('.field'); f.querySelector(':scope > .items').appendChild(f.querySelector(':scope > template').content.cloneNode(true)); send(); }
  else if (t.classList.contains('remove')) { t.closest('.item').remove(); send(); }
  else if (t.classList.contains('tab')) { const form = t.closest('.form'); form.querySelectorAll(':scope > .tabbar > .tab').forEach((b) => b.classList.toggle('active', b === t)); form.querySelectorAll(':scope > .tabpage').forEach((p) => p.classList.toggle('hidden', p.dataset.page !== t.dataset.tab)); }
});
document.addEventListener('input', send);
document.addEventListener('change', send);
})();`;
  return shell('Component', `${head}<div class="section" data-name="parameters">${form}</div>${actions}`, script, nonce, csp);
}

async function replaceAll(document: vscode.TextDocument, text: string): Promise<void> {
  if (text === document.getText()) return;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
  await vscode.workspace.applyEdit(edit);
}

const nonce = () => crypto.randomBytes(16).toString('base64');

export function registerVisualEditors(
  context: vscode.ExtensionContext,
  deps: { apiClientManager: ApiClientManager; repoIndex: GitOpsRepoIndex; namespace: () => string | undefined },
): void {
  const environments = async (): Promise<string[]> => {
    const fromRepo = deps.repoIndex.entries().filter((e) => e.kind === 'Environment').map((e) => e.name);
    try {
      const client = await deps.apiClientManager.getClient();
      const ns = deps.namespace();
      if (!client || !ns) return fromRepo;
      const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/environments', { params: { path: { namespaceName: ns } } });
      return [...fromRepo, ...(data?.items ?? []).map((e) => e.metadata?.name).filter((n): n is string => !!n)];
    } catch {
      return fromRepo;
    }
  };

  /** The component type's parameter schema: the repository's copy first, else the cluster's. */
  const typeSchema = async (text: string): Promise<{ schema?: unknown; label: string; problem?: string }> => {
    const found = findChunk(text, 'Component');
    const data = found ? (parseDocument(found.parts[found.index].replace(/\n---\s*$/, '')).toJS() as { metadata?: { namespace?: string }; spec?: { componentType?: { kind?: string; name?: string } } } | null) : null;
    const ref = data?.spec?.componentType;
    if (!ref?.name) return { label: 'its component type', problem: 'This Component names no componentType.' };
    const kind = ref.kind ?? 'ComponentType';
    const name = ref.name.slice(ref.name.lastIndexOf('/') + 1);
    const label = `${kind} ${ref.name}`;
    const entry = deps.repoIndex.find(kind, name)[0];
    if (entry) {
      const doc = (await vscode.workspace.openTextDocument(entry.uri)).getText();
      const chunk = findChunk(doc, kind);
      const spec = chunk && (parseDocument(chunk.parts[chunk.index].replace(/\n---\s*$/, '')).toJS() as { spec?: { parameters?: { openAPIV3Schema?: unknown } } } | null)?.spec;
      if (spec?.parameters?.openAPIV3Schema) return { schema: spec.parameters.openAPIV3Schema, label };
    }
    try {
      const live = await fetchLive(deps.apiClientManager, { kind, name, namespace: data?.metadata?.namespace ?? deps.namespace() });
      const schema = (live?.spec as { parameters?: { openAPIV3Schema?: unknown } } | undefined)?.parameters?.openAPIV3Schema;
      return schema ? { schema, label } : { label, problem: live ? `${label} has no parameters.` : `${label} is neither in the repository nor on the cluster.` };
    } catch (err) {
      return { label, problem: `Could not read ${label}: ${err instanceof Error ? err.message : err}` };
    }
  };

  const pipeline: vscode.CustomTextEditorProvider = {
    async resolveCustomTextEditor(document, panel) {
      panel.webview.options = { enableScripts: true };
      let candidates = await environments();
      const render = () => (panel.webview.html = pipelinePage(document.getText(), candidates, nonce(), panel.webview.cspSource));
      render();
      const sub = vscode.workspace.onDidChangeTextDocument((e) => e.document === document && render());
      panel.onDidDispose(() => sub.dispose());
      panel.webview.onDidReceiveMessage(async (m: { type: string; source?: string; target?: string }) => {
        try {
          if (m.type === 'text') return void vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
          if (m.type === 'add' && m.source && m.target) await replaceAll(document, addPromotion(document.getText(), m.source, m.target));
          if (m.type === 'remove' && m.source && m.target) await replaceAll(document, removePromotion(document.getText(), m.source, m.target));
          candidates = await environments();
        } catch (err) {
          void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
        }
      });
    },
  };

  const component: vscode.CustomTextEditorProvider = {
    async resolveCustomTextEditor(document, panel) {
      panel.webview.options = { enableScripts: true };
      let info = await typeSchema(document.getText());
      let lastWritten: string | undefined;
      const render = () => (panel.webview.html = componentPage(document.getText(), info.schema, info.label, nonce(), panel.webview.cspSource, info.problem));
      render();
      const sub = vscode.workspace.onDidChangeTextDocument(async (e) => {
        if (e.document !== document || document.getText() === lastWritten) return;
        info = await typeSchema(document.getText());
        render();
      });
      panel.onDidDispose(() => sub.dispose());
      panel.webview.onDidReceiveMessage(async (m: { type: string; values?: Record<string, unknown> }) => {
        if (m.type === 'text') return void vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
        if (m.type !== 'values' || !m.values || !info.schema) return;
        try {
          const found = findChunk(document.getText(), 'Component');
          const original = found ? (parseDocument(found.parts[found.index].replace(/\n---\s*$/, '')).toJS() as { spec?: { parameters?: unknown } } | null)?.spec?.parameters : undefined;
          const params = pruneDefaults(m.values, initialValues(formModel(info.schema).fields), original) as Record<string, unknown>;
          const next = setComponentParameters(document.getText(), params);
          lastWritten = next;
          await replaceAll(document, next);
        } catch (err) {
          void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
        }
      });
    },
  };

  const kindOf = (doc: vscode.TextDocument | undefined) => (doc?.languageId === 'yaml' && /^apiVersion:\s*["']?openchoreo\.dev\//m.test(doc.getText()) ? /^kind:\s*["']?(DeploymentPipeline|Component)["']?\s*$/m.exec(doc.getText())?.[1] : undefined);
  const updateContext = () => {
    const kind = kindOf(vscode.window.activeTextEditor?.document);
    void vscode.commands.executeCommand('setContext', 'openchoreo.visualEditor', kind === 'DeploymentPipeline' ? 'pipeline' : kind === 'Component' ? 'component' : '');
  };
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(PIPELINE_EDITOR, pipeline),
    vscode.window.registerCustomEditorProvider(COMPONENT_EDITOR, component),
    vscode.commands.registerCommand('openchoreo.openVisualEditor', async (uri?: vscode.Uri) => {
      const doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
      const kind = kindOf(doc);
      if (!doc || !kind) return void vscode.window.showInformationMessage('Open a DeploymentPipeline or Component YAML file.');
      await vscode.commands.executeCommand('vscode.openWith', doc.uri, kind === 'DeploymentPipeline' ? PIPELINE_EDITOR : COMPONENT_EDITOR);
    }),
    vscode.window.onDidChangeActiveTextEditor(updateContext),
    vscode.workspace.onDidSaveTextDocument(updateContext),
  );
  updateContext();
}
