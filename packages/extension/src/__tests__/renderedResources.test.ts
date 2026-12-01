// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { parseAllDocuments } from 'yaml';
import { renderedObjects, renderedYaml } from '../services/renderedResources';

const node = (kind: string, name: string, extra: Record<string, unknown> = {}, parent?: string) => ({
  version: 'v1', kind, name, uid: `${kind}-${name}`, ...(parent ? { parentRefs: [{ uid: parent }] } : {}),
  object: {
    apiVersion: 'v1', kind,
    metadata: {
      name, namespace: 'dp-default-shop-dev', uid: 'u', resourceVersion: '7', creationTimestamp: 'now', managedFields: [{}],
      labels: { app: name }, annotations: { 'kubectl.kubernetes.io/last-applied-configuration': '{}' },
    },
    spec: { replicas: 1 }, status: { ready: true }, ...extra,
  },
});

describe('rendered resources', () => {
  const tree = [{
    name: 'api-dev', targetPlane: 'dataplane' as const,
    nodes: [node('Service', 'api'), node('Deployment', 'api'), node('ReplicaSet', 'api-1', {}, 'Deployment-api'), node('Pod', 'api-1-x', {}, 'ReplicaSet-api-1')],
  }];

  it('keeps the objects OpenChoreo applied, sorted, without status and server-set fields', () => {
    const objects = renderedObjects(tree);
    expect(objects.map((o) => o.kind)).toEqual(['Deployment', 'Service']);
    expect(objects[0]).toEqual({ apiVersion: 'v1', kind: 'Deployment', metadata: { name: 'api', namespace: 'dp-default-shop-dev', labels: { app: 'api' } }, spec: { replicas: 1 } });
  });

  it('writes one YAML document per object under a header', () => {
    const text = renderedYaml(renderedObjects(tree), 'Rendered by ReleaseBinding api-dev');
    expect(text.startsWith('# Rendered by ReleaseBinding api-dev\n')).toBe(true);
    expect(parseAllDocuments(text).map((d) => d.get('kind'))).toEqual(['Deployment', 'Service']);
    expect(renderedYaml([], 'x')).toContain('Nothing rendered yet');
  });
});
