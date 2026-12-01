// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { schemaVersionOf } from '../openchoreoVersion';
import { checkCelExpressions } from '../validation/celChecker';
import { validateDocument } from '../validation/validator';
import { documentAt } from '../documents';
import { inserted, item, labels, schemas, useVersion, yaml } from './complete';

describe('OpenChoreo version', () => {
  it('maps server versions to the newest schema set at or below them', () => {
    expect(schemaVersionOf('1.4.0-m.3')).toBe('1.4');
    expect(schemaVersionOf('v1.4.2')).toBe('1.4');
    expect(schemaVersionOf('1.5.0')).toBe('1.4');
    expect(schemaVersionOf('1.3.3')).toBe('1.3');
    expect(schemaVersionOf('1.2.0')).toBe('1.3');
    expect(schemaVersionOf(undefined)).toBe('1.3');
    expect(schemaVersionOf('main')).toBe('1.3');
  });

  it('loads the 1.4 kinds only with the 1.4 schemas', () => {
    useVersion('1.3');
    expect(schemas.ReleaseLine).toBeUndefined();
    useVersion('1.4');
    for (const kind of ['ReleaseLine', 'Endpoint', 'EndpointType', 'ClusterEndpointType', 'EndpointRelease', 'EndpointReleaseBinding'] as const) {
      expect(schemas[kind], kind).toBeDefined();
    }
    useVersion();
  });

  it('accepts 1.4 fields only with the 1.4 schemas', () => {
    const text = yaml('ReleaseBinding', 'spec:', '  owner:', '    projectName: p', '    componentName: c', '    releaseLine: beta', '  environment: dev');
    const warnings = () => validateDocument(text, schemas.ReleaseBinding!, TextDocument.create('file:///t.yaml', 'yaml', 1, text)).filter((d) => /releaseLine/.test(d.message));
    useVersion('1.3');
    expect(warnings()).toHaveLength(1);
    useVersion('1.4');
    expect(warnings()).toHaveLength(0);
    useVersion();
  });
});

describe('OpenChoreo 1.4 completions', () => {
  beforeEach(() => useVersion('1.4'));
  afterEach(() => useVersion());

  const names = {
    Component: ['api', 'web'], 'Component:shop': ['api'],
    'ReleaseLine:api': ['beta', 'canary'], 'WorkloadEndpoint:api': ['http', 'grpc'],
    EndpointType: ['public-http'], ClusterEndpointType: ['gateway-route'],
    Endpoint: ['api-public'], 'EndpointRelease:api-public': ['api-public-1a2b'],
  };

  it("release lines of the binding's component", () => {
    const text = yaml('ReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '    componentName: api', '    releaseLine: |', '  environment: dev');
    expect(labels(text, { resourceNames: names })).toEqual(['beta', 'canary']);
  });

  it("a ReleaseLine's owner, and its parameters from the component's type", () => {
    expect(labels(yaml('ReleaseLine', 'spec:', '  owner:', '    projectName: shop', '    componentName: |'), { resourceNames: names })).toEqual(['api']);
    const text = yaml('ReleaseLine', 'spec:', '  owner:', '    projectName: shop', '    componentName: api', '  parameters:', '    |');
    const data = {
      resourceNames: names,
      details: { components: { api: { project: 'shop', componentType: { kind: 'ComponentType', name: 'deployment/service' } } } },
      resourceSchemas: { ComponentType: { service: { parameters: { type: 'object', properties: { replicas: { type: 'integer' } } } } } },
    };
    expect(labels(text, data)).toContain('replicas');
  });

  it('endpoint types, backend components and their workload endpoints', () => {
    expect(labels(yaml('Endpoint', 'spec:', '  type:', '    kind: EndpointType', '    name: |'), { resourceNames: names })).toEqual(['public-http']);
    const backend = (field: string) => yaml('Endpoint', 'spec:', '  owner:', '    projectName: shop', '  backendRefs:', '    - name: main', '      component:', '        name: api', `        ${field}: |`);
    expect(labels(backend('endpoint'), { resourceNames: names })).toEqual(['http', 'grpc']);
    expect(labels(backend('releaseLine'), { resourceNames: names })).toEqual(['beta', 'canary']);
  });

  it("an Endpoint's parameters from its type, and a binding's release", () => {
    const text = yaml('Endpoint', 'spec:', '  type:', '    kind: EndpointType', '    name: public-http', '  parameters:', '    |');
    const resourceSchemas = { EndpointType: { 'public-http': { parameters: { type: 'object', properties: { pathPrefix: { type: 'string' } } } } } };
    expect(labels(text, { resourceNames: names, resourceSchemas })).toContain('pathPrefix');
    const binding = yaml('EndpointReleaseBinding', 'spec:', '  owner:', '    projectName: shop', '    endpointName: api-public', '  environment: dev', '  endpointRelease: |');
    expect(labels(binding, { resourceNames: names })).toEqual(['api-public-1a2b']);
  });

  it("CEL in an EndpointType: the endpoint context and its backends' fields", () => {
    const type = (expr: string) => yaml('EndpointType', 'spec:', '  resources:', '    - id: route', '      template:', `        name: ${expr}`);
    const top = labels(type('${|}'));
    for (const v of ['metadata', 'parameters', 'visibility', 'backends', 'gateway', 'environment', 'dataplane']) expect(top).toContain(v);
    expect(labels(type('${backends[0].|}'))).toEqual(expect.arrayContaining(['serviceName', 'port', 'podSelectors', 'weight']));
    expect(inserted(item(type('${metadata.endpointN|}'), 'endpointName'))).toBe('endpointName');
  });

  it('checks CEL in an EndpointType, and stays silent on the 1.3 model', () => {
    const text = yaml('EndpointType', 'spec:', '  resources:', '    - id: route', '      template:', '        name: ${backends[0].servicName}');
    const check = () => {
      const file = TextDocument.create('file:///t.yaml', 'yaml', 1, text);
      return checkCelExpressions(documentAt(file, 0).document, 'EndpointType').map((d) => d.message);
    };
    expect(check()).toEqual([expect.stringContaining("Did you mean 'serviceName'?")]);
    useVersion('1.3');
    expect(check()).toEqual([]);
  });
});
