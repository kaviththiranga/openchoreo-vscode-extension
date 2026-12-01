// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Checks of the CEL in OpenChoreo templates against the variables and types
 * the template renders with: unknown variables, fields, helpers and
 * functions, each with the closest known name. OpenChoreo compiles templates
 * against declared types, so these would fail when the type is applied.
 */
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { celVariables, withBindings } from '../completion/cel';
import { GLOBALS, KEYWORDS, NAMESPACES } from '../completion/cel/catalog';
import { analyze, celExpressions, chainBefore, COMPREHENSIONS, tokenize, type Token } from '../completion/cel/scan';
import { evaluate, fieldsOf, macrosOf, OC_FUNCTIONS, type CelType } from '../completion/cel/types';

/** What a Quick Fix needs: the name to put in place of the flagged one. */
export interface CelFix { replace: string }

export function checkCelExpressions(document: TextDocument, kind: string | undefined): Diagnostic[] {
  const text = document.getText();
  const diagnostics: Diagnostic[] = [];
  for (const { start, end } of celExpressions(text)) {
    if (end < 0) continue; // unclosed: reported by the scalar check
    const vars = celVariables(text, start, kind);
    if (!vars) return diagnostics; // not a template kind
    const expr = text.slice(start, end);
    const tokens = tokenize(expr);
    const warn = (tok: Token, message: string, candidates: string[]) => {
      const suggestion = closest(tok.v, candidates);
      diagnostics.push({
        severity: DiagnosticSeverity.Warning,
        range: { start: document.positionAt(start + tok.s), end: document.positionAt(start + tok.e) },
        message: suggestion ? `${message} Did you mean '${suggestion}'?` : message,
        source: 'openchoreo',
        code: 'cel-unknown',
        ...(suggestion ? { data: { replace: suggestion } satisfies CelFix } : {}),
      });
    };

    tokens.forEach((tok, i) => {
      if (tok.t !== 'id') return;
      const prev = tokens[i - 1];
      const call = tokens[i + 1]?.t === 'op' && tokens[i + 1].v === '(';
      const scope = () => withBindings(vars, analyze(expr.slice(0, tok.s)).bindings);

      if (prev?.t === 'op' && (prev.v === '.' || prev.v === '.?')) {
        const chain = chainBefore(tokens, i - 2);
        if (call) {
          // Helpers are called on the context variable itself: configurations.toVolumes().
          const root = chain.length === 1 && chain[0].k === 'id' ? chain[0].name : undefined;
          const macros = root ? macrosOf(root) : {};
          if (root && Object.keys(macros).length && vars[root] && !macros[tok.v] && scope()[root] === vars[root]) {
            warn(tok, `'${tok.v}' is not a helper of ${root}.`, Object.keys(macros));
          }
          return;
        }
        if (chain.length === 1 && chain[0].k === 'id' && NAMESPACES[chain[0].name] && !scope()[chain[0].name]) return;
        const receiver = evaluate(chain, scope());
        const object = receiver.k === 'optional' ? receiver.inner : receiver;
        const fields = closedFields(object);
        if (fields && !fields.includes(tok.v)) warn(tok, `'${tok.v}' is not a field of ${describe(object)}.`, fields);
        return;
      }

      if (KEYWORDS.includes(tok.v) || isDeclaration(tokens, i)) return;
      if (call) {
        const known = [...GLOBALS.map((g) => g.name), ...OC_FUNCTIONS.map((f) => f.name)];
        if (!known.includes(tok.v)) warn(tok, `Unknown function '${tok.v}'.`, known);
        return;
      }
      if (NAMESPACES[tok.v] && tokens[i + 1]?.v === '.') return;
      const names = Object.keys(scope());
      if (!names.includes(tok.v)) warn(tok, `Unknown variable '${tok.v}'.`, names);
    });
  }
  return diagnostics;
}

/** True for the variable(s) a comprehension declares: `x` in `.map(x, …)`, `i` and `v` in `.all(i, v, …)`. */
function isDeclaration(tokens: Token[], i: number): boolean {
  const next = tokens[i + 1];
  if (next?.t !== 'op' || next.v !== ',') return false;
  const isComprehension = (open: number) =>
    tokens[open]?.v === '(' && tokens[open - 1]?.t === 'id' && COMPREHENSIONS.has(tokens[open - 1].v) && tokens[open - 2]?.v === '.';
  if (isComprehension(i - 1)) return true;
  return tokens[i - 1]?.v === ',' && tokens[i - 2]?.t === 'id' && isComprehension(i - 3);
}

/** The fields of a type that has a fixed set of them; undefined when any field may exist. */
function closedFields(t: CelType): string[] | undefined {
  if (t.k === 'object' || t.k === 'record') return fieldsOf(t).map((f) => f.name);
  if (t.k === 'schema') {
    const n = t.node as { properties?: object; additionalProperties?: unknown; 'x-kubernetes-preserve-unknown-fields'?: boolean };
    if (!n.properties || n.additionalProperties || n['x-kubernetes-preserve-unknown-fields']) return undefined;
    return fieldsOf(t).map((f) => f.name);
  }
  return undefined;
}

function describe(t: CelType): string {
  if (t.k === 'object' && t.name) return t.name;
  if (t.k === 'record') return t.name;
  return 'this object';
}

/** The candidate within two edits (or differing only in case), if one is clearly closest. */
export function closest(name: string, candidates: string[]): string | undefined {
  let best: string | undefined;
  let bestScore = Infinity;
  for (const c of candidates) {
    const score = c.toLowerCase() === name.toLowerCase() ? 0 : distance(name, c);
    if (score < bestScore) { best = c; bestScore = score; }
  }
  return bestScore <= Math.max(1, Math.min(2, Math.floor(name.length / 3))) ? best : undefined;
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
