// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Kubernetes resources a ReleaseBinding rendered, as they are on the
 * data plane: the objects OpenChoreo applied (not the pods and replica sets
 * they own), without status and server-set fields, so two environments can be
 * compared.
 */
import { stringify } from 'yaml';
import type { ReleaseResourceTree } from './releaseBindingService';

const SERVER_METADATA = ['uid', 'resourceVersion', 'generation', 'creationTimestamp', 'managedFields', 'ownerReferences', 'selfLink', 'deletionTimestamp'];
const SERVER_ANNOTATIONS = ['kubectl.kubernetes.io/last-applied-configuration', 'deployment.kubernetes.io/revision'];

/** The rendered objects of a binding, by plane, sorted by kind and name. */
export function renderedObjects(releases: ReleaseResourceTree[]): Array<Record<string, unknown>> {
  return releases
    .flatMap((release) => release.nodes.filter((n) => !n.parentRefs?.length).map((n) => clean(n.object)))
    .sort((a, b) => key(a).localeCompare(key(b)));
}

const key = (o: Record<string, unknown>) => `${o.kind}/${(o.metadata as { name?: string } | undefined)?.name ?? ''}`;

function clean(object: Record<string, unknown>): Record<string, unknown> {
  const { status: _status, ...rest } = object;
  const metadata = { ...(rest.metadata as Record<string, unknown> | undefined) };
  for (const field of SERVER_METADATA) delete metadata[field];
  const annotations = { ...(metadata.annotations as Record<string, string> | undefined) };
  for (const a of SERVER_ANNOTATIONS) delete annotations[a];
  if (Object.keys(annotations).length) metadata.annotations = annotations;
  else delete metadata.annotations;
  return { ...rest, metadata };
}

/** The objects as one multi-document YAML file, with a header naming where they came from. */
export function renderedYaml(objects: Array<Record<string, unknown>>, header: string): string {
  const body = objects.map((o) => stringify(o, { lineWidth: 0 })).join('---\n');
  return `# ${header}\n${body || '# Nothing rendered yet.\n'}`;
}
