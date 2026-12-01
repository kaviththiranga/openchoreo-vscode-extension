// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getInlayHints } from '../inlayHints';
import type { CompletionData } from '../completion/context';
import { schemas, yaml } from './complete';

const serviceType = {
  type: 'object',
  properties: {
    replicas: { type: 'integer', default: 1 },
    port: { type: 'integer', default: 8080 },
    image: { type: 'string' },
    resources: { type: 'object', properties: { cpu: { type: 'string', default: '100m' }, memory: { type: 'string', default: '128Mi' } } },
  },
};
const data = { resourceSchemas: { ClusterComponentType: { service: { parameters: serviceType } } } };

function hints(text: string, extra: CompletionData = data) {
  const file = TextDocument.create('file:///h.yaml', 'yaml', 1, text);
  return getInlayHints(file, { start: { line: 0, character: 0 }, end: file.positionAt(text.length) }, schemas, extra)
    .map((h) => ({ line: h.position.line, label: h.label, at: h.position.character === file.getText().split('\n')[h.position.line].length }));
}

const component = (...parameters: string[]) => yaml('Component',
  'spec:',                                   // 4
  '  owner:',                                // 5
  '    projectName: shop',                   // 6
  '  componentType:',                        // 7
  '    kind: ClusterComponentType',          // 8
  '    name: deployment/service',            // 9
  ...parameters,                             // 10…
);

describe('inlay hints for defaults', () => {
  it('lists the defaults of the parameters a Component leaves out, at the end of the section\'s line', () => {
    expect(hints(component('  parameters:', '    replicas: 3', '    resources:', '      cpu: 500m'))).toEqual([
      { line: 10, label: 'port: 8080', at: true },
      { line: 12, label: 'memory: 128Mi', at: true },
    ]);
  });

  it('shows all defaults for an empty section', () => {
    expect(hints(component('  parameters: {}'))).toEqual([{ line: 10, label: 'replicas: 1, port: 8080', at: true }]);
    expect(hints(component('  parameters:'))).toEqual([{ line: 10, label: 'replicas: 1, port: 8080', at: true }]);
  });

  it('nothing when the type is unknown or every default is set', () => {
    expect(hints(component('  parameters:', '    replicas: 2'), { resourceSchemas: {} })).toEqual([]);
    expect(hints(component('  parameters:', '    replicas: 1', '    port: 80', '    resources: {cpu: 1, memory: 1Gi}'))).toEqual([]);
  });

  it('nothing for the CRD\'s own fields', () => {
    expect(hints(yaml('Environment', 'spec:', '  isProduction: false'))).toEqual([]);
  });
});
