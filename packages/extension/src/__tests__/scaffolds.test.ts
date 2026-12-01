// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import * as YAML from 'yaml';
import { withName, CRD_KIND_TO_SCAFFOLD, cleanCrdForWriting, scaffoldTemplate } from '../services/yamlService';
import { kindSpec } from '../kinds/registry';

const server = (major: number, minor: number) => (m: number, n: number) =>
  major > m || (major === m && minor >= n);

describe('scaffoldTemplate', () => {
  it('includes the required project type on OpenChoreo 1.3+', () => {
    const doc = YAML.parse(scaffoldTemplate('Project', server(1, 3))!);
    expect(doc.spec.type).toEqual({ kind: 'ClusterProjectType', name: 'default' });
  });

  it('omits the project type for older servers that reject it', () => {
    const doc = YAML.parse(scaffoldTemplate('Project', server(1, 2))!);
    expect(doc.spec.type).toBeUndefined();
  });

  it('falls back to the plain template for kinds without versions', () => {
    expect(scaffoldTemplate('Trait', server(1, 3))).toBe(CRD_KIND_TO_SCAFFOLD.Trait);
  });

  it('names the Component type and build workflow as OpenChoreo 1.2+ requires', () => {
    const doc = YAML.parse(scaffoldTemplate('Component', server(1, 4))!);
    const schema = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../schemas/component.json'), 'utf8'));
    const pattern = new RegExp(schema.properties.spec.properties.componentType.properties.name.pattern);
    expect(doc.spec.componentType).toEqual({ kind: 'ClusterComponentType', name: 'deployment/service' });
    expect(doc.spec.componentType.name).toMatch(pattern);
    // One of the ClusterWorkflows OpenChoreo installs, with its required repository.url.
    expect(doc.spec.workflow).toMatchObject({ kind: 'ClusterWorkflow', name: 'dockerfile-builder' });
    expect(doc.spec.workflow.parameters.repository.url).toMatch(/^https:\/\//);
  });

  it.each(['ComponentType', 'ClusterComponentType'])('%s template allows an installed ClusterWorkflow', (kind) => {
    const doc = YAML.parse(CRD_KIND_TO_SCAFFOLD[kind].replace(/\{\{\w+\}\}/g, 'x'));
    expect(doc.spec.allowedWorkflows).toEqual([{ kind: 'ClusterWorkflow', name: 'dockerfile-builder' }]);
  });

  it.each(Object.keys(CRD_KIND_TO_SCAFFOLD))('%s template is valid YAML for a creatable kind', (kind) => {
    const doc = YAML.parse(CRD_KIND_TO_SCAFFOLD[kind].replace(/\{\{\w+\}\}/g, 'x'));
    expect(doc.kind).toBe(kind);
    expect(kindSpec(kind)?.create).toBe(true);
  });
});

describe('cleanCrdForWriting', () => {
  it('drops status, server-set metadata and the last-applied annotation, keeping labels and spec', () => {
    const binding = {
      apiVersion: 'openchoreo.dev/v1alpha1',
      kind: 'ReleaseBinding',
      metadata: {
        name: 'api-production',
        namespace: 'default',
        uid: 'u1',
        creationTimestamp: '2026-11-26T23:06:39Z',
        resourceVersion: '7',
        labels: { 'openchoreo.dev/component': 'api' },
        annotations: { 'kubectl.kubernetes.io/last-applied-configuration': '{}' },
      },
      spec: { environment: 'production', releaseName: 'api-2' },
      status: { conditions: [] },
    };
    expect(cleanCrdForWriting(binding)).toEqual({
      apiVersion: 'openchoreo.dev/v1alpha1',
      kind: 'ReleaseBinding',
      metadata: { name: 'api-production', namespace: 'default', labels: { 'openchoreo.dev/component': 'api' } },
      spec: { environment: 'production', releaseName: 'api-2' },
    });
  });
});

describe('scaffold names', () => {
  it('sets metadata.name, not a nested name', () => {
    const scaffold = scaffoldTemplate('Project', () => true)!;
    const named = withName(scaffold, 'shop');
    expect(named).toMatch(/^metadata:\n(?:\s+.*\n)*?\s+name: shop$/m);
    // The pipeline reference keeps its own name.
    expect(named.match(/name: shop/g)).toHaveLength(1);
  });
});

describe('OpenChoreo 1.4 scaffolds', () => {
  // The language server's own checks, loaded by path (it is a separate package).
  const server = (file: string) => import(/* @vite-ignore */ path.resolve(__dirname, '../../../language-server', file));
  type Diagnostic = { message: string };

  it.each(['ReleaseLine', 'Endpoint', 'EndpointReleaseBinding', 'EndpointType', 'ClusterEndpointType'])('%s template passes the 1.4 schema and CEL checks', async (kind) => {
    const { validateDocument } = await server('src/validation/validator.ts');
    const { checkCelExpressions } = await server('src/validation/celChecker.ts');
    const { useCelModel } = await server('src/completion/cel/types.ts');
    const { TextDocument } = await server('node_modules/vscode-languageserver-textdocument/lib/umd/main.js');
    const text = CRD_KIND_TO_SCAFFOLD[kind].replace(/\{\{\w+\}\}/g, 'x');
    const schema = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../../schemas/1.4/${kind.toLowerCase()}.json`), 'utf8'));
    const file = TextDocument.create('file:///s.yaml', 'yaml', 1, text);
    useCelModel('1.4');
    try {
      expect(validateDocument(text, schema, file).map((d: Diagnostic) => d.message)).toEqual([]);
      expect(checkCelExpressions(file, kind).map((d: Diagnostic) => d.message)).toEqual([]);
    } finally {
      useCelModel('1.3');
    }
  }, 30_000);
});
