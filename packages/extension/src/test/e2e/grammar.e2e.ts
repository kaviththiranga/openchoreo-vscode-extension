// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * The CEL injection grammar, tokenized with VS Code's own YAML grammar from
 * the running VS Code, the way the editor colours it.
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { INITIAL, parseRawGrammar, Registry, type IGrammar } from 'vscode-textmate';
import { loadWASM, OnigScanner, OnigString } from 'vscode-oniguruma';

const EXTENSION_ROOT = path.resolve(__dirname, '..', '..');

async function grammar(): Promise<IGrammar> {
  await loadWASM(fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer as ArrayBuffer);
  const yamlDir = path.join(vscode.env.appRoot, 'extensions', 'yaml', 'syntaxes');
  const files: Record<string, string> = Object.fromEntries(
    fs.readdirSync(yamlDir).map((f) => [JSON.parse(fs.readFileSync(path.join(yamlDir, f), 'utf8')).scopeName, path.join(yamlDir, f)]),
  );
  files['openchoreo.cel.injection'] = path.join(EXTENSION_ROOT, 'syntaxes', 'openchoreo-cel.injection.json');
  const registry = new Registry({
    onigLib: Promise.resolve({ createOnigScanner: (s) => new OnigScanner(s), createOnigString: (s) => new OnigString(s) }),
    loadGrammar: async (scope) => (files[scope] ? parseRawGrammar(fs.readFileSync(files[scope], 'utf8'), files[scope]) : null),
    getInjections: (scope) => (scope === 'source.yaml' ? ['openchoreo.cel.injection'] : undefined),
  });
  const g = await registry.loadGrammar('source.yaml');
  assert.ok(g, 'VS Code YAML grammar not found');
  return g;
}

/** The innermost scope of each token, keyed by its text, for the given lines. */
function scopes(g: IGrammar, lines: string[]): Array<{ text: string; scopes: string[] }> {
  let stack = INITIAL;
  const out: Array<{ text: string; scopes: string[] }> = [];
  for (const line of lines) {
    const r = g.tokenizeLine(line, stack);
    for (const t of r.tokens) out.push({ text: line.slice(t.startIndex, t.endIndex), scopes: t.scopes });
    stack = r.ruleStack;
  }
  return out;
}

/** Scopes of the first token with this text inside a ${…} expression. */
const scopeOf = (tokens: Array<{ text: string; scopes: string[] }>, text: string) =>
  tokens.find((t) => t.text.trim() === text && t.scopes.includes('meta.embedded.expression.cel'))?.scopes ?? [];

describe('CEL highlighting', () => {
  let g: IGrammar;
  before(async () => { g = await grammar(); });

  it('colours variables, fields, functions and methods in a plain scalar', () => {
    const t = scopes(g, ['metadata:', '  name: ${oc_generate_name(metadata.name, "data")}', '  labels: ${metadata.labels.filter(k, k.startsWith("a"))}']);
    assert.ok(scopeOf(t, '${').includes('punctuation.section.embedded.begin.cel'), JSON.stringify(scopeOf(t, '${')));
    assert.ok(scopeOf(t, 'oc_generate_name').includes('support.function.openchoreo.cel'));
    assert.ok(scopeOf(t, 'metadata').includes('variable.language.cel'));
    assert.ok(scopeOf(t, 'labels').some((s) => s === 'variable.other.property.cel'));
    assert.ok(scopeOf(t, 'filter').includes('entity.name.function.member.cel'));
    assert.ok(scopeOf(t, 'data').includes('string.quoted.double.cel'));
  });

  it('inside quoted YAML strings and block scalars, across lines', () => {
    const quoted = scopes(g, ['data: "${parameters.replicas + 1}"']);
    assert.ok(scopeOf(quoted, 'parameters').includes('variable.language.cel'));
    assert.ok(scopeOf(quoted, '1').includes('constant.numeric.cel'));
    const block = scopes(g, ['data: |', '  ${oc_merge(', '    {"a": workload.container.image}', '  )}']);
    assert.ok(scopeOf(block, 'workload').includes('variable.language.cel'), JSON.stringify(block));
    assert.ok(scopeOf(block, 'oc_merge').includes('support.function.openchoreo.cel'));
  });

  it('leaves YAML comments and text outside expressions alone', () => {
    const t = scopes(g, ['# ${metadata.name}', 'name: plain metadata text']);
    assert.ok(!t.some((x) => x.scopes.some((s) => s.endsWith('.cel'))), JSON.stringify(t));
  });
});
