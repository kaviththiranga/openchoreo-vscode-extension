// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getSignatureHelp, snippetParameters } from '../signatureHelp';
import { yaml } from './complete';

/** Signature label and active parameter at `§`. */
function help(expr: string) {
  const text = yaml('ComponentType',
    'spec:',
    '  parameters:',
    '    openAPIV3Schema:',
    '      type: object',
    '      properties:',
    '        ports: {type: array, items: {type: integer}}',
    '        name: {type: string}',
    '  resources:',
    '    - id: x',
    '      template:',
    `        value: ${expr}`,
  );
  const offset = text.indexOf('§');
  const file = TextDocument.create('file:///h.yaml', 'yaml', 1, text.slice(0, offset) + text.slice(offset + 1));
  const result = getSignatureHelp(file, file.positionAt(offset), 'ComponentType');
  return result && { label: result.signatures[0].label, active: result.activeParameter };
}

describe('CEL signature help', () => {
  it('a method of the receiver\'s type, with the argument under the cursor', () => {
    expect(help('${parameters.ports.map(p, §)}')).toEqual({ label: 'map(x, x): list', active: 1 });
    expect(help('${parameters.name.startsWith(§)}')).toEqual({ label: 'startsWith("prefix"): bool', active: 0 });
  });

  it('global and oc_* functions, and namespaced ones', () => {
    expect(help('${has(§)}')).toMatchObject({ label: 'has(a.b): bool' });
    expect(help('${oc_generate_name(metadata.name, §)}')?.label).toMatch(/^oc_generate_name\(/);
    expect(help('${math.greatest(1, §)}')).toMatchObject({ label: 'math.greatest(a, b): dyn', active: 1 });
  });

  it('the innermost open call, ignoring commas in nested lists and calls', () => {
    expect(help('${size(parameters.ports.filter(p, p > 1).map(p, [p, 1], §))}')).toMatchObject({ label: 'map(x, x): list', active: 1 });
    expect(help('${size(parameters.ports.filter(p, p > 1)§)}')).toMatchObject({ label: 'size(value): int', active: 0 });
  });

  it('nothing outside a call or outside CEL', () => {
    expect(help('${parameters.ports§}')).toBeNull();
    expect(help('plain(§)')).toBeNull();
  });

  it('reads parameter names from completion snippets', () => {
    expect(snippetParameters('(${1:i}, ${2:v}, ${3:{key: value}})')).toEqual(['i', 'v', '{key: value}']);
    expect(snippetParameters('()')).toEqual([]);
  });
});
