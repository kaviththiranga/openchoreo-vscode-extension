// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getCompletionItems } from '../completion/completionProvider';
import { loadSchemas } from '../schemas/schemaLoader';
import { validateDocument } from '../validation/validator';

const schemas = loadSchemas(path.resolve(__dirname, '../../../../schemas'));

const objectSchema = (...keys: string[]) => ({
  openAPIV3Schema: {
    type: 'object',
    properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])),
  },
});

const resourceSchemas = {
  ClusterProjectType: { default: { parameters: objectSchema('teamName', 'costCenter').openAPIV3Schema } },
  // Same name, different kind — must not leak into Project completions.
  ClusterComponentType: { default: { parameters: objectSchema('replicas').openAPIV3Schema } },
  ClusterTrait: {
    storage: { parameters: objectSchema('volumeName', 'mountPath').openAPIV3Schema },
    ingress: { parameters: objectSchema('host').openAPIV3Schema },
  },
};

/** Completions at the `|` marker. */
function complete(textWithCursor: string, kind: string) {
  const offset = textWithCursor.indexOf('|');
  const text = textWithCursor.replace('|', '');
  const doc = TextDocument.create('file:///x.yaml', 'yaml', 1, text);
  const schema = schemas[kind as keyof typeof schemas] ?? null;
  return getCompletionItems(doc, doc.positionAt(offset), schema, {}, kind as never, resourceSchemas)
    .map((i) => i.label);
}

describe('cross-document parameter completions', () => {
  it('offer the ProjectType parameters for Project spec.parameters (1.3)', () => {
    const labels = complete(
      [
        'apiVersion: openchoreo.dev/v1alpha1',
        'kind: Project',
        'metadata:',
        '  name: shop',
        'spec:',
        '  type:',
        '    kind: ClusterProjectType',
        '    name: default',
        '  parameters:',
        '    |',
      ].join('\n'),
      'Project',
    );
    expect(labels).toEqual(expect.arrayContaining(['teamName', 'costCenter']));
    expect(labels).not.toContain('replicas');
  });

  it('offer only the parameters of the trait under the cursor', () => {
    const labels = complete(
      [
        'apiVersion: openchoreo.dev/v1alpha1',
        'kind: Component',
        'metadata:',
        '  name: api',
        'spec:',
        '  traits:',
        '    - name: ingress',
        '      kind: ClusterTrait',
        '      instanceName: public',
        '    - name: storage',
        '      kind: ClusterTrait',
        '      instanceName: data',
        '      parameters:',
        '        |',
      ].join('\n'),
      'Component',
    );
    expect(labels).toEqual(expect.arrayContaining(['volumeName', 'mountPath']));
    expect(labels).not.toContain('host');
  });
});

describe('reference checks', () => {
  const env = [
    'apiVersion: openchoreo.dev/v1alpha1',
    'kind: Environment',
    'metadata:',
    '  name: dev',
    '  namespace: default',
    'spec:',
    '  dataPlaneRef:',
    '    kind: ClusterDataPlane',
    '    name: shared',
  ].join('\n');
  const run = (names: Record<string, string[]>) =>
    validateDocument(env, schemas.Environment!, TextDocument.create('file:///e.yaml', 'yaml', 1, env), names)
      .map((d) => d.message);

  it('skip a reference whose kinds were not all loaded', () => {
    // DataPlane names known, ClusterDataPlane list failed (absent) → no false warning.
    expect(run({ DataPlane: ['local'], Namespace: ['default'] })).toEqual([]);
  });

  it('flag a reference missing from the kind it names', () => {
    expect(run({ DataPlane: ['local'], ClusterDataPlane: ['other'], Namespace: ['default'] })).toContain(
      "ClusterDataPlane 'shared' not found in current namespace",
    );
  });

  it('check only the kind next to the name', () => {
    // A DataPlane called "shared" does not satisfy kind: ClusterDataPlane.
    expect(run({ DataPlane: ['shared'], ClusterDataPlane: ['other'], Namespace: ['default'] })).toContain(
      "ClusterDataPlane 'shared' not found in current namespace",
    );
    expect(run({ DataPlane: ['local'], ClusterDataPlane: ['shared'], Namespace: ['default'] })).toEqual([]);
  });

  it('skip names given as CEL expressions', () => {
    const workflow = [
      'apiVersion: openchoreo.dev/v1alpha1',
      'kind: Workflow',
      'metadata:',
      '  name: build',
      'spec:',
      '  externalRefs:',
      '    - id: git',
      '      apiVersion: openchoreo.dev/v1alpha1',
      '      kind: SecretReference',
      '      name: ${parameters.repository.secretRef}',
      '  runTemplate: {}',
    ].join('\n');
    const messages = validateDocument(workflow, schemas.Workflow!, TextDocument.create('file:///w.yaml', 'yaml', 1, workflow), { SecretReference: ['git-token'] })
      .map((d) => d.message);
    expect(messages.filter((m) => m.includes('not found'))).toEqual([]);
  });

  it('match a Component type given as workloadType/name', () => {
    const component = [
      'apiVersion: openchoreo.dev/v1alpha1',
      'kind: Component',
      'metadata:',
      '  name: greeter',
      'spec:',
      '  owner:',
      '    projectName: shop',
      '  componentType:',
      '    kind: ClusterComponentType',
      '    name: deployment/service',
    ].join('\n');
    const check = (types: string[]) =>
      validateDocument(component, schemas.Component!, TextDocument.create('file:///c.yaml', 'yaml', 1, component), {
        ComponentType: [], ClusterComponentType: types, Project: ['shop'],
      }).map((d) => d.message);
    // The extension sends component types in the form references use.
    expect(check(['deployment/service', 'deployment/worker'])).toEqual([]);
    expect(check(['deployment/worker'])).toContain("ClusterComponentType 'deployment/service' not found in current namespace");
    // Same name, other workload type: not the type the Component asks for.
    expect(check(['cronjob/service'])).toContain("ClusterComponentType 'deployment/service' not found in current namespace");
  });
});

describe('Component type parameters', () => {
  it('offer the parameters of a type named workloadType/name', () => {
    const doc = [
      'apiVersion: openchoreo.dev/v1alpha1',
      'kind: Component',
      'metadata:',
      '  name: link-expiry',
      'spec:',
      '  componentType:',
      '    kind: ClusterComponentType',
      '    name: cronjob/default',
      '  parameters:',
      '    |',
    ].join('\n');
    expect(complete(doc, 'Component')).toContain('replicas');
  });
});
