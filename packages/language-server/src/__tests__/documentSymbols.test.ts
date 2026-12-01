// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { DocumentSymbol } from 'vscode-languageserver/node';
import { getDocumentSymbols } from '../symbols/documentSymbolProvider';
import { yaml } from './complete';

const symbols = (text: string) => getDocumentSymbols(TextDocument.create('file:///s.yaml', 'yaml', 1, text));
const find = (list: DocumentSymbol[] | undefined, ...path: string[]): DocumentSymbol | undefined =>
  path.reduce<DocumentSymbol | undefined>((s, name) => (s ? s.children : list)?.find((c) => c.name === name || c.name.startsWith(`${name} [`)), undefined);

describe('outline', () => {
  const type = yaml('ComponentType',
    'spec:',
    '  parameters:',
    '    openAPIV3Schema:',
    '      type: object',
    '      properties:',
    '        replicas: {type: integer, default: 1}',
    '        ports: {type: array, items: {type: integer}}',
    '        storage: {$ref: "#/$defs/Storage"}',
    '        resources:',
    '          type: object',
    '          properties:',
    '            cpu: {type: string}',
    '  resources:',
    '    - id: deployment',
    '      template:',
    '        apiVersion: apps/v1',
    '        kind: Deployment',
  );

  it('lists parameters with their types and defaults, nested ones under their parent', () => {
    const props = find(symbols(type), 'spec', 'parameters', 'openAPIV3Schema', 'properties')!;
    expect(props.children!.map((c) => [c.name, c.detail])).toEqual([
      ['replicas', 'integer = 1'], ['ports', 'integer[]'], ['storage', 'Storage'], ['resources', 'object'],
    ]);
    expect(props.children![3].children!.map((c) => [c.name, c.detail])).toEqual([['cpu', 'string']]);
  });

  it('names templates by id, with the kind they render', () => {
    const item = find(symbols(type), 'spec', 'resources')!.children![0];
    expect([item.name, item.detail]).toEqual(['deployment', 'Deployment']);
  });

  it('one entry per resource in a file with several', () => {
    const file = [type, '---', yaml('Component', 'spec:', '  autoDeploy: true')].join('\n');
    expect(symbols(file).map((s) => s.name)).toEqual(['ComponentType test', 'Component test']);
  });
});
