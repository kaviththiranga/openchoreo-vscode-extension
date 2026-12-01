// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Signature help inside `${…}`: the arguments of the CEL function, method,
 * OpenChoreo helper or oc_* function being called, with the one under the
 * cursor highlighted.
 */
import { MarkupKind, type Position, type SignatureHelp } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { celVariables, withBindings } from './completion/cel';
import { GLOBALS, METHODS, NAMESPACES } from './completion/cel/catalog';
import { analyze, celExpressions, chainBefore, tokenize, type Token } from './completion/cel/scan';
import { evaluate, label, macrosOf, OC_FUNCTIONS, receiverKind } from './completion/cel/types';

/** `(${1:x}, ${2:condition})` → ['x', 'condition']. */
export function snippetParameters(args: string): string[] {
  const inner = args.trim().replace(/^\(|\)$/g, '');
  if (!inner) return [];
  return splitTopLevel(inner).map((p) => p.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\{\d+\}|\$\d+/g, '').trim());
}

/** Split on commas outside brackets and quotes. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote && text[i - 1] !== '\\') quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts;
}

export function getSignatureHelp(document: TextDocument, position: Position, kind: string | undefined): SignatureHelp | null {
  const text = document.getText();
  const offset = document.offsetAt(position);
  const region = celExpressions(text).find((r) => offset >= r.start && offset <= (r.end < 0 ? text.length : r.end));
  if (!region) return null;
  const expr = text.slice(region.start, offset);
  const tokens = tokenize(expr);

  // The innermost call still open at the cursor, and how many commas of it come before.
  let depth = 0;
  let commas = 0;
  let open = -1;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.t !== 'op') continue;
    if (t.v === ')' || t.v === ']' || t.v === '}') depth++;
    else if (t.v === '[' || t.v === '{') { if (depth === 0) return null; depth--; }
    else if (t.v === '(') {
      if (depth === 0) { open = i; break; }
      depth--;
    } else if (t.v === ',' && depth === 0) commas++;
  }
  const name = tokens[open - 1];
  if (open < 0 || name?.t !== 'id') return null;

  const signature = resolve(text, region.start, expr, tokens, open - 1, kind);
  if (!signature) return null;
  return {
    signatures: [{
      label: `${signature.title}(${signature.parameters.join(', ')})${signature.returns ? `: ${signature.returns}` : ''}`,
      documentation: { kind: MarkupKind.Markdown, value: signature.doc },
      parameters: signature.parameters.map((p) => ({ label: p })),
    }],
    activeSignature: 0,
    activeParameter: Math.min(commas, Math.max(signature.parameters.length - 1, 0)),
  };
}

interface Signature { title: string; parameters: string[]; doc: string; returns?: string }

function resolve(text: string, start: number, expr: string, tokens: Token[], i: number, kind: string | undefined): Signature | undefined {
  const tok = tokens[i];
  const prev = tokens[i - 1];
  const callable = (title: string, c: { args: string; doc: string; returns?: string }) =>
    ({ title, parameters: snippetParameters(c.args), doc: c.doc, returns: c.returns && !['same', 'elem', 'inner', 'optional-elem'].includes(c.returns) ? c.returns : undefined });

  if (prev?.t === 'op' && (prev.v === '.' || prev.v === '.?')) {
    const chain = chainBefore(tokens, i - 2);
    const root = chain.length === 1 && chain[0].k === 'id' ? chain[0].name : undefined;
    if (root && NAMESPACES[root]) {
      const fn = NAMESPACES[root].functions.find((f) => f.name === tok.v);
      if (fn) return callable(`${root}.${fn.name}`, fn);
    }
    const macro = root ? macrosOf(root)[tok.v] : undefined;
    if (macro) return { title: `${root}.${tok.v}`, parameters: [], doc: macro.doc ?? 'OpenChoreo helper.', returns: label(macro.type) };
    const vars = celVariables(text, start, kind);
    const receiver = vars ? evaluate(chain, withBindings(vars, analyze(expr.slice(0, tok.s)).bindings)) : undefined;
    const kindOf = receiver ? receiverKind(receiver) : undefined;
    const method = (kindOf ? METHODS[kindOf] : Object.values(METHODS).flat()).find((m) => m.name === tok.v);
    return method ? callable(tok.v, method) : undefined;
  }
  const oc = OC_FUNCTIONS.find((f) => f.name === tok.v);
  if (oc) return { title: oc.name, parameters: splitTopLevel(oc.args).map((a) => a.trim()).filter(Boolean), doc: oc.doc };
  const fn = GLOBALS.find((f) => f.name === tok.v);
  return fn ? callable(fn.name, fn) : undefined;
}
