// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Who uses what, through Show Call Hierarchy (Shift+Alt+H): on a
 * ComponentType, the Components built from it (incoming) and then their
 * bindings; on a Component, its type, traits, workflow and project
 * (outgoing). Answers "what breaks if I change this type?".
 */
import * as vscode from 'vscode';
import { isMap, isPair, isScalar, parseAllDocuments, type Node as YamlNode, type Pair } from 'yaml';
import type { ApiClientManager } from '../api/apiClient';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import { buildResourceUri } from '../filesystem/fileSystemProvider';
import type { GitOpsRepoIndex } from '../gitops/repoIndex';
import { collectionPathParams, kindSpec } from '../kinds/registry';
import { symbolKind } from '../search/workspaceSymbols';

export interface Ref {
  kind: string;
  name: string;
}

export interface Resource extends Ref {
  namespace?: string;
  body: Record<string, unknown>;
}

const LISTED = ['Component', 'Workload', 'ReleaseBinding', 'ComponentRelease', 'Project', 'Environment', 'Resource', 'Endpoint', 'ProjectReleaseBinding'];
const CACHE_MS = 30_000;

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const plain = (name: string) => name.slice(name.lastIndexOf('/') + 1);

function refOf(v: unknown, fallbackKind: string): Ref | undefined {
  if (typeof v === 'string' && v) return { kind: fallbackKind, name: v };
  const o = v as { kind?: unknown; name?: unknown } | undefined;
  return str(o?.name) ? { kind: str(o?.kind) ?? fallbackKind, name: o!.name as string } : undefined;
}

/** The resources a resource refers to. */
export function referencesOf(r: { kind: string; body: Record<string, unknown> }): Ref[] {
  const spec = (r.body.spec ?? {}) as Record<string, unknown>;
  const owner = (spec.owner ?? {}) as Record<string, unknown>;
  const out: Array<Ref | undefined> = [];
  if (str(owner.projectName) && r.kind !== 'Project') out.push({ kind: 'Project', name: owner.projectName as string });
  if (str(owner.componentName) && r.kind !== 'Component') out.push({ kind: 'Component', name: owner.componentName as string });
  switch (r.kind) {
    case 'Component':
      out.push(refOf(spec.componentType, 'ComponentType'), refOf(spec.workflow, 'Workflow'));
      for (const t of Array.isArray(spec.traits) ? spec.traits : []) out.push(refOf(t, 'Trait'));
      break;
    case 'ReleaseBinding':
      out.push(refOf(spec.environment, 'Environment'), refOf(spec.releaseName, 'ComponentRelease'));
      break;
    case 'ProjectReleaseBinding':
      out.push(refOf(spec.environment, 'Environment'));
      break;
    case 'Project':
      out.push(refOf((spec.deploymentPipelineRef as { name?: unknown } | undefined)?.name, 'DeploymentPipeline'), refOf(spec.type, 'ProjectType'));
      break;
    case 'Environment':
      out.push(refOf(spec.dataPlaneRef, 'DataPlane'));
      break;
    case 'Resource':
    case 'Endpoint':
      out.push(refOf(spec.type, r.kind === 'Resource' ? 'ResourceType' : 'EndpointType'));
      break;
  }
  return out.filter((x): x is Ref => !!x).map((x) => ({ kind: x.kind, name: plain(x.name) }));
}

/** Whether `ref` points at `target` (a Trait reference matches a ClusterTrait of that name only when it says so). */
export function pointsAt(ref: Ref, target: Ref): boolean {
  return ref.kind === target.kind && plain(ref.name) === target.name;
}

/** What uses `target`, among `all`. */
export function incoming(target: Ref, all: Resource[]): Resource[] {
  return all.filter((r) => !(r.kind === target.kind && r.name === target.name) && referencesOf(r).some((ref) => pointsAt(ref, target)));
}

/** The resource at the cursor: a reference value under it, else the document's own resource. */
export function refAt(text: string, offset: number): Ref | undefined {
  for (const doc of parseAllDocuments(text)) {
    const [start, , end] = doc.range;
    if (offset < start || offset > end) continue;
    const found = pairAt(doc.contents as YamlNode | null, offset, []);
    if (found) return found;
    const js = doc.toJS() as { kind?: string; metadata?: { name?: string } } | null;
    return js?.kind && js.metadata?.name ? { kind: js.kind, name: js.metadata.name } : undefined;
  }
  return undefined;
}

const FIELD_KINDS: Record<string, string> = {
  projectName: 'Project', componentName: 'Component', environment: 'Environment', releaseName: 'ComponentRelease',
};

function pairAt(node: YamlNode | null, offset: number, parents: Pair[]): Ref | undefined {
  if (!node || !isMap(node)) {
    if (node && 'items' in node && Array.isArray((node as { items: unknown[] }).items)) {
      for (const item of (node as { items: YamlNode[] }).items) {
        const r = pairAt(item, offset, parents);
        if (r) return r;
      }
    }
    return undefined;
  }
  for (const pair of node.items) {
    if (!isPair(pair) || !isScalar(pair.key)) continue;
    const value = pair.value as YamlNode | null;
    const range = value && 'range' in value ? value.range : undefined;
    if (!range || offset < (pair.key.range?.[0] ?? 0) || offset > range[1]) continue;
    const key = String(pair.key.value);
    if (isScalar(value)) {
      if (FIELD_KINDS[key] && typeof value.value === 'string') return { kind: FIELD_KINDS[key], name: value.value };
      if (key === 'name' && typeof value.value === 'string') {
        const kindPair = node.items.find((p) => isPair(p) && isScalar(p.key) && p.key.value === 'kind');
        const kind = kindPair && isScalar((kindPair as Pair).value) ? String(((kindPair as Pair).value as { value: unknown }).value) : undefined;
        const parentKey = parents.length ? String((parents[parents.length - 1].key as { value?: unknown })?.value) : '';
        const implied = { componentType: 'ComponentType', workflow: 'Workflow', traits: 'Trait', type: 'ProjectType', dataPlaneRef: 'DataPlane', deploymentPipelineRef: 'DeploymentPipeline' }[parentKey];
        if (parentKey !== 'metadata' && (kind || implied)) return { kind: kind ?? implied!, name: plain(value.value) };
      }
      return undefined;
    }
    return pairAt(value, offset, [...parents, pair]);
  }
  return undefined;
}

class Item extends vscode.CallHierarchyItem {
  constructor(readonly ref: Ref, readonly namespace: string | undefined, uri: vscode.Uri, line: number) {
    const r = new vscode.Range(line, 0, line, 0);
    super(symbolKind(ref.kind), ref.name, `${ref.kind}${namespace ? ` · ${namespace}` : ''}`, uri, r, r);
  }
}

export class OwnershipHierarchy implements vscode.CallHierarchyProvider {
  private cache: { at: number; ns: string; items: Resource[] } | undefined;

  constructor(
    private readonly apiClientManager: ApiClientManager,
    private readonly authProvider: OccConfigAuthProvider,
    private readonly repoIndex?: GitOpsRepoIndex,
  ) {}

  prepareCallHierarchy(document: vscode.TextDocument, position: vscode.Position): vscode.CallHierarchyItem | undefined {
    const ref = refAt(document.getText(), document.offsetAt(position));
    return ref ? this.item(ref) : undefined;
  }

  async provideCallHierarchyIncomingCalls(item: vscode.CallHierarchyItem): Promise<vscode.CallHierarchyIncomingCall[]> {
    const target = (item as Item).ref;
    if (!target) return [];
    const users = incoming(target, await this.resources());
    return users.map((r) => new vscode.CallHierarchyIncomingCall(this.item(r, r.namespace), [item.range]));
  }

  async provideCallHierarchyOutgoingCalls(item: vscode.CallHierarchyItem): Promise<vscode.CallHierarchyOutgoingCall[]> {
    const source = (item as Item).ref;
    if (!source) return [];
    const all = await this.resources();
    const self = all.find((r) => r.kind === source.kind && r.name === source.name);
    if (!self) return [];
    return referencesOf(self).map((ref) => new vscode.CallHierarchyOutgoingCall(this.item(ref, self.namespace), [item.range]));
  }

  /** An item that opens the repository file declaring the resource, else the cluster's copy. */
  private item(ref: Ref, namespace = this.namespace()): Item {
    const entry = this.repoIndex?.find(ref.kind, ref.name, namespace)[0] ?? this.repoIndex?.find(ref.kind, ref.name)[0];
    if (entry) return new Item(ref, namespace, entry.uri, entry.line);
    const spec = kindSpec(ref.kind);
    const uri = spec?.nodeType
      ? buildResourceUri({ label: ref.name, type: spec.nodeType, contextValue: spec.nodeType, namespace, resourceName: ref.name, childrenMode: 'none' })
      : vscode.Uri.from({ scheme: 'untitled', path: `${ref.kind}-${ref.name}` });
    return new Item(ref, spec?.scope === 'cluster' ? undefined : namespace, uri, 0);
  }

  private namespace(): string {
    return this.authProvider.getContextInfo()?.namespace ?? 'default';
  }

  private async resources(): Promise<Resource[]> {
    const ns = this.namespace();
    if (this.cache && this.cache.ns === ns && Date.now() - this.cache.at < CACHE_MS) return this.cache.items;
    const client = await this.apiClientManager.getClient();
    if (!client) return [];
    const lists = await Promise.all(
      LISTED.map(async (kind) => {
        const spec = kindSpec(kind);
        if (!spec) return [];
        try {
          const { data, error } = (await client.GET(spec.collectionPath as never, { params: { path: collectionPathParams(spec, ns) } } as never)) as {
            data?: { items?: Array<Record<string, unknown> & { metadata?: { name?: string; namespace?: string } }> }; error?: unknown;
          };
          if (error) return [];
          return (data?.items ?? []).filter((i) => i.metadata?.name).map((body) => ({ kind, name: body.metadata!.name!, namespace: body.metadata?.namespace ?? ns, body }));
        } catch {
          return [];
        }
      }),
    );
    this.cache = { at: Date.now(), ns, items: lists.flat() };
    return this.cache.items;
  }
}
