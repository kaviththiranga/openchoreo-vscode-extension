// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getHoverInfo } from '../hover/hoverProvider';
import { labels, schemas, yaml } from './complete';

/** A ComponentType whose first resource template has `lines` (indented under template:). */
const template = (...lines: string[]) => yaml('ComponentType', 'spec:', '  workloadType: deployment', '  resources:', '    - id: main', '      template:', ...lines.map((l) => `        ${l}`));

describe('Kubernetes templates', () => {
  it('a template without a kind offers apiVersion, kind, metadata and spec, then the known kinds', () => {
    expect(labels(template('|'))).toEqual(['apiVersion', 'kind', 'metadata', 'spec']);
    expect(labels(template('kind: |'))).toEqual(expect.arrayContaining(['Deployment', 'Service', 'ConfigMap', 'ExternalSecret', 'HTTPRoute', 'Workflow']));
  });

  it("a Deployment's fields, down to containers and env, never status", () => {
    const deployment = (...lines: string[]) => template('apiVersion: apps/v1', 'kind: Deployment', ...lines);
    expect(labels(deployment('|'))).toEqual(['metadata', 'spec']);
    expect(labels(deployment('spec:', '  |'))).toEqual(expect.arrayContaining(['replicas', 'selector', 'template', 'strategy']));
    expect(labels(deployment('spec:', '  template:', '    spec:', '      containers:', '        - |'))).toEqual(expect.arrayContaining(['name', 'image', 'ports', 'env', 'resources']));
    expect(labels(deployment('spec:', '  template:', '    spec:', '      containers:', '        - name: app', '          env:', '            - |'))).toEqual(expect.arrayContaining(['name', 'value', 'valueFrom']));
    expect(labels(deployment('metadata:', '  |'))).toEqual(expect.arrayContaining(['name', 'namespace', 'labels', 'annotations']));
  });

  it('the apiVersion that goes with the kind', () => {
    expect(labels(template('kind: Deployment', 'apiVersion: |'))).toEqual(['apps/v1']);
  });

  it('the CRDs OpenChoreo templates use: ExternalSecret, HTTPRoute, Argo Workflow', () => {
    expect(labels(template('apiVersion: external-secrets.io/v1', 'kind: ExternalSecret', 'spec:', '  |'))).toEqual(expect.arrayContaining(['secretStoreRef', 'target', 'data', 'refreshInterval']));
    expect(labels(template('apiVersion: gateway.networking.k8s.io/v1', 'kind: HTTPRoute', 'spec:', '  |'))).toEqual(expect.arrayContaining(['parentRefs', 'hostnames', 'rules']));
    const wf = yaml('ClusterWorkflow', 'spec:', '  runTemplate:', '    apiVersion: argoproj.io/v1alpha1', '    kind: Workflow', '    spec:', '      |');
    expect(labels(wf)).toEqual(expect.arrayContaining(['entrypoint', 'templates', 'arguments']));
  });

  it("a trait's creates", () => {
    expect(labels(yaml('Trait', 'spec:', '  creates:', '    - template:', '        apiVersion: v1', '        kind: PersistentVolumeClaim', '        spec:', '          |')))
      .toEqual(expect.arrayContaining(['accessModes', 'resources', 'storageClassName']));
  });

  it('CEL still completes inside template values', () => {
    expect(labels(template('apiVersion: v1', 'kind: ConfigMap', 'metadata:', '  name: ${metadata.|}'))).toContain('componentName');
  });

  it('hover shows the Kubernetes documentation and where it is from', () => {
    const text = template('apiVersion: apps/v1', 'kind: Deployment', 'spec:', '  replicas: 2');
    const doc = TextDocument.create('file:///t.yaml', 'yaml', 1, text);
    const line = text.split('\n').findIndex((l) => l.includes('replicas'));
    const h = getHoverInfo(doc, { line, character: 11 }, schemas.ComponentType!, { kind: 'ComponentType' });
    const value = h && typeof h.contents === 'object' && 'value' in h.contents ? h.contents.value : '';
    expect(value).toContain('`integer`');
    expect(value).toContain('*From Kubernetes apps/v1 Deployment*');
  });
});
