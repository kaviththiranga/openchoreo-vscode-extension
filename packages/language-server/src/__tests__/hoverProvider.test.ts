// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getHoverInfo, type HoverData } from '../hover/hoverProvider';
import { loadSchemas } from '../schemas/schemaLoader';

const schemas = loadSchemas(path.resolve(__dirname, '../../../../schemas'));
const text = [
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: Project',
  'metadata:',
  '  name: shop',
  '  namespace: default',
  'spec:',
  '  type:',
  '    kind: ClusterProjectType',
  '    name: default',
  '  deploymentPipelineRef:',
  '    name: standard',
].join('\n');
const doc = TextDocument.create('file:///p.yaml', 'yaml', 1, text);
const hoverAt = (line: number, character: number) => {
  const h = getHoverInfo(doc, { line, character }, schemas.Project!);
  return h && typeof h.contents === 'object' && 'value' in h.contents ? h.contents.value : undefined;
};

describe('getHoverInfo', () => {
  it('documents a key nested under its parent', () => {
    expect(hoverAt(6, 3)).toContain('**spec.type**');
  });

  it('resolves a key that follows a sibling with nested children', () => {
    expect(hoverAt(9, 4)).toContain('**spec.deploymentPipelineRef**');
    expect(hoverAt(9, 4)).toContain('DeploymentPipeline');
  });

  it('resolves a top-level key that follows a nested block', () => {
    expect(hoverAt(5, 1)).toContain('**spec**');
  });

  it('resolves the second of two sibling leaves', () => {
    expect(hoverAt(8, 5)).toContain('**spec.type.name**');
  });
});

describe('getHoverInfo in list items', () => {
  const component = [
    'apiVersion: openchoreo.dev/v1alpha1',
    'kind: Component',
    'metadata:',
    '  name: api',
    'spec:',
    '  traits:',
    '    - name: storage',
    '      kind: ClusterTrait',
    '      instanceName: data',
  ].join('\n');
  const listDoc = TextDocument.create('file:///c.yaml', 'yaml', 1, component);
  const at = (line: number, character: number) => {
    const h = getHoverInfo(listDoc, { line, character }, schemas.Component!);
    return h && typeof h.contents === 'object' && 'value' in h.contents ? h.contents.value : undefined;
  };

  it('documents the first key of an item, on its `- key:` line', () => {
    expect(at(6, 7)).toContain('**spec.traits[].name**');
  });

  it('documents the later keys of an item', () => {
    expect(at(7, 7)).toContain('**spec.traits[].kind**');
    expect(at(8, 8)).toContain('**spec.traits[].instanceName**');
  });

  it('describes a reference value, and stays silent on a plain one', () => {
    expect(at(6, 14)).toContain('**storage** — `ClusterTrait`');
    expect(at(8, 22)).toBeUndefined();
  });
});

describe('hover with live data, maps and CEL', () => {
  const live: HoverData = {
    resourceNames: { ClusterComponentType: ['deployment/service'], ComponentType: [], Project: ['shop'] },
    resourceSchemas: {
      ClusterComponentType: {
        service: { parameters: { type: 'object', properties: { replicas: { type: 'integer', default: 1, description: 'Number of pods' }, tier: { type: 'string', enum: ['s', 'l'] } } } },
      },
    },
  };
  const hover = (lines: string[], data: HoverData = live) => {
    const marked = lines.join('\n');
    const offset = marked.indexOf('|');
    const d = TextDocument.create('file:///h.yaml', 'yaml', 1, marked.replace('|', ''));
    const kind = /kind: (\w+)/.exec(marked)![1] as keyof typeof schemas;
    const h = getHoverInfo(d, d.positionAt(offset), schemas[kind]!, data);
    return h && typeof h.contents === 'object' && 'value' in h.contents ? h.contents.value : undefined;
  };
  const component = (...lines: string[]) => ['apiVersion: openchoreo.dev/v1alpha1', 'kind: Component', 'metadata:', '  name: api', 'spec:',
    '  owner:', '    projectName: shop', '  componentType:', '    kind: ClusterComponentType', ...lines];

  it('parameters from the referenced type, with where they came from', () => {
    const text = hover(component('    name: deployment/service', '  parameters:', '    repl|icas: 3'));
    expect(text).toContain('**spec.parameters.replicas**: `integer`');
    expect(text).toContain('Number of pods');
    expect(text).toContain('*From ClusterComponentType service*');
  });

  it('a type reference: found, and its parameters', () => {
    const text = hover(component('    name: deployment/serv|ice'));
    expect(text).toContain('**deployment/service** — `ClusterComponentType`');
    expect(text).toContain('`replicas` integer (default `1`)');
    expect(hover(component('    name: deployment/nope|'))).toContain('No ClusterComponentType with this name');
  });

  it('required keys and map values', () => {
    expect(hover(component('    na|me: deployment/service'))).toContain('· required');
    const workload = ['apiVersion: openchoreo.dev/v1alpha1', 'kind: Workload', 'metadata:', '  name: w', 'spec:', '  endpoints:', '    http:', '      po|rt: 80'];
    expect(hover(workload)).toContain('**spec.endpoints.http.port**: `integer`');
  });

  it('enum values', () => {
    const workload = ['apiVersion: openchoreo.dev/v1alpha1', 'kind: Workload', 'metadata:', '  name: w', 'spec:', '  endpoints:', '    http:', '      type: HT|TP'];
    expect(hover(workload)).toContain('One of:');
  });

  it('CEL variables, fields, helpers, functions and lambda variables', () => {
    const type = (expr: string) => ['apiVersion: openchoreo.dev/v1alpha1', 'kind: ComponentType', 'metadata:', '  name: t', 'spec:', '  workloadType: deployment',
      '  resources:', '    - id: x', '      template:', `        name: ${expr}`];
    expect(hover(type('${meta|data.name}'))).toContain('**metadata**: `MetadataContext`');
    expect(hover(type('${metadata.compon|entName}'))).toMatch(/\*\*componentName\*\*: `string`[\s\S]*name of the component/);
    expect(hover(type('${configurations.toVol|umes()}'))).toContain('**configurations.toVolumes()**: `list<VolumeEntry>`');
    expect(hover(type('${oc_merge|(a, b)}'))).toContain('**oc_merge**(map1, map2, ...mapN)');
    expect(hover(type('${dependencies.items.map(d, d|.component)}'))).toContain('**d**: `ConnectionItem`');
    expect(hover(type('${math.great|est([1])}'))).toContain('**math.greatest**');
  });
});
