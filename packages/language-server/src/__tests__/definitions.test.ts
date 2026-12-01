// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getDefinition } from '../definitions';
import { documentAt } from '../documents';
import { yaml } from './complete';

/** The text a Go to Definition at `|` lands on (its whole range), or undefined. */
function target(textWithCursor: string): string | undefined {
  const offset = textWithCursor.indexOf('|');
  const file = TextDocument.create('file:///d.yaml', 'yaml', 1, textWithCursor.slice(0, offset) + textWithCursor.slice(offset + 1));
  const { document, kind } = documentAt(file, offset);
  const [loc] = getDefinition(file, document, file.positionAt(offset), kind);
  return loc ? `${loc.range.start.line}:${file.getText(loc.range)}` : undefined;
}

const componentType = (expr: string) => yaml('ComponentType',
  'spec:',                                        // 4
  '  workloadType: deployment',                   // 5
  '  parameters:',                                // 6
  '    openAPIV3Schema:',                         // 7
  '      type: object',                           // 8
  '      properties:',                            // 9
  '        replicas: {type: integer}',            // 10
  '        resources:',                           // 11
  '          type: object',                       // 12
  '          properties:',                        // 13
  '            cpu: {type: string}',              // 14
  '        storage: {$ref: "#/$defs/Storage"}',   // 15
  '      $defs:',                                 // 16
  '        Storage:',                             // 17
  '          type: object',                       // 18
  '          properties:',                        // 19
  '            className: {type: string}',        // 20
  '  resources:',                                 // 21
  '    - id: config',                             // 22
  '      forEach: ${configurations.toConfigFileList()}', // 23
  '      var: file',                              // 24
  '      template:',                              // 25
  `        name: ${expr}`,                        // 26
);

describe('Go to Definition', () => {
  it('parameters to the property in the template\'s own schema, nested and through $refs', () => {
    expect(target(componentType('${parameters.repl|icas}'))).toBe('10:replicas');
    expect(target(componentType('${parameters.resources.c|pu}'))).toBe('14:cpu');
    expect(target(componentType('${parameters.storage.class|Name}'))).toBe('20:className');
  });

  it('a lambda variable to where it is declared, a forEach variable to its var', () => {
    expect(target(componentType('${dependencies.items.map(d, d|.component)}'))).toBe('26:d');
    expect(target(componentType('${fi|le.mountPath}'))).toBe('24:file');
  });

  it('$ref to its $defs entry', () => {
    expect(target(componentType('x').replace('{$ref: "#/$defs/Storage"}', '{$ref: "#/$defs/Sto|rage"}'))).toBe('17:Storage');
  });

  it("externalRefs['id'] and applied['id'] to the entry", () => {
    const wf = yaml('Workflow', 'spec:', '  externalRefs:', '    - id: git', '      apiVersion: openchoreo.dev/v1alpha1', '      kind: SecretReference', '      name: x',
      '  runTemplate:', "    name: ${externalRefs['g|it'].spec}");
    expect(target(wf)).toBe('6:git');
    const rt = yaml('ResourceType', 'spec:', '  resources:', '    - id: db', '      template: {}', '  outputs:', "    - name: host", "      value: ${applied['d|b'].status}");
    expect(target(rt)).toBe('6:db');
  });

  it("a Component's parameters to its type's schema in the same file", () => {
    const text = [
      componentType('x').replace('name: test', 'name: local'),
      '---',
      yaml('Component', 'spec:', '  componentType:', '    kind: ComponentType', '    name: deployment/local', '  parameters:', '    resources:', '      c|pu: 100m'),
    ].join('\n');
    expect(target(text)).toBe('14:cpu');
  });

  it('nothing for plain values and unknown names', () => {
    expect(target(componentType('${metadata.na|me}'))).toBeUndefined();
    expect(target(componentType('x').replace('workloadType: deployment', 'workloadType: deploy|ment'))).toBeUndefined();
  });
});
