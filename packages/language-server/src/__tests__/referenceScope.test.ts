// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { loadSchemas } from '../schemas/schemaLoader';
import { validateDocument } from '../validation/validator';
import { documentNamespace, effectiveNames, isClusterScoped, suggestionNames } from '../validation/referenceScope';
import { getCompletionItems } from '../completion/completionProvider';
import { sameFileNames } from '../completion/context';
import { isolatedDocuments } from '../documents';

const schemas = loadSchemas(path.resolve(__dirname, '../../../../schemas'));

const pipeline = (namespace: string, target = 'staging') => [
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: DeploymentPipeline',
  'metadata:',
  '  name: standard',
  `  namespace: ${namespace}`,
  'spec:',
  '  promotionPaths:',
  '    - sourceEnvironmentRef:',
  '        name: development',
  '      targetEnvironmentRefs:',
  `        - name: ${target}`,
].join('\n');

/** Diagnostics the way the server makes them: per document, with its namespace's names. */
function check(text: string, cluster: Record<string, string[]>, clusterNamespace: string, repository?: Record<string, Record<string, string[]>>) {
  const file = TextDocument.create('file:///x.yaml', 'yaml', 1, text);
  const parts = isolatedDocuments(file);
  const sameFile = parts.length > 1 ? sameFileNames(file) : {};
  return parts.flatMap(({ document, kind, start, end }) => {
    const ns = documentNamespace(text.slice(start, end));
    const names = effectiveNames({ cluster, clusterNamespace, repository, sameFile }, ns);
    return validateDocument(document.getText(), schemas[kind as keyof typeof schemas]!, file, names, ns ?? clusterNamespace).map((d) => d.message);
  });
}

describe('reference checks by namespace', () => {
  const cluster = { Environment: ['development', 'production'], DeploymentPipeline: ['default'], ClusterDataPlane: ['shared'] };

  it('name the namespace a missing reference was looked for in', () => {
    expect(check(pipeline('default'), cluster, 'default')).toEqual(["Environment 'staging' not found in namespace 'default'"]);
  });

  it('do not check a document in another namespace against the context namespace', () => {
    expect(check(pipeline('acme-retail'), cluster, 'default')).toEqual([]);
  });

  it('accept what the repository declares for the document namespace, not yet on the cluster', () => {
    expect(check(pipeline('default'), cluster, 'default', { default: { Environment: ['staging'] } })).toEqual([]);
    expect(check(pipeline('default'), cluster, 'default', { 'acme-retail': { Environment: ['staging'] } })).toHaveLength(1);
  });

  it('accept resources the same file declares', () => {
    const env = ['apiVersion: openchoreo.dev/v1alpha1', 'kind: Environment', 'metadata:', '  name: staging', '  namespace: default', 'spec: {}'].join('\n');
    expect(check(`${env}\n---\n${pipeline('default')}`, cluster, 'default')).toEqual([]);
  });

  it('keep checking cluster-scoped kinds whatever the document namespace', () => {
    expect(isClusterScoped('ClusterDataPlane')).toBe(true);
    expect(isClusterScoped('Environment')).toBe(false);
    expect(effectiveNames({ cluster, clusterNamespace: 'default' }, 'acme-retail')).toEqual({ ClusterDataPlane: ['shared'] });
  });

  it('read metadata.namespace only from metadata', () => {
    expect(documentNamespace('kind: X\nmetadata:\n  name: a\n  namespace: "acme" # team\nspec:\n  namespace: other\n')).toBe('acme');
    expect(documentNamespace('kind: X\nmetadata:\n  name: a\nspec:\n  namespace: other\n')).toBeUndefined();
  });
});

describe('suggestions by namespace', () => {
  it('offer the repository names of the document namespace, and not the context namespace list', () => {
    const names = suggestionNames({ cluster: { Environment: ['development'], ClusterTrait: ['autoscaler'] }, clusterNamespace: 'default', repository: { 'acme-retail': { Environment: ['qa'] } } }, 'acme-retail');
    expect(names).toEqual({ ClusterTrait: ['autoscaler'], Environment: ['qa'] });
  });

  it('complete environments from the right namespace in a pipeline', () => {
    const text = pipeline('acme-retail', '');
    const doc = TextDocument.create('file:///p.yaml', 'yaml', 1, text);
    const items = getCompletionItems(doc, { line: 10, character: text.split('\n')[10].length }, schemas.DeploymentPipeline!, { Environment: ['development'] }, 'DeploymentPipeline', {}, {
      file: doc, scope: { namespace: 'default', repository: { 'acme-retail': { Environment: ['qa'] } } },
    });
    const labels = items.map((i) => (typeof i.label === 'string' ? i.label : ''));
    expect(labels).toContain('qa');
    expect(labels).not.toContain('development');
  });
});
