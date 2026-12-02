// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Preview Portal Form: beside a ComponentType, Trait, Workflow or other type,
 * the form the portal builds from its openAPIV3Schema, updated as you edit,
 * with the values it would send and the checks it would make.
 */
import * as crypto from 'crypto';
import * as vscode from 'vscode';
import { parseAllDocuments } from 'yaml';
import { buildResourceUri } from '../filesystem/fileSystemProvider';
import type { ResourceNodeData } from '../treeView/types';
import { formModel, renderForm, schemaSections } from './portalForm';

const VIEW_TYPE = 'openchoreo.portalFormPreview';

/** The YAML document around the cursor (or the only one) in a multi-document file. */
export function resourceAt(text: string, offset?: number): Record<string, unknown> | undefined {
  const docs = parseAllDocuments(text);
  const list = Array.isArray(docs) ? docs : [docs];
  const withSchema = list
    .map((d) => ({ range: d.range, value: d.toJS({ maxAliasCount: 50 }) as Record<string, unknown> | undefined }))
    .filter((d) => schemaSections(d.value).length > 0);
  if (withSchema.length === 0) return undefined;
  if (offset === undefined) return withSchema[0].value;
  return (withSchema.find((d) => d.range && offset >= d.range[0] && offset <= d.range[2]) ?? withSchema[0]).value;
}

/** The page for one resource: a tab per schema section. */
export function previewHtml(resource: Record<string, unknown> | undefined, nonce: string, cspSource: string): string {
  const kind = String(resource?.kind ?? 'Resource');
  const name = String((resource?.metadata as { name?: string } | undefined)?.name ?? '');
  const sections = schemaSections(resource);
  const body = sections.length === 0
    ? '<p class="empty">This document has no openAPIV3Schema to preview. Open a ComponentType, Trait, Workflow or another type.</p>'
    : `<div class="sections">${sections
      .map((s, i) => `<button class="section-tab${i ? '' : ' active'}" data-section="${i}">${s.name}</button>`)
      .join('')}</div>${sections
      .map((s, i) => {
        const model = formModel(s.schema);
        const warnings = model.warnings.length ? `<div class="warning">${model.warnings.map(escapeHtml).join('<br>')}</div>` : '';
        return `<div class="section${i ? ' hidden' : ''}" data-section="${i}" data-name="${escapeHtml(s.name)}">${warnings}${renderForm(model)}</div>`;
      })
      .join('')}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Portal Form</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<header><h2>${escapeHtml(kind)} ${escapeHtml(name)}</h2><p class="sub">The form developers fill in the portal. Try it: the values below are what it would send.</p></header>
${body}
${sections.length ? '<h3 class="values-title">Values <span id="problems"></span></h3><pre id="values"></pre>' : ''}
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function registerFormPreview(context: vscode.ExtensionContext, resolveNode: (arg: unknown) => ResourceNodeData | undefined): void {
  const panels = new Map<string, FormPreview>();
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.previewPortalForm', async (arg: unknown) => {
      let document: vscode.TextDocument | undefined;
      const node = arg instanceof vscode.Uri ? undefined : resolveNode(arg);
      if (node?.resourceName) {
        document = await vscode.workspace.openTextDocument(buildResourceUri(node));
      } else if (arg instanceof vscode.Uri) {
        document = await vscode.workspace.openTextDocument(arg);
      } else {
        document = vscode.window.activeTextEditor?.document;
      }
      if (!document) {
        vscode.window.showInformationMessage('Open a ComponentType, Trait, Workflow or another type to preview its portal form.');
        return;
      }
      const key = document.uri.toString();
      const existing = panels.get(key);
      if (existing) {
        existing.reveal();
        return;
      }
      const preview = new FormPreview(document, () => panels.delete(key));
      panels.set(key, preview);
    }),
    { dispose: () => [...panels.values()].forEach((p) => p.dispose()) },
  );

  // Show the editor title button only on documents with a schema to preview.
  const updateContext = () => {
    const doc = vscode.window.activeTextEditor?.document;
    const has = !!doc && doc.languageId === 'yaml' && hasSchema(doc.getText());
    void vscode.commands.executeCommand('setContext', 'openchoreo.hasPortalForm', has);
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(updateContext),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document === vscode.window.activeTextEditor?.document) updateContext();
    }),
  );
  updateContext();
}

/** An OpenChoreo resource with an openAPIV3Schema section, by a quick look at the text. */
export function hasSchema(text: string): boolean {
  return /^apiVersion:\s*openchoreo\.dev\//m.test(text) && /^\s+openAPIV3Schema:/m.test(text);
}

class FormPreview implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly document: vscode.TextDocument, onDispose: () => void) {
    const name = document.uri.path.split('/').pop() ?? 'resource';
    this.panel = vscode.window.createWebviewPanel(VIEW_TYPE, `Portal Form: ${name}`, vscode.ViewColumn.Beside, {
      enableScripts: true,
      retainContextWhenHidden: true,
    });
    this.render();
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document !== document) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.render(), 400);
      }),
      vscode.window.onDidChangeTextEditorSelection((e) => {
        // A different document of a multi-document file
        if (e.textEditor.document === document && document.getText().includes('\n---')) {
          if (this.timer) clearTimeout(this.timer);
          this.timer = setTimeout(() => this.render(), 400);
        }
      }),
      this.panel.onDidDispose(() => {
        this.dispose();
        onDispose();
      }),
    );
  }

  reveal(): void {
    this.panel.reveal(vscode.ViewColumn.Beside);
  }

  private render(): void {
    const editor = vscode.window.visibleTextEditors.find((e) => e.document === this.document);
    let resource: Record<string, unknown> | undefined;
    try {
      resource = resourceAt(this.document.getText(), editor ? this.document.offsetAt(editor.selection.active) : undefined);
    } catch {
      return; // Half-typed YAML: keep the last form.
    }
    const html = previewHtml(resource, crypto.randomBytes(16).toString('base64'), this.panel.webview.cspSource);
    // Same form again (an edit outside the schema) keeps what was typed into it.
    const shape = html.replace(/nonce-[^']+'|nonce="[^"]+"|id="f\d+(-in)?"|for="f\d+-in"/g, '');
    if (shape === this.lastShape) return;
    this.lastShape = shape;
    this.panel.webview.html = html;
  }

  private lastShape = '';

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.disposables.forEach((d) => d.dispose());
    this.panel.dispose();
  }
}

const STYLE = `
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 16px 24px; max-width: 760px; }
header h2 { margin-bottom: 2px; }
.sub { color: var(--vscode-descriptionForeground); margin-top: 0; }
.sections, .tabbar { display: flex; gap: 4px; border-bottom: 1px solid var(--vscode-panel-border); margin: 12px 0; }
.section-tab, .tab { background: none; border: none; color: var(--vscode-foreground); padding: 6px 12px; cursor: pointer; border-bottom: 2px solid transparent; font: inherit; }
.section-tab.active, .tab.active { border-bottom-color: var(--vscode-focusBorder); font-weight: 600; }
.hidden { display: none; }
.field { margin: 10px 0; display: flex; flex-direction: column; gap: 4px; }
.field.check { flex-direction: row; flex-wrap: wrap; align-items: center; gap: 6px; }
.field.check .help { flex-basis: 100%; }
fieldset.field { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 6px 12px 10px; }
legend { font-weight: 600; padding: 0 4px; }
label { font-weight: 500; }
.req { color: var(--vscode-errorForeground); margin-left: 2px; }
input[type=text], input[type=number], input[type=password], select, textarea, .map-key {
  background: var(--vscode-input-background); color: var(--vscode-input-foreground);
  border: 1px solid var(--vscode-input-border, transparent); padding: 4px 6px; font: inherit; border-radius: 2px; }
input:focus, select:focus, textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
.invalid > input, .invalid > select, .invalid > textarea { border-color: var(--vscode-inputValidation-errorBorder); }
.help { color: var(--vscode-descriptionForeground); font-size: 0.92em; }
.tag { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 0 6px; font-size: 0.85em; }
.item { display: flex; gap: 6px; align-items: flex-start; }
.item > .field { flex: 1; margin: 4px 0; }
.entry .map-key { width: 30%; margin-top: 4px; }
button.add, button.remove { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 3px 10px; cursor: pointer; border-radius: 2px; align-self: flex-start; }
button.remove { margin-top: 6px; padding: 3px 7px; }
.warning { background: var(--vscode-inputValidation-warningBackground); border: 1px solid var(--vscode-inputValidation-warningBorder); padding: 6px 8px; margin: 8px 0; }
.empty { color: var(--vscode-descriptionForeground); }
section h3 { margin: 16px 0 4px; }
pre#values { background: var(--vscode-textCodeBlock-background); padding: 8px 12px; overflow-x: auto; }
#problems { font-weight: normal; color: var(--vscode-errorForeground); font-size: 0.9em; margin-left: 8px; }
`;

/** Reading and filling form fields in the webview; shared with the Component editor. */
export const FORM_CORE = `
  const own = (el, selector) => [...el.querySelectorAll(selector)].filter((c) => c.parentElement.closest('.field, .section') === el);
  const ownInput = (el) => el.querySelector(':scope > input:not(.map-key), :scope > select, :scope > textarea');

  function value(el) {
    const type = el.dataset.type;
    if (type === 'object') {
      const out = {};
      for (const c of own(el, '.field')) { const v = value(c); if (v !== undefined) out[c.dataset.key] = v; }
      return Object.keys(out).length ? out : undefined;
    }
    if (type === 'array') {
      const items = [...el.querySelector(':scope > .items').children].map((row) => value(row.querySelector(':scope > .field'))).filter((v) => v !== undefined);
      return items.length ? items : undefined;
    }
    if (type === 'map') {
      const out = {};
      for (const row of el.querySelector(':scope > .items').children) {
        const k = row.querySelector(':scope > .map-key').value.trim();
        const v = value(row.querySelector(':scope > .field'));
        if (k && v !== undefined) out[k] = v;
      }
      return Object.keys(out).length ? out : undefined;
    }
    const input = ownInput(el);
    if (!input) return undefined;
    if (input.type === 'checkbox') return input.checked;
    if (input.value === '') return undefined;
    if (input.tagName === 'SELECT') { try { return JSON.parse(input.value); } catch { return input.value; } }
    if (type === 'number' || type === 'integer') return Number.isFinite(Number(input.value)) ? Number(input.value) : undefined;
    return input.value;
  }

  /** Put values back into a field: after a schema edit re-renders the form, what was typed stays. */
  function fill(el, v) {
    if (v === undefined || v === null || !el) return;
    const type = el.dataset.type;
    if (type === 'object') {
      for (const c of own(el, '.field')) fill(c, v && v[c.dataset.key]);
      return;
    }
    if (type === 'array' || type === 'map') {
      const entries = type === 'array' ? (Array.isArray(v) ? v.map((x) => ['', x]) : []) : (v && typeof v === 'object' ? Object.entries(v) : []);
      const items = el.querySelector(':scope > .items');
      items.replaceChildren();
      for (const [k, x] of entries) {
        items.appendChild(el.querySelector(':scope > template').content.cloneNode(true));
        const row = items.lastElementChild;
        if (type === 'map') row.querySelector(':scope > .map-key').value = k;
        fill(row.querySelector(':scope > .field'), x);
      }
      return;
    }
    const input = ownInput(el);
    if (!input) return;
    if (input.type === 'checkbox') input.checked = v === true;
    else if (input.tagName === 'SELECT') input.value = JSON.stringify(v);
    else input.value = String(v);
  }
`;

/** Runs in the webview: tabs, add/remove, and the values the form would send. */
const SCRIPT = `
(() => {
  const vscode = acquireVsCodeApi();
${FORM_CORE}

  function yaml(v, indent) {
    const pad = '  '.repeat(indent);
    if (Array.isArray(v)) return v.map((x) => typeof x === 'object' && x !== null ? pad + '- ' + yaml(x, indent + 1).trimStart() : pad + '- ' + scalar(x)).join('\\n');
    if (v && typeof v === 'object') return Object.entries(v).map(([k, x]) => typeof x === 'object' && x !== null && Object.keys(x).length ? pad + key(k) + ':\\n' + yaml(x, indent + 1) : pad + key(k) + ': ' + scalar(x)).join('\\n');
    return pad + scalar(v);
  }
  const key = (k) => /^[A-Za-z_][\\w.-]*$/.test(k) ? k : JSON.stringify(k);
  const scalar = (x) => typeof x === 'string' ? (/^[\\w./@-][\\w ./@-]*$/.test(x) && !/^(true|false|null|yes|no|~|[-+]?[0-9.]+)$/i.test(x) && !x.endsWith(' ') ? x : JSON.stringify(x)) : Array.isArray(x) ? '[]' : x && typeof x === 'object' ? '{}' : String(x);

  function update() {
    const section = document.querySelector('.section:not(.hidden)');
    const pre = document.getElementById('values');
    if (!section || !pre) return;
    const out = {};
    for (const f of own(section, '.field')) { const v = value(f); if (v !== undefined) out[f.dataset.key] = v; }
    typed[section.dataset.name] = out;
    let problems = 0;
    for (const f of section.querySelectorAll('.field.scalar')) {
      const input = ownInput(f);
      if (!input || input.closest('template')) continue;
      const bad = !input.checkValidity();
      f.classList.toggle('invalid', bad);
      if (bad) problems++;
    }
    const name = section.dataset.name;
    pre.textContent = Object.keys(out).length ? name + ':\\n' + yaml(out, 1) : name + ': {}';
    document.getElementById('problems').textContent = problems ? problems + (problems === 1 ? ' field needs' : ' fields need') + ' a valid value' : '';
    vscode.setState({ section: section.dataset.section, typed, touched });
  }

  /** Remember which top-level fields the person changed: only those come back after a schema edit. */
  function touch(target) {
    const section = target.closest('.section');
    let field = target.closest('.field');
    if (!section || !field) return;
    while (field.parentElement.closest('.field, .section') !== section) field = field.parentElement.closest('.field');
    const keys = touched[section.dataset.name] || (touched[section.dataset.name] = []);
    if (!keys.includes(field.dataset.key)) keys.push(field.dataset.key);
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t.classList.contains('add') || t.classList.contains('remove')) touch(t);
    if (t.classList.contains('add')) {
      const field = t.closest('.field');
      field.querySelector(':scope > .items').appendChild(field.querySelector(':scope > template').content.cloneNode(true));
    } else if (t.classList.contains('remove')) {
      t.closest('.item').remove();
    } else if (t.classList.contains('section-tab')) {
      document.querySelectorAll('.section-tab').forEach((b) => b.classList.toggle('active', b === t));
      document.querySelectorAll('.section').forEach((s) => s.classList.toggle('hidden', s.dataset.section !== t.dataset.section));
    } else if (t.classList.contains('tab')) {
      const form = t.closest('.form');
      form.querySelectorAll(':scope > .tabbar > .tab').forEach((b) => b.classList.toggle('active', b === t));
      form.querySelectorAll(':scope > .tabpage').forEach((p) => p.classList.toggle('hidden', p.dataset.page !== t.dataset.tab));
    } else return;
    update();
  });
  document.addEventListener('input', (e) => { touch(e.target); update(); });
  document.addEventListener('change', (e) => { touch(e.target); update(); });

  const state = vscode.getState();
  const typed = (state && state.typed) || {};
  const touched = (state && state.touched) || {};
  for (const section of document.querySelectorAll('.section')) {
    const values = typed[section.dataset.name] || {};
    const keys = touched[section.dataset.name] || [];
    for (const f of own(section, '.field')) if (keys.includes(f.dataset.key)) fill(f, values[f.dataset.key]);
  }
  const tab = state && document.querySelector('.section-tab[data-section="' + state.section + '"]');
  if (tab) tab.click(); else update();
})();
`;
