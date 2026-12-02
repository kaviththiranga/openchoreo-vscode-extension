// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Links into the editor: `vscode://KavithLokuhewage.openchoreo-unofficial/<action>?…`
 * opens a resource, a build's logs, a component's runtime logs or its source,
 * from the portal, a chat message or a link a teammate shared. Copy Link makes them.
 */
import * as vscode from 'vscode';
import { kindSpec, kindSpecForNode } from '../kinds/registry';
import type { ResourceNodeData } from '../treeView/types';

export const EXTENSION_ID = 'KavithLokuhewage.openchoreo-unofficial';

export type LinkAction = 'open' | 'logs' | 'runtime-logs' | 'clone';

export interface LinkTarget {
  action: LinkAction;
  kind?: string;
  name?: string;
  namespace?: string;
  project?: string;
  component?: string;
  environment?: string;
}

const ACTIONS: readonly LinkAction[] = ['open', 'logs', 'runtime-logs', 'clone'];
const NAME = /^[a-z0-9]([-a-z0-9.~]*[a-z0-9])?$/;

/** What a link asks for, or an error that says what is wrong with it. */
export function parseLink(uri: { path: string; query: string }): LinkTarget {
  const action = uri.path.replace(/^\/+|\/+$/g, '') as LinkAction;
  if (!ACTIONS.includes(action)) throw new Error(`Unknown OpenChoreo link "${uri.path}". Known: ${ACTIONS.join(', ')}.`);
  const params = new URLSearchParams(uri.query);
  const target: LinkTarget = { action };
  for (const key of ['kind', 'name', 'namespace', 'project', 'component', 'environment'] as const) {
    const value = params.get(key)?.trim();
    if (!value) continue;
    // Names only: a link must not smuggle paths or query strings into API routes.
    if (key !== 'kind' && !NAME.test(value)) throw new Error(`Invalid ${key} "${value}" in the link.`);
    if (key === 'kind' && !/^[A-Za-z]+$/.test(value)) throw new Error(`Invalid kind "${value}" in the link.`);
    target[key] = value;
  }
  const need = (...keys: Array<keyof LinkTarget>) => {
    const missing = keys.filter((k) => !target[k]);
    if (missing.length) throw new Error(`The ${action} link needs ${missing.join(', ')}.`);
  };
  if (action === 'open') {
    need('kind', 'name');
    const spec = kindSpec(target.kind!);
    if (!spec?.nodeType) throw new Error(`Links can't open ${target.kind} resources.`);
    if (spec.scope === 'namespace') need('namespace');
  }
  if (action === 'logs') need('namespace', 'name');
  if (action === 'runtime-logs' || action === 'clone') need('namespace', 'project', 'component');
  return target;
}

/** The tree node a link stands for, as the commands expect it. */
export function linkNode(target: LinkTarget): ResourceNodeData {
  const base = { childrenMode: 'none' as const, namespace: target.namespace, project: target.project, component: target.component };
  switch (target.action) {
    case 'open': {
      const type = kindSpec(target.kind!)!.nodeType!;
      return { ...base, label: target.name!, type, contextValue: type, resourceName: target.name };
    }
    case 'logs':
      return { ...base, label: target.name!, type: 'workflow-run', contextValue: 'workflow-run', resourceName: target.name };
    default:
      return { ...base, label: target.component!, type: 'component', contextValue: 'component', resourceName: target.component };
  }
}

/** A link to a tree node, for the editor this extension runs in (vscode, cursor, …). */
export function linkFor(node: ResourceNodeData, scheme = vscode.env.uriScheme): string | undefined {
  const params = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && params.set(k, v);
  let action: LinkAction = 'open';
  if (node.type === 'workflow-run') {
    action = 'logs';
    set('name', node.resourceName);
  } else {
    const spec = kindSpecForNode(node.type);
    if (!spec || !node.resourceName) return undefined;
    set('kind', spec.kind);
    set('name', node.resourceName);
  }
  set('namespace', node.namespace);
  set('project', node.project);
  set('component', node.component);
  return `${scheme}://${EXTENSION_ID}/${action}?${params.toString()}`;
}

export function registerUriHandler(context: vscode.ExtensionContext, resolveNode: (arg: unknown) => ResourceNodeData | undefined): void {
  context.subscriptions.push(
    vscode.window.registerUriHandler({
      async handleUri(uri: vscode.Uri) {
        let target: LinkTarget;
        try {
          target = parseLink(uri);
        } catch (err) {
          void vscode.window.showErrorMessage(err instanceof Error ? err.message : String(err));
          return;
        }
        const node = linkNode(target);
        const command = {
          open: 'openchoreo.openResource',
          logs: 'openchoreo.viewWorkflowRunLogs',
          'runtime-logs': 'openchoreo.followRuntimeLogs',
          clone: 'openchoreo.cloneSource',
        }[target.action];
        await vscode.commands.executeCommand(command, node);
      },
    }),
    vscode.commands.registerCommand('openchoreo.copyLink', async (arg: unknown) => {
      const node = resolveNode(arg);
      const link = node && linkFor(node);
      if (!link) {
        void vscode.window.showInformationMessage('No link for this item.');
        return;
      }
      await vscode.env.clipboard.writeText(link);
      void vscode.window.showInformationMessage('Link copied. It opens this in VS Code for anyone with the OpenChoreo extension.');
    }),
  );
}
