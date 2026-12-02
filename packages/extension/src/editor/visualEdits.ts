// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Edits the visual editors make to YAML, on the one document they edit:
 * promotion paths of a DeploymentPipeline, and a Component's parameters.
 * Comments and the layout of everything else stay as they are.
 */
import { isMap, isSeq, parseDocument, type Document, type YAMLMap } from 'yaml';
import { chunks } from '../gitops/clusterQuickDiff';

/** The index of the first document of `kind` in a file, and the file's documents. */
export function findChunk(text: string, kind: string): { parts: string[]; index: number } | undefined {
  const parts = chunks(text);
  const index = parts.findIndex((p) => new RegExp(`^kind:\\s*["']?${kind}["']?\\s*$`, 'm').test(p) && /^apiVersion:\s*["']?openchoreo\.dev\//m.test(p));
  return index < 0 ? undefined : { parts, index };
}

/** Run `edit` on one document of the file; returns the new file text. */
export function editChunk(text: string, kind: string, edit: (doc: Document) => void): string {
  const found = findChunk(text, kind);
  if (!found) throw new Error(`No ${kind} in this file.`);
  const raw = found.parts[found.index];
  const separator = /\n---\s*$/.test(raw) ? raw.slice(raw.lastIndexOf('\n---')) : '';
  const body = separator ? raw.slice(0, raw.length - separator.length) : raw;
  const doc = parseDocument(body);
  edit(doc);
  const out = String(doc).replace(/\n$/, '');
  found.parts[found.index] = `${out}${separator}`;
  return found.parts.join('\n');
}

export interface PipelineGraph { environments: string[]; edges: Array<[string, string]> }

export function pipelineGraph(spec: unknown): PipelineGraph {
  const paths = ((spec as { promotionPaths?: unknown[] } | undefined)?.promotionPaths ?? []) as Array<{ sourceEnvironmentRef?: { name?: string }; targetEnvironmentRefs?: Array<{ name?: string }> }>;
  const edges: Array<[string, string]> = [];
  for (const p of paths) {
    const source = p.sourceEnvironmentRef?.name;
    if (!source) continue;
    for (const t of p.targetEnvironmentRefs ?? []) if (t.name) edges.push([source, t.name]);
  }
  const environments = [...new Set(paths.map((p) => p.sourceEnvironmentRef?.name).filter((n): n is string => !!n).concat(edges.map((e) => e[1])))];
  return { environments, edges };
}

/** Environments in promotion order: each after everything that promotes into it. */
export function promotionOrder(graph: PipelineGraph): string[][] {
  const column = new Map(graph.environments.map((e) => [e, 0]));
  for (let pass = 0; pass < graph.environments.length; pass++) {
    let moved = false;
    for (const [s, t] of graph.edges) {
      if ((column.get(t) ?? 0) < (column.get(s) ?? 0) + 1 && (column.get(s) ?? 0) + 1 < graph.environments.length) { column.set(t, (column.get(s) ?? 0) + 1); moved = true; }
    }
    if (!moved) break;
  }
  const columns: string[][] = [];
  for (const e of graph.environments) (columns[column.get(e) ?? 0] ??= []).push(e);
  return columns.map((c) => c ?? []);
}

const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

export function addPromotion(text: string, source: string, target: string): string {
  if (!NAME.test(source) || !NAME.test(target)) throw new Error('Environment names are lowercase letters, digits and dashes.');
  if (source === target) throw new Error('An environment cannot promote to itself.');
  return editChunk(text, 'DeploymentPipeline', (doc) => {
    if (!doc.hasIn(['spec', 'promotionPaths'])) doc.setIn(['spec', 'promotionPaths'], doc.createNode([]));
    const paths = doc.getIn(['spec', 'promotionPaths']);
    if (!isSeq(paths)) throw new Error('spec.promotionPaths is not a list.');
    const path = paths.items.find((p) => isMap(p) && (p as YAMLMap).getIn(['sourceEnvironmentRef', 'name']) === source) as YAMLMap | undefined;
    if (!path) {
      paths.add(doc.createNode({ sourceEnvironmentRef: { name: source }, targetEnvironmentRefs: [{ name: target }] }));
      return;
    }
    if (!path.has('targetEnvironmentRefs')) path.set('targetEnvironmentRefs', doc.createNode([]));
    const targets = path.get('targetEnvironmentRefs');
    if (!isSeq(targets)) throw new Error('targetEnvironmentRefs is not a list.');
    if (targets.items.some((t) => isMap(t) && (t as YAMLMap).get('name') === target)) return;
    targets.add(doc.createNode({ name: target }));
  });
}

export function removePromotion(text: string, source: string, target: string): string {
  return editChunk(text, 'DeploymentPipeline', (doc) => {
    const paths = doc.getIn(['spec', 'promotionPaths']);
    if (!isSeq(paths)) return;
    const index = paths.items.findIndex((p) => isMap(p) && (p as YAMLMap).getIn(['sourceEnvironmentRef', 'name']) === source);
    if (index < 0) return;
    const path = paths.items[index] as YAMLMap;
    const targets = path.get('targetEnvironmentRefs');
    if (isSeq(targets)) targets.items = targets.items.filter((t) => !(isMap(t) && (t as YAMLMap).get('name') === target));
    if (!isSeq(targets) || targets.items.length === 0) paths.items.splice(index, 1);
  });
}

const deepEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The parameters to write: what the form holds, minus defaults the resource
 * didn't set before (so opening the editor and changing one field doesn't
 * write every default into the file).
 */
export function pruneDefaults(values: unknown, defaults: unknown, original: unknown): unknown {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return values;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
    const orig = original && typeof original === 'object' ? (original as Record<string, unknown>)[k] : undefined;
    const def = defaults && typeof defaults === 'object' ? (defaults as Record<string, unknown>)[k] : undefined;
    if (orig === undefined && deepEqual(v, def)) continue;
    const pruned = v && typeof v === 'object' && !Array.isArray(v) ? pruneDefaults(v, def, orig) : v;
    if (orig === undefined && pruned && typeof pruned === 'object' && !Array.isArray(pruned) && !Object.keys(pruned).length) continue;
    out[k] = pruned;
  }
  return out;
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Change only the keys whose values differ, so comments on the others stay. */
function apply(doc: Document, path: string[], next: unknown, prev: unknown): void {
  if (isPlain(next) && isPlain(prev)) {
    for (const [k, v] of Object.entries(next)) apply(doc, [...path, k], v, prev[k]);
    for (const k of Object.keys(prev)) if (!(k in next)) doc.deleteIn([...path, k]);
    return;
  }
  if (!deepEqual(next, prev)) doc.setIn(path, doc.createNode(next));
}

export function setComponentParameters(text: string, parameters: Record<string, unknown>): string {
  return editChunk(text, 'Component', (doc) => {
    const node = doc.getIn(['spec', 'parameters'], true) as { toJSON?: () => unknown } | undefined;
    const before = node && typeof node.toJSON === 'function' ? node.toJSON() : undefined;
    if (!Object.keys(parameters).length) {
      if (doc.hasIn(['spec', 'parameters'])) doc.deleteIn(['spec', 'parameters']);
      return;
    }
    if (!isPlain(before)) doc.setIn(['spec', 'parameters'], doc.createNode(parameters));
    else apply(doc, ['spec', 'parameters'], parameters, before);
  });
}
