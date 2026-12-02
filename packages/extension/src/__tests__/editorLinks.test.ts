// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { findLinks, imageUrl, referenceUrl } from '../editor/documentLinks';
import { statusText } from '../editor/languageStatus';

describe('YAML links', () => {
  it('link kinds to their API reference', () => {
    expect(referenceUrl('DeploymentPipeline')).toBe('https://openchoreo.dev/docs/reference/api/platform/deployment-pipeline');
    expect(referenceUrl('Endpoint')).toBeUndefined();
  });

  it('link images to their registry', () => {
    expect(imageUrl('nginx:1.25')).toBe('https://hub.docker.com/_/nginx');
    expect(imageUrl('bitnami/redis:7')).toBe('https://hub.docker.com/r/bitnami/redis');
    expect(imageUrl('ghcr.io/openchoreo/samples/greeter-service:latest')).toBe('https://github.com/openchoreo/samples/pkgs/container/samples%2Fgreeter-service');
    expect(imageUrl('quay.io/prometheus/node-exporter@sha256:abc123')).toBe('https://quay.io/repository/prometheus/node-exporter');
    expect(imageUrl('registry.local:5000/team/api:1')).toBeUndefined();
    expect(imageUrl('${parameters.image}')).toBeUndefined();
  });

  it('find links only in OpenChoreo YAML', () => {
    const text = [
      'apiVersion: openchoreo.dev/v1alpha1',
      'kind: Workload',
      'spec:',
      '  container:',
      '    image: nginx:1.25',
      '  repository: git@github.com:acme/shop.git',
    ].join('\n');
    expect(findLinks(text).map((l) => [l.line, text.split('\n')[l.line].slice(l.start, l.end), l.target])).toEqual([
      [1, 'Workload', 'https://openchoreo.dev/docs/reference/api/application/workload'],
      [4, 'nginx:1.25', 'https://hub.docker.com/_/nginx'],
      [5, 'git@github.com:acme/shop.git', 'https://github.com/acme/shop'],
    ]);
    expect(findLinks('kind: Deployment\nimage: nginx')).toEqual([]);
  });
});

describe('language status', () => {
  it('says the version, the server and the session', () => {
    expect(statusText({ version: '1.4.0-m.3', setting: 'auto', backend: 'bundled', context: 'vps', namespace: 'default' }))
      .toEqual({ text: 'OpenChoreo 1.4', detail: 'bundled language server · vps · default', severity: 'ok' });
    expect(statusText({ version: '1.3', setting: '1.3', backend: 'occ' }).text).toBe('OpenChoreo 1.3 (set)');
    expect(statusText({ setting: 'auto' })).toMatchObject({ text: 'OpenChoreo 1.3', detail: 'language server not running · not connected', severity: 'warning' });
  });
});
