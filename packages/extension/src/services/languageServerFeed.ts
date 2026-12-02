// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { buildResourceUri } from '../filesystem/fileSystemProvider';
import type { ResourceNodeData } from '../treeView/types';
import type { ManagedLanguageClient } from './occLanguageServer';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import type { ApiClientManager } from '../api/apiClient';
import {
  collectionPathParams,
  itemPathParams,
  kindSpec,
  PARAMETER_SCHEMA_KINDS,
  REFERENCE_TARGET_KINDS,
  referenceName,
  type KindSpec,
} from '../kinds/registry';
import { log } from '../logging/logger';

type Client = NonNullable<Awaited<ReturnType<ApiClientManager['getClient']>>>;
type Item = { metadata?: { name?: string; namespace?: string }; spec?: Record<string, unknown> };

/**
 * Lists a kind's resources. Resolves to undefined when the list fails
 * (e.g. 403), so callers can tell "none exist" from "unknown".
 */
async function listItems(client: Client, spec: KindSpec, ns: string | undefined): Promise<Item[] | undefined> {
  // Kinds served under a parent (release lines) have no namespace-wide list.
  if ((spec.scope === 'namespace' && !ns) || spec.parent) return undefined;
  try {
    const { data, error } = await client.GET(spec.collectionPath as never, {
      params: { path: collectionPathParams(spec, ns) },
    } as never);
    if (error) return undefined;
    const items = (data as { items?: unknown } | undefined)?.items;
    return Array.isArray(items) ? items as Item[] : undefined;
  } catch {
    return undefined;
  }
}

const itemName = (i: Item) => i.metadata?.name;

/**
 * Fetch names of every reference-target kind and push them to the language
 * server for value completions and reference checks, in the form references
 * use (component types as `<workloadType>/<name>`). A kind whose list
 * failed is left out, which tells the server not to check against it.
 */
export async function pushResourceNames(
  langClient: ManagedLanguageClient,
  apiClientManager: ApiClientManager,
  authProvider: OccConfigAuthProvider,
  current: () => boolean = () => true,
  navigation?: {contextId: string | null; namespace: string | null; generation: number},
  /** Names declared in the workspace's GitOps repository, by kind. */
  repoNames?: (namespace: string | undefined) => Record<string, string[]>,
  /** Also send component, project and resource details (the bundled server's scoped completions). */
  options: { details?: boolean } = {},
): Promise<void> {
  try {
    const client = await apiClientManager.getClient();
    if (!client || !current()) return;
    const ns = authProvider.getContextInfo()?.namespace;
    const resources: Record<string, string[]> = {};
    const fetched = new Map<string, Promise<Item[] | undefined>>();
    const itemsFor = (kind: string) => {
      if (!fetched.has(kind)) {
        const spec = kindSpec(kind);
        fetched.set(kind, spec ? listItems(client, spec, ns) : Promise.resolve(undefined));
      }
      return fetched.get(kind)!;
    };

    await Promise.allSettled([
      ...REFERENCE_TARGET_KINDS.map(async (kind) => {
        const spec = kindSpec(kind);
        const items = spec && (await itemsFor(kind));
        if (items) {
          resources[kind] = items.flatMap((i) => {
            const name = itemName(i);
            return name ? [referenceName(kind, name, i.spec?.workloadType)] : [];
          });
        }
      }),
      // Releases grouped by component for scoped completions
      (async () => {
        const spec = kindSpec('ComponentRelease');
        for (const item of (spec && (await itemsFor('ComponentRelease'))) ?? []) {
          const compName = (item.spec?.owner as { componentName?: string } | undefined)?.componentName;
          const relName = itemName(item);
          if (relName && compName) (resources[`ComponentRelease:${compName}`] ??= []).push(relName);
        }
      })(),
      // Names scoped by the field that selects them: components of a project, releases of a
      // project or resource, endpoints of a component, keys of a SecretReference, and on 1.4
      // the release lines of a component and the releases of an endpoint.
      (async () => {
        const [components, projectReleases, resourceReleases, resourceItems, workloads, secretRefs, endpointReleases] = await Promise.all(
          ['Component', 'ProjectRelease', 'ResourceRelease', 'Resource', 'Workload', 'SecretReference', 'EndpointRelease'].map(itemsFor),
        );
        const group = (key: string, ...names: string[]) => { (resources[key] ??= []).push(...names); };
        const owner = (i: Item, field: string) => {
          const v = (i.spec?.owner as Record<string, unknown> | undefined)?.[field];
          return typeof v === 'string' && v ? v : undefined;
        };
        for (const i of components ?? []) { const p = owner(i, 'projectName'); const n = itemName(i); if (p && n) group(`Component:${p}`, n); }
        for (const i of projectReleases ?? []) { const p = owner(i, 'projectName'); const n = itemName(i); if (p && n) group(`ProjectRelease:${p}`, n); }
        for (const i of resourceReleases ?? []) { const r = owner(i, 'resourceName'); const n = itemName(i); if (r && n) group(`ResourceRelease:${r}`, n); }
        for (const i of resourceItems ?? []) { const p = owner(i, 'projectName'); const n = itemName(i); if (p && n) group(`Resource:${p}`, n); }
        for (const i of workloads ?? []) {
          const c = owner(i, 'componentName');
          const endpoints = i.spec?.endpoints;
          if (c && endpoints && typeof endpoints === 'object') group(`WorkloadEndpoint:${c}`, ...Object.keys(endpoints));
          // Each release line has its own Workload, so they also tell a component's lines.
          const line = owner(i, 'releaseLine');
          if (c && line && !resources[`ReleaseLine:${c}`]?.includes(line)) group(`ReleaseLine:${c}`, line);
        }
        for (const i of endpointReleases ?? []) { const e = owner(i, 'endpointName'); const n = itemName(i); if (e && n) group(`EndpointRelease:${e}`, n); }
        for (const i of secretRefs ?? []) {
          const n = itemName(i);
          const data = i.spec?.data;
          if (n && Array.isArray(data)) {
            resources[`SecretReferenceKey:${n}`] = data.flatMap((d) => (typeof d?.secretKey === 'string' ? [d.secretKey] : []));
          }
        }
      })(),
      // Authorization actions for roles (spec.actions) and binding conditions.
      client.GET('/api/v1/authz/actions').then((r) => {
        if (Array.isArray(r.data)) resources.AuthzAction = r.data.map((a) => a.name).filter((n): n is string => !!n);
      }),
      client.GET('/api/v1/namespaces').then((r) => {
        if (r.data) resources['Namespace'] = (r.data.items ?? []).map(itemName).filter((n): n is string => !!n);
      }),
    ]);

    // Resources declared in Git but not synced yet are valid references too. Only kinds the
    // cluster could list are merged, so a kind we can't check still never warns.
    for (const [kind, names] of Object.entries(repoNames?.(ns) ?? {})) {
      if (resources[kind]) resources[kind] = [...new Set([...resources[kind], ...names])];
    }

    log.debug(`Pushing resource names to language server: ${Object.entries(resources).map(([k, v]) => `${k}(${v.length})`).join(', ')}`);
    if (current() && langClient.isRunning()) await langClient.sendNotification('openchoreo/updateResources', resources);
    if (options.details && current() && langClient.isRunning()) {
      await langClient.sendNotification('openchoreo/updateResourceDetails', await resourceDetails(itemsFor));
    }
    if (navigation?.contextId && current() && langClient.isRunning()) {
      const locations: Array<Record<string, unknown>> = [];
      const completeKinds: string[] = [];
      for (const [kind, pending] of fetched) {
        const spec = kindSpec(kind);
        if (!spec?.nodeType) continue;
        const items = await pending;
        if (!items) continue;
        completeKinds.push(kind);
        for (const item of items) {
          if (!item.metadata?.name) continue;
          const namespace = spec.scope === 'namespace' ? item.metadata.namespace ?? ns : undefined;
          if (spec.scope === 'namespace' && !namespace) continue;
          const node = { type: spec.nodeType, label: item.metadata.name, resourceName: item.metadata.name, namespace } as ResourceNodeData;
          locations.push({
            kind, name: item.metadata.name, namespace,
            componentName: (item.spec?.owner as { componentName?: string } | undefined)?.componentName,
            workloadType: typeof item.spec?.workloadType === 'string' ? item.spec.workloadType : undefined,
            uri: buildResourceUri(node, navigation.contextId).toString(),
          });
        }
      }
      if (current() && langClient.isRunning()) {
        await langClient.sendNotification('openchoreo/updateResourceLocations', { ...navigation, resources: locations, completeKinds });
      }
    }
  } catch {
    log.debug('Could not refresh cluster resource-name suggestions.');
  }
}

type Reference = { kind?: string; name: string };
const reference = (v: unknown): Reference | undefined =>
  v && typeof v === 'object' && typeof (v as { name?: unknown }).name === 'string'
    ? { kind: typeof (v as { kind?: unknown }).kind === 'string' ? (v as { kind: string }).kind : undefined, name: (v as { name: string }).name }
    : undefined;

/**
 * What completions need beyond names: each component's type, workflow and
 * traits (for a ReleaseBinding's environment configs), each project's,
 * resource's and endpoint's type (for their bindings' environment configs).
 */
async function resourceDetails(itemsFor: (kind: string) => Promise<Item[] | undefined>) {
  const [components, projects, resourceItems, endpoints] = await Promise.all(['Component', 'Project', 'Resource', 'Endpoint'].map(itemsFor));
  const owner = (i: Item, field: string) => {
    const v = (i.spec?.owner as Record<string, unknown> | undefined)?.[field];
    return typeof v === 'string' ? v : undefined;
  };
  const byName = <T>(items: Item[] | undefined, map: (i: Item) => T) =>
    Object.fromEntries((items ?? []).flatMap((i) => (itemName(i) ? [[itemName(i)!, map(i)]] : [])));
  return {
    components: byName(components, (i) => ({
      project: owner(i, 'projectName'),
      componentType: reference(i.spec?.componentType),
      workflow: reference(i.spec?.workflow),
      traits: Array.isArray(i.spec?.traits)
        ? (i.spec!.traits as unknown[]).flatMap((t) => {
          const ref = reference(t);
          const instanceName = (t as { instanceName?: unknown }).instanceName;
          return ref ? [{ ...ref, instanceName: typeof instanceName === 'string' ? instanceName : undefined }] : [];
        })
        : [],
    })),
    projects: byName(projects, (i) => ({ type: reference(i.spec?.type) })),
    resources: byName(resourceItems, (i) => ({ project: owner(i, 'projectName'), type: reference(i.spec?.type) })),
    endpoints: byName(endpoints, (i) => ({ project: owner(i, 'projectName'), type: reference(i.spec?.type) })),
  };
}

/**
 * Fetch the `parameters` / `environmentConfigs` openAPIV3Schema of every
 * type-like resource (component/project/resource types, traits, workflows)
 * and push them for cross-document completions.
 */
export async function pushResourceSchemas(
  langClient: ManagedLanguageClient,
  apiClientManager: ApiClientManager,
  authProvider: OccConfigAuthProvider,
  current: () => boolean = () => true,
): Promise<void> {
  try {
    const client = await apiClientManager.getClient();
    if (!client || !current()) {
      log.debug('pushResourceSchemas: no API client');
      return;
    }
    const ns = authProvider.getContextInfo()?.namespace;

    // { kind: { resourceName: { parameters?, environmentConfigs? } } }
    const schemas: Record<string, Record<string, { parameters?: unknown; environmentConfigs?: unknown }>> = {};
    await Promise.allSettled(
      PARAMETER_SCHEMA_KINDS.map(async (spec) => {
        const items = await listItems(client, spec, ns);
        if (!items) return;
        const byName: (typeof schemas)[string] = {};
        for (const item of items) {
          const name = itemName(item);
          const s = item.spec as
            | { parameters?: { openAPIV3Schema?: unknown }; environmentConfigs?: { openAPIV3Schema?: unknown } }
            | undefined;
          if (name && s) {
            byName[name] = {
              parameters: s.parameters?.openAPIV3Schema,
              environmentConfigs: s.environmentConfigs?.openAPIV3Schema,
            };
          }
        }
        schemas[spec.kind] = byName;
        // Schemas with $refs/$defs: the server's resolved copy (vendor extensions kept) is what developers fill in.
        if (spec.schemaPath) {
          const unresolved = Object.entries(byName).filter(([, v]) => needsResolution(v.parameters)).map(([name]) => name);
          await pool(unresolved, 6, async (name) => {
            const resolved = await fetchResolvedSchema(client, spec, ns, name);
            if (resolved) byName[name] = { ...byName[name], parameters: resolved };
          });
        }
      }),
    );

    const total = Object.values(schemas).reduce((sum, m) => sum + Object.keys(m).length, 0);
    log.debug(`Pushing resource schemas: ${total} total — ${Object.entries(schemas).map(([k, m]) => `${k}(${Object.keys(m).length})`).join(', ')}`);
    if (current() && langClient.isRunning()) await langClient.sendNotification('openchoreo/updateResourceSchemas', schemas);
  } catch {
    log.debug('Could not refresh cluster schema suggestions.');
  }
}

/** Whether a schema uses references the language server would otherwise resolve itself. */
export function needsResolution(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false;
  return /"(\$ref|\$defs|allOf)"\s*:/.test(JSON.stringify(schema));
}

/** The server's resolved parameters schema of a type (GET …/{name}/schema), or undefined. */
export async function fetchResolvedSchema(client: Client, spec: KindSpec, ns: string | undefined, name: string): Promise<unknown> {
  try {
    const { data, error } = (await client.GET(spec.schemaPath as never, { params: { path: itemPathParams(spec, ns, name) } } as never)) as { data?: unknown; error?: unknown };
    if (error || !data || typeof data !== 'object') return undefined;
    const d = data as { type?: unknown; properties?: unknown };
    return d.type || d.properties ? data : undefined;
  } catch {
    return undefined;
  }
}

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await run(items[next++]);
  }));
}
