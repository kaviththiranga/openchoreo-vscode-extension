// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { TextEdit } from 'vscode-languageserver/node';
import { getReferences, prepareRename, rename } from '../references';
import { yaml } from './complete';

/** The file at `>` (a `>` marks the cursor), and the cursor's position. */
function at(textWithCursor: string) {
  const offset = textWithCursor.indexOf('>');
  const file = TextDocument.create('file:///r.yaml', 'yaml', 1, textWithCursor.slice(0, offset) + textWithCursor.slice(offset + 1));
  return { file, position: file.positionAt(offset) };
}
const lines = (file: TextDocument, ranges: Array<{ range: { start: { line: number } } }>) => ranges.map((r) => r.range.start.line);
/** The file after applying a rename. */
function renamed(textWithCursor: string, newName: string): string | undefined {
  const { file, position } = at(textWithCursor);
  const edits = rename(file, position, newName)?.changes?.[file.uri] as TextEdit[] | undefined;
  return edits && TextDocument.applyEdits(file, edits);
}

const type = (...template: string[]) => yaml('ComponentType',
  'spec:',                                   // 4
  '  workloadType: deployment',              // 5
  '  parameters:',                           // 6
  '    openAPIV3Schema:',                    // 7
  '      type: object',                      // 8
  '      properties:',                       // 9
  '        replicas: {type: integer}',       // 10
  '        resources:',                      // 11
  '          type: object',                  // 12
  '          properties:',                   // 13
  '            cpu: {type: string}',         // 14
  '  resources:',                            // 15
  '    - id: deployment',                    // 16
  '      template:',                         // 17
  ...template,                               // 18…
);

describe('Find All References for parameters', () => {
  const text = type(
    '        replicas: ${parameters.replicas}',
    '        cpu: ${parameters.resources.cpu}',
    '        many: ${parameters.replicas > 1 && has(parameters.resources.cpu)}',
    '        other: ${items.map(parameters, parameters.replicas)}',
  );

  it('from the schema key: the declaration and every CEL use', () => {
    const { file, position } = at(text.replace('        replicas: {type', '        repl>icas: {type'));
    expect(lines(file, getReferences(file, position, true))).toEqual([10, 18, 20]);
    expect(lines(file, getReferences(file, position, false))).toEqual([18, 20]);
  });

  it('from a CEL use, nested properties by their full path, not shadowed lambda variables', () => {
    const { file, position } = at(text.replace('${parameters.resources.cpu}', '${parameters.resources.c>pu}'));
    expect(lines(file, getReferences(file, position, true))).toEqual([14, 19, 20]);
  });

  it('nothing outside parameters', () => {
    const { file, position } = at(text.replace('workloadType: deployment', 'workloadType: deploy>ment'));
    expect(getReferences(file, position, true)).toEqual([]);
    expect(prepareRename(file, position)).toBeNull();
  });
});

describe('Rename for parameters', () => {
  it('renames the declaration and its uses together', () => {
    const out = renamed(type('        replicas: ${parameters.repl>icas + 1}', '        x: ${parameters.replicasMax}'), 'count')!;
    expect(out).toContain('        count: {type: integer}');
    expect(out).toContain('${parameters.count + 1}');
    expect(out).toContain('${parameters.replicasMax}');
  });

  it('also renames the values Components in the same file set', () => {
    const text = [
      type('        replicas: ${parameters.replicas}').replace('name: test', 'name: web'),
      '---',
      yaml('Component', 'spec:', '  componentType:', '    kind: ComponentType', '    name: deployment/web', '  parameters:', '    replicas: 2', '    resources:', '      cpu: 100m'),
      '---',
      yaml('Component', 'spec:', '  componentType:', '    name: deployment/other', '  parameters:', '    replicas: 3'),
    ].join('\n');
    // From the Component's value: the type's declaration, its CEL, and this Component (not the other type's).
    const out = renamed(text.replace('    replicas: 2', '    repl>icas: 2'), 'count')!;
    expect(out.match(/count/g)).toHaveLength(3);
    expect(out).toContain('    replicas: 3');
    const cpu = renamed(text.replace('            cpu: {type: string}', '            c>pu: {type: string}'), 'millicores')!;
    expect(cpu).toContain('      millicores: 100m');
  });

  it('renames trait parameters where Components attach the trait', () => {
    const trait = yaml('Trait', 'spec:', '  parameters:', '    openAPIV3Schema:', '      type: object', '      properties:', '        size: {type: string}',
      '  creates:', '    - template:', '        size: ${parameters.size}').replace('name: test', 'name: storage');
    const component = yaml('Component', 'spec:', '  traits:', '    - kind: Trait', '      name: storage', '      instanceName: data', '      parameters:', '        size: 1Gi');
    const out = renamed([trait.replace('        size: {type', '        si>ze: {type'), '---', component].join('\n'), 'capacity')!;
    expect(out.match(/capacity/g)).toHaveLength(3);
  });

  it('refuses names CEL cannot read as a field', () => {
    const { file, position } = at(type('        replicas: ${parameters.repl>icas}'));
    expect(prepareRename(file, position)?.placeholder).toBe('replicas');
    expect(() => rename(file, position, 'max-replicas')).toThrow(/not a valid parameter name/);
  });
});
