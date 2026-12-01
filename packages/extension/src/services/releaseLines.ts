// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Release lines (OpenChoreo 1.4): named series of releases of one component.
 * Every component has the implicit `main` line; ReleaseBindings, Workloads and
 * ComponentReleases of another line name it in `spec.owner.releaseLine`.
 */
import type { ApiClientManager } from '../api/apiClient';

type Client = NonNullable<Awaited<ReturnType<ApiClientManager['getClient']>>>;
type Owned = { spec?: { owner?: { releaseLine?: string } } } | undefined;

export const MAIN_LINE = 'main';

/** The line a binding, workload or release belongs to. */
export function lineOf(resource: unknown): string {
  return (resource as Owned)?.spec?.owner?.releaseLine || MAIN_LINE;
}

/** True when `resource` belongs to `line` (resources without a line belong to main). */
export function onLine(resource: unknown, line: string | undefined): boolean {
  return lineOf(resource) === (line || MAIN_LINE);
}

/** Name for a new ReleaseBinding of a line in an environment. */
export function newBindingName(component: string, environment: string, line: string | undefined): string {
  return line && line !== MAIN_LINE ? `${component}-${line}-${environment}` : `${component}-${environment}`;
}

/** The `spec.owner` of a resource on a line: no `releaseLine` for main. */
export function lineOwner(project: string, component: string, line: string | undefined): Record<string, string> {
  return { projectName: project, componentName: component, ...(line && line !== MAIN_LINE ? { releaseLine: line } : {}) };
}

/**
 * A component's release lines, main first, or undefined when the control
 * plane has no release lines (before 1.4).
 */
export async function listReleaseLines(client: Client, namespace: string, component: string): Promise<string[] | undefined> {
  try {
    const { data, error } = await client.GET('/api/v1/namespaces/{namespaceName}/components/{componentName}/releaselines' as never, {
      params: { path: { namespaceName: namespace, componentName: component } },
    } as never) as { data?: { items?: Array<{ metadata?: { name?: string } }> }; error?: unknown };
    if (error || !data) return undefined;
    const names = (data.items ?? []).map((l) => l.metadata?.name).filter((n): n is string => !!n);
    return [MAIN_LINE, ...names.filter((n) => n !== MAIN_LINE)];
  } catch {
    return undefined;
  }
}
