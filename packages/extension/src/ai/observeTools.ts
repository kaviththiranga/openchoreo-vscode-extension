// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Chat tools that let an agent finish what it starts: wait for a deployment
 * to be ready (or say why it isn't), read a component's runtime logs with the
 * editor's login, and see the portal form a type's schema produces.
 */
import type { ApiClientManager } from '../api/apiClient';
import { formModel, schemaSections, type Field } from '../editor/portalForm';
import { deploymentOutcome, type BindingLike } from '../notifications/activityFollower';
import type { ObserverClient } from '../observability/observerClient';

export interface FollowInput { namespace?: string; component: string; environment: string; releaseLine?: string; timeoutSeconds?: number }
export interface LogsInput { namespace?: string; project?: string; component: string; environment: string; minutes?: number; search?: string; limit?: number }

interface Binding extends BindingLike {
  metadata?: { name?: string; generation?: number };
  spec?: { environment?: string; releaseName?: string; owner?: { componentName?: string; releaseLine?: string } };
  status?: { conditions?: Array<{ type?: string; status?: string; reason?: string; message?: string; observedGeneration?: number }> };
}

/** The binding of a component in an environment, on a line (main by default). */
export function pickBinding(items: Binding[], input: Pick<FollowInput, 'component' | 'environment' | 'releaseLine'>): Binding | undefined {
  return items.find((b) => b.spec?.environment === input.environment && (b.spec?.owner?.releaseLine ?? 'main') === (input.releaseLine ?? 'main'));
}

/** Wait until the binding is ready or stuck; poll every few seconds, up to the timeout. */
export async function followDeployment(
  api: ApiClientManager,
  input: FollowInput & { namespace: string },
  cancelled: () => boolean,
  sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)),
): Promise<string> {
  const client = await api.getClient();
  if (!client) throw new Error('Not connected to OpenChoreo. Ask the user to log in.');
  const deadline = Date.now() + Math.min(Math.max(input.timeoutSeconds ?? 300, 10), 900) * 1000;
  let last = '';
  for (;;) {
    const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/releasebindings', {
      params: { path: { namespaceName: input.namespace }, query: { component: input.component } },
    });
    const binding = pickBinding((data?.items ?? []) as Binding[], input);
    if (!binding) return `No ReleaseBinding for ${input.component} in ${input.environment}${input.releaseLine ? ` (line ${input.releaseLine})` : ''}. It isn't deployed there.`;
    const result = deploymentOutcome(binding);
    const release = binding.spec?.releaseName ? ` with release ${binding.spec.releaseName}` : '';
    if (result.outcome === 'succeeded') return `${input.component} is ready in ${input.environment}${release} (ReleaseBinding ${binding.metadata?.name}).`;
    if (result.outcome === 'failed') {
      return `The deployment of ${input.component} to ${input.environment}${release} is stuck: ${result.reason}${result.message ? ` — ${result.message}` : ''}. It won't recover without a change; read the binding's conditions or the runtime logs.`;
    }
    last = result.reason ? `${result.reason}${result.message ? ` — ${result.message}` : ''}` : 'waiting for the controller';
    if (Date.now() > deadline || cancelled()) return `${input.component} is not ready in ${input.environment} yet (${last}). Check again later.`;
    await sleep(5_000);
  }
}

export async function queryLogs(observer: Pick<ObserverClient, 'logs'>, input: LogsInput & { namespace: string }): Promise<string> {
  const minutes = Math.min(Math.max(input.minutes ?? 30, 1), 7 * 24 * 60);
  const limit = Math.min(Math.max(input.limit ?? 200, 1), 1000);
  const end = new Date();
  const { lines, total } = await observer.logs(
    { namespace: input.namespace, project: input.project, component: input.component, environment: input.environment },
    new Date(end.getTime() - minutes * 60_000), end, input.search, limit,
  );
  const scope = `${input.component} in ${input.environment}, last ${minutes} min${input.search ? `, matching "${input.search}"` : ''}`;
  if (!lines.length) return `No runtime logs for ${scope}.`;
  return [`${lines.length}${total > lines.length ? ` of ${total}` : ''} log lines for ${scope} (oldest first):`, '```', ...lines.map((l) => `${l.timestamp ?? ''} ${l.log}`.trim()), '```'].join('\n');
}

function describeField(f: Field, indent = ''): string[] {
  const facts = [
    f.type,
    f.required ? 'required' : undefined,
    f.default !== undefined ? `default ${JSON.stringify(f.default)}` : undefined,
    f.enum ? `one of ${f.enum.map((e) => JSON.stringify(e)).join(', ')}` : undefined,
    f.picker ? `portal field ${f.picker}` : f.widget && f.widget !== 'select' && f.widget !== 'checkbox' ? `${f.widget} widget` : undefined,
    f.minimum !== undefined || f.maximum !== undefined ? `range ${f.minimum ?? '…'}–${f.maximum ?? '…'}` : undefined,
    f.pattern ? `pattern ${f.pattern}` : undefined,
  ].filter(Boolean).join(', ');
  const line = `${indent}- **${f.label}** (\`${f.key}\`): ${facts}${f.description ? ` — ${f.description}` : ''}`;
  const children = f.children?.flatMap((c) => describeField(c, `${indent}  `)) ?? [];
  const item = f.item && (f.item.children?.length || f.item.type !== 'string') ? describeField({ ...f.item, label: `each ${f.type === 'map' ? 'value' : 'item'}`, key: f.type === 'map' ? '<key>' : '[]' }, `${indent}  `) : [];
  return [line, ...children, ...item];
}

/** The portal form of each schema section of a resource, as text an agent can check. */
export function describeForm(resource: Record<string, unknown> | undefined, section?: string): string {
  const sections = schemaSections(resource).filter((s) => !section || s.name === section);
  if (!sections.length) return 'This resource has no openAPIV3Schema to show as a portal form.';
  const kind = String(resource?.kind ?? 'resource');
  const name = String((resource?.metadata as { name?: string } | undefined)?.name ?? '');
  return sections.map((s) => {
    const model = formModel(s.schema);
    const groups = [...new Set(model.fields.map((f) => f.section ?? 'General'))];
    const body = groups.length > 1
      ? groups.flatMap((g) => [`### ${g}`, ...model.fields.filter((f) => (f.section ?? 'General') === g).flatMap((f) => describeField(f))])
      : model.fields.flatMap((f) => describeField(f));
    return [`## ${kind} ${name}: ${s.name}`, ...(model.fields.length ? body : ['No fields: the portal shows an empty form.']), ...model.warnings.map((w) => `Warning: ${w}`)].join('\n');
  }).join('\n\n');
}
