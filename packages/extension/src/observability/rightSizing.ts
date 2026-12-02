// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Right-sizing as a Quick Fix: on a `cpu:` or `memory:` request or limit in a
 * ReleaseBinding (or a Component's parameters), offer the FinOps adapter's
 * recommendation for that component and environment, with what it saves.
 */
import * as vscode from 'vscode';
import { parseAllDocuments } from 'yaml';
import { formatMoney } from './charts';
import type { ObserverClient, Recommendation } from './observerClient';

export interface ResourceField { resource: 'cpu' | 'memory'; bound: 'requests' | 'limits'; valueStart: number; valueEnd: number; value: string }

/** The cpu/memory request or limit on a line, judging the parent key by indentation. */
export function fieldAt(lines: string[], line: number): ResourceField | undefined {
  const m = /^(\s*)(cpu|memory):\s*["']?([^"'\s#]+)/.exec(lines[line] ?? '');
  if (!m) return undefined;
  const indent = m[1].length;
  for (let i = line - 1; i >= 0; i--) {
    const p = /^(\s*)([A-Za-z]+):\s*$/.exec(lines[i]);
    if (!p || p[1].length >= indent) continue;
    if (p[2] !== 'requests' && p[2] !== 'limits') return undefined;
    const valueStart = lines[line].indexOf(m[3], m[1].length + m[2].length + 1);
    return { resource: m[2] as 'cpu' | 'memory', bound: p[2], valueStart, valueEnd: valueStart + m[3].length, value: m[3] };
  }
  return undefined;
}

/** The component and environment of the document holding `offset`. */
export function bindingAt(text: string, offset: number): { namespace?: string; project?: string; component: string; environment?: string } | undefined {
  for (const doc of parseAllDocuments(text)) {
    if (offset < doc.range[0] || offset > doc.range[2]) continue;
    const js = doc.toJS() as { kind?: string; metadata?: { name?: string; namespace?: string }; spec?: { environment?: string; owner?: { projectName?: string; componentName?: string } } } | null;
    if (js?.kind === 'ReleaseBinding' && js.spec?.owner?.componentName) {
      return { namespace: js.metadata?.namespace, project: js.spec.owner.projectName, component: js.spec.owner.componentName, environment: js.spec.environment };
    }
    if (js?.kind === 'Component' && js.metadata?.name) return { namespace: js.metadata.namespace, project: js.spec?.owner?.projectName, component: js.metadata.name };
  }
  return undefined;
}

/** The recommended value for a field, and the monthly saving of the whole recommendation. */
export function suggestion(field: ResourceField, rec: Recommendation): { value: string; saving: number } | undefined {
  const key = `${field.resource}${field.bound === 'requests' ? 'Request' : 'Limit'}` as 'cpuRequest' | 'cpuLimit' | 'memoryRequest' | 'memoryLimit';
  const value = rec.recommendation[key];
  if (!value || value === field.value) return undefined;
  const saving = (rec.current.cpuCost + rec.current.memoryCost) - (rec.recommendation.cpuCost + rec.recommendation.memoryCost);
  return { value, saving };
}

export class RightSizingActions implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix];
  private cache = new Map<string, { at: number; value: Promise<Recommendation[]> }>();

  constructor(private readonly observer: Pick<ObserverClient, 'recommendations'>, private readonly namespace: () => string | undefined) {}

  async provideCodeActions(document: vscode.TextDocument, range: vscode.Range): Promise<vscode.CodeAction[]> {
    const lines = document.getText().split('\n');
    const field = fieldAt(lines, range.start.line);
    if (!field) return [];
    const target = bindingAt(document.getText(), document.offsetAt(range.start));
    if (!target) return [];
    const namespace = target.namespace ?? this.namespace();
    if (!namespace) return [];
    const environments = target.environment ? [target.environment] : [];
    if (!environments.length) return [];
    const recs = await this.recommendations(namespace, target.project, target.component, environments[0]);
    const rec = recs.find((r) => r.component === target.component);
    const s = rec && suggestion(field, rec);
    if (!s) return [];
    const action = new vscode.CodeAction(
      `Set ${field.resource} ${field.bound === 'requests' ? 'request' : 'limit'} to ${s.value} (recommended${s.saving > 0.005 ? `, saves about ${formatMoney(s.saving * 30)}/month` : ''})`,
      vscode.CodeActionKind.QuickFix,
    );
    action.edit = new vscode.WorkspaceEdit();
    action.edit.replace(document.uri, new vscode.Range(range.start.line, field.valueStart, range.start.line, field.valueEnd), s.value);
    action.isPreferred = true;
    return [action];
  }

  private recommendations(namespace: string, project: string | undefined, component: string, environment: string): Promise<Recommendation[]> {
    const key = `${namespace}/${project}/${component}/${environment}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.value;
    const end = new Date();
    // Costs per day: the recommendation's costs cover one day of usage.
    const value = this.observer.recommendations({ namespace, project, component, environment }, new Date(end.getTime() - 86_400_000), end).catch(() => []);
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }
}
