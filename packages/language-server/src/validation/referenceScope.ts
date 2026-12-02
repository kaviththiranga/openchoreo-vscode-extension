// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which names a document's references are checked against. The cluster's
 * names come from the occ context's namespace, so a document in another
 * namespace (a GitOps repository often holds several) must not be checked
 * against them for namespaced kinds. Resources the repository declares for
 * the document's namespace, and those declared in the same file, count too.
 */

/** Kinds that live outside namespaces: their names are the same whatever the document's namespace. */
export function isClusterScoped(kind: string): boolean {
  return kind.startsWith('Cluster') || kind === 'Namespace' || kind === 'AuthzAction';
}

/** metadata.namespace of a single YAML document, read from its text. */
export function documentNamespace(text: string): string | undefined {
  const meta = /^metadata:[ \t]*\r?\n((?:[ \t]+.*\r?\n?)*)/m.exec(text);
  const ns = meta && /^[ \t]+namespace:[ \t]*["']?([a-z0-9][-a-z0-9]*)["']?[ \t]*(?:#.*)?$/m.exec(meta[1]);
  return ns?.[1];
}

export interface NameSources {
  /** Names listed from the cluster (and the repository) for `clusterNamespace`. */
  cluster: Record<string, string[]>;
  clusterNamespace?: string;
  /** Names the repository declares, by namespace ('' for documents without one). */
  repository?: Record<string, Record<string, string[]>>;
  /** Names declared by the file's other documents. */
  sameFile?: Record<string, string[]>;
}

/**
 * The names to suggest in a document: like effectiveNames, but the
 * repository's names for the document's namespace are offered even for kinds
 * the cluster list doesn't cover (they're valid choices whatever the cluster has).
 */
export function suggestionNames(sources: NameSources, docNamespace: string | undefined): Record<string, string[]> {
  const out = effectiveNames({ ...sources, sameFile: undefined }, docNamespace);
  const repo = sources.repository?.[docNamespace ?? sources.clusterNamespace ?? ''] ?? {};
  for (const [kind, names] of Object.entries(repo)) out[kind] = [...new Set([...(out[kind] ?? []), ...names])];
  return out;
}

/**
 * The names to check a document's references against. A kind is only checked
 * when the cluster could list it (a missing kind means "can't tell"); for a
 * namespaced kind in another namespace than the cluster list's, it is left
 * out, since that namespace's cluster resources aren't known.
 */
export function effectiveNames(sources: NameSources, docNamespace: string | undefined): Record<string, string[]> {
  const otherNamespace = !!docNamespace && !!sources.clusterNamespace && docNamespace !== sources.clusterNamespace;
  const out: Record<string, string[]> = {};
  for (const [kind, names] of Object.entries(sources.cluster)) {
    if (otherNamespace && !isClusterScoped(kind)) continue;
    out[kind] = names;
  }
  const extra = [
    sources.repository?.[docNamespace ?? sources.clusterNamespace ?? ''] ?? {},
    sources.repository?.[''] ?? {},
    sources.sameFile ?? {},
  ];
  for (const more of extra) {
    for (const [kind, names] of Object.entries(more)) {
      if (out[kind]) out[kind] = [...new Set([...out[kind], ...names])];
    }
  }
  return out;
}
