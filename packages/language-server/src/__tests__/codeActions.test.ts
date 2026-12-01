// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import type { CodeAction, TextEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getCodeActions } from '../codeActions';
import { validateDocument } from '../validation/validator';
import { schemas } from './complete';

/** The Quick Fixes for a document's diagnostics, and the text after applying one. */
function fixes(lines: string[], names: Record<string, string[]> = {}) {
  const text = lines.join('\n');
  const doc = TextDocument.create('file:///f.yaml', 'yaml', 1, text);
  const kind = /kind: (\w+)/.exec(text)![1] as keyof typeof schemas;
  const diagnostics = validateDocument(text, schemas[kind]!, doc, names);
  const actions = getCodeActions({ textDocument: { uri: doc.uri }, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, context: { diagnostics } }, doc);
  const apply = (title: string) => {
    const action = actions.find((a) => a.title === title) as CodeAction | undefined;
    if (!action) throw new Error(`no fix "${title}" in: ${actions.map((a) => a.title).join(' | ')}`);
    return TextDocument.applyEdits(doc, action.edit!.changes![doc.uri] as TextEdit[]);
  };
  return { titles: actions.map((a) => a.title), apply, actions };
}

const head = (kind: string) => ['apiVersion: openchoreo.dev/v1alpha1', `kind: ${kind}`, 'metadata:', '  name: x'];

describe('Quick Fixes', () => {
  it('rename or remove an unknown property', () => {
    const f = fixes([...head('ReleaseBinding'), 'spec:', '  owner:', '    projectName: shop', '    componentName: api', '  enviroment: dev']);
    expect(f.titles).toEqual(expect.arrayContaining(["Change to 'environment'", 'Remove "enviroment"']));
    expect(f.apply("Change to 'environment'")).toContain('  environment: dev');
    expect(f.apply('Remove "enviroment"')).not.toContain('enviroment');
  });

  it('add a missing required property at the mapping\'s column', () => {
    const f = fixes([...head('ReleaseBinding'), 'spec:', '  environment: dev']);
    expect(f.apply('Add "owner"')).toBe([...head('ReleaseBinding'), 'spec:', '  environment: dev', '  owner: {}'].join('\n'));
    const middle = fixes([...head('ReleaseBinding'), 'spec:', '  environment: dev', 'status: {}']);
    expect(middle.apply('Add "owner"')).toBe([...head('ReleaseBinding'), 'spec:', '  environment: dev', '  owner: {}', 'status: {}'].join('\n'));
  });

  it('change an invalid enum value, keeping quotes', () => {
    const f = fixes([...head('ReleaseBinding'), 'spec:', '  owner: {projectName: shop, componentName: api}', '  environment: dev', '  state: "Activ"']);
    expect(f.apply("Change to 'Active'")).toContain('  state: "Active"');
  });

  it('a missing reference: the closest name, or create it', () => {
    const f = fixes([...head('ReleaseBinding'), 'spec:', '  owner:', '    projectName: shop', '    componentName: api', '  environment: developmnt'],
      { Environment: ['development', 'staging'], Project: ['shop'], Component: ['api'] });
    expect(f.apply("Change to 'development'")).toContain('  environment: development');
    const create = f.actions.find((a) => a.title === "Create Environment 'developmnt'");
    expect(create?.command).toEqual({ title: 'Create Environment', command: 'openchoreo.createNamedResource', arguments: ['Environment', 'developmnt'] });
  });

  it('create either kind of a two-kind reference, or only the kind next to it', () => {
    const titles = (kindLine: string[]) => fixes([...head('Environment'), 'spec:', '  dataPlaneRef:', ...kindLine, '    name: edge'], { DataPlane: ['a'], ClusterDataPlane: ['b'] })
      .titles.filter((t) => t.startsWith('Create'));
    expect(titles([])).toEqual(["Create DataPlane 'edge'", "Create ClusterDataPlane 'edge'"]);
    expect(titles(['    kind: DataPlane'])).toEqual(["Create DataPlane 'edge'"]);
  });

  it('rename a CEL name', () => {
    const f = fixes([...head('ComponentType'), 'spec:', '  workloadType: deployment', '  resources:', '    - id: x', '      template:', '        name: ${metdata.name}']);
    expect(f.apply("Change to 'metadata'")).toContain('name: ${metadata.name}');
  });
});
