// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Finding the CEL expression around the cursor and reading the part before it:
 * what is being completed (a variable, a member after `.`, a key in `['…']`)
 * and which comprehension variables (`list.map(x, x.…)`) are in scope.
 */

/** The `${…}` the offset is in: where its expression starts, and its text up to the offset. */
export interface CelRegion {
  start: number;
  prefix: string;
}

/**
 * The CEL expression containing `offset`, or undefined. Scans the document so
 * an expression may span lines (block scalars), with nested braces and CEL
 * string literals, and skips YAML comments outside expressions.
 */
export function celRegionAt(text: string, offset: number): CelRegion | undefined {
  let start = -1;
  let depth = 0;
  let quote: string | undefined;
  for (let i = 0; i < offset; i++) {
    const c = text[i];
    if (start < 0) {
      if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
        while (i < offset && text[i] !== '\n') i++;
        continue;
      }
      if (c === '$' && text[i + 1] === '{') {
        start = i + 2;
        depth = 0;
        i++;
      }
      continue;
    }
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) start = -1;
      else depth--;
    }
  }
  return start >= 0 ? { start, prefix: text.slice(start, offset) } : undefined;
}

/** Every `${…}` in the text: where its expression starts and where its closing `}` is (-1 if unclosed). */
export function celExpressions(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let start = -1;
  let depth = 0;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (start < 0) {
      if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
        while (i < text.length && text[i] !== '\n') i++;
        continue;
      }
      if (c === '$' && text[i + 1] === '{') { start = i + 2; depth = 0; i++; }
      continue;
    }
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) { out.push({ start, end: i }); start = -1; } else depth--;
    }
  }
  if (start >= 0) out.push({ start, end: -1 });
  return out;
}

export type Token =
  | { t: 'id'; v: string; s: number; e: number }
  | { t: 'num'; v: string; s: number; e: number }
  | { t: 'str'; v: string; s: number; e: number; closed: boolean }
  | { t: 'op'; v: string; s: number; e: number };

const OPERATORS = ['.?', '[?', '==', '!=', '<=', '>=', '&&', '||', '.', '(', ')', '[', ']', '{', '}', ',', ':', '?', '!', '<', '>', '+', '-', '*', '/', '%'];

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    // YAML escapes of a double-quoted scalar (\n, \t, a trailing \ that folds the line) are layout, not CEL.
    if (c === '\\') { i += 2; continue; }
    const s = i;
    if (/[A-Za-z_]/.test(c)) {
      while (i < src.length && /\w/.test(src[i])) i++;
      tokens.push({ t: 'id', v: src.slice(s, i), s, e: i });
    } else if (/\d/.test(c)) {
      while (i < src.length && /[\w.]/.test(src[i])) i++;
      tokens.push({ t: 'num', v: src.slice(s, i), s, e: i });
    } else if (c === '"' || c === "'") {
      i++;
      let v = '';
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') i++;
        v += src[i] ?? '';
        i++;
      }
      const closed = i < src.length;
      if (closed) i++;
      tokens.push({ t: 'str', v, s, e: i, closed });
    } else {
      const op = OPERATORS.find((o) => src.startsWith(o, i)) ?? c;
      i += op.length;
      tokens.push({ t: 'op', v: op, s, e: i });
    }
  }
  return tokens;
}

/** One step of a member chain: `a`, `.b`, `.?b`, `.m(…)`, `[…]`, `[?…]`. */
export type Segment =
  | { k: 'id'; name: string }
  | { k: 'field'; name: string; optional?: boolean }
  | { k: 'call'; name: string; args: Token[] }
  | { k: 'index'; args: Token[]; optional?: boolean };

/** What the cursor completes. `from` is the offset (in the expression) the inserted text replaces. */
export type Target =
  | { mode: 'top'; partial: string; from: number }
  | { mode: 'member'; chain: Segment[]; partial: string; from: number }
  | { mode: 'index'; chain: Segment[]; partial: string; from: number; quote: string };

export interface Analysis {
  target: Target | undefined;
  /** Comprehension variables in scope, outermost first, with where each name is declared (offset in the expression). */
  bindings: Array<{ names: string[]; at: number[]; receiver: Segment[]; method: string }>;
}

/** Methods whose first argument(s) name a variable bound over the receiver's elements. */
export const COMPREHENSIONS = new Set([
  'map', 'filter', 'exists', 'all', 'exists_one', 'existsOne', 'sortBy',
  'transformList', 'transformMap', 'transformMapEntry', 'optMap', 'optFlatMap',
]);

export function analyze(prefix: string): Analysis {
  const tokens = tokenize(prefix);
  const last = tokens[tokens.length - 1];
  const bindings = scopeOf(tokens);

  // Inside an unclosed string: a key in `x['…` or `x[?'…`, else nothing to complete.
  if (last?.t === 'str' && !last.closed) {
    const open = tokens[tokens.length - 2];
    if (open?.t === 'op' && (open.v === '[' || open.v === '[?')) {
      return { target: { mode: 'index', chain: chainBefore(tokens, tokens.length - 3), partial: last.v, from: last.s + 1, quote: prefix[last.s] }, bindings };
    }
    return { target: undefined, bindings };
  }
  // A number being typed (`1.`) is not a member access.
  if (last?.t === 'num') return { target: undefined, bindings };

  const typing = last?.t === 'id' && last.e === prefix.length;
  const partial = typing ? last.v : '';
  const from = typing ? last.s : prefix.length;
  const before = tokens[tokens.length - (typing ? 2 : 1)];
  if (before?.t === 'op' && (before.v === '.' || before.v === '.?')) {
    return { target: { mode: 'member', chain: chainBefore(tokens, tokens.length - (typing ? 3 : 2)), partial, from }, bindings };
  }
  return { target: { mode: 'top', partial, from }, bindings };
}

/** The member chain ending at token `end` (inclusive), e.g. `configurations.toConfigFileList()`. */
export function chainBefore(tokens: Token[], end: number): Segment[] {
  const segments: Segment[] = [];
  let i = end;
  while (i >= 0) {
    const tok = tokens[i];
    if (tok.t === 'id') {
      const dot = tokens[i - 1];
      if (dot?.t === 'op' && (dot.v === '.' || dot.v === '.?')) {
        segments.unshift({ k: 'field', name: tok.v, optional: dot.v === '.?' });
        i -= 2;
        continue;
      }
      segments.unshift({ k: 'id', name: tok.v });
      return segments;
    }
    if (tok.t === 'op' && tok.v === ')') {
      const open = matching(tokens, i, '(', ')');
      const name = tokens[open - 1];
      if (open < 0 || name?.t !== 'id') return [];
      const args = tokens.slice(open + 1, i);
      const dot = tokens[open - 2];
      if (dot?.t === 'op' && dot.v === '.') {
        segments.unshift({ k: 'call', name: name.v, args });
        i = open - 3;
        continue;
      }
      // A global function call, e.g. oc_merge(a, b) or the start of a namespaced one.
      segments.unshift({ k: 'call', name: name.v, args });
      segments.unshift({ k: 'id', name: '' });
      return segments;
    }
    if (tok.t === 'op' && tok.v === ']') {
      const open = matching(tokens, i, '[', ']');
      if (open < 0) return [];
      segments.unshift({ k: 'index', args: tokens.slice(open + 1, i), optional: tokens[open].v === '[?' });
      i = open - 1;
      continue;
    }
    return [];
  }
  return segments;
}

/** The index of the opening token that matches the closing one at `close`. */
function matching(tokens: Token[], close: number, open: string, shut: string): number {
  let depth = 0;
  for (let i = close; i >= 0; i--) {
    const v = tokens[i].t === 'op' ? tokens[i].v : '';
    if (v === shut) depth++;
    else if (v === open || (open === '[' && v === '[?')) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Comprehension variables of the calls the cursor is inside, e.g. `x` in `list.map(x, x.`. */
function scopeOf(tokens: Token[]): Analysis['bindings'] {
  const open: number[] = [];
  tokens.forEach((tok, i) => {
    if (tok.t !== 'op') return;
    if (tok.v === '(' || tok.v === '[' || tok.v === '[?' || tok.v === '{') open.push(i);
    else if (tok.v === ')' || tok.v === ']' || tok.v === '}') open.pop();
  });
  const bindings: Analysis['bindings'] = [];
  for (const i of open) {
    const name = tokens[i - 1];
    const dot = tokens[i - 2];
    if (tokens[i].v !== '(' || name?.t !== 'id' || !COMPREHENSIONS.has(name.v) || dot?.t !== 'op' || dot.v !== '.') continue;
    const args = splitArgs(tokens, i + 1);
    // Variables are only bound once their argument is complete (followed by a comma).
    const complete = args.slice(0, -1);
    const isVar = (arg: Token[] | undefined) => arg?.length === 1 && arg[0].t === 'id';
    const vars = complete.length >= 2 && isVar(complete[0]) && isVar(complete[1])
      ? [complete[0][0], complete[1][0]]
      : complete.length >= 1 && isVar(complete[0]) ? [complete[0][0]] : [];
    if (vars.length) bindings.push({ names: vars.map((t) => t.v), at: vars.map((t) => t.s), receiver: chainBefore(tokens, i - 3), method: name.v });
  }
  return bindings;
}

/** The top-level comma-separated arguments from `start` to the end of the tokens. */
function splitArgs(tokens: Token[], start: number): Token[][] {
  const args: Token[][] = [[]];
  let depth = 0;
  for (let i = start; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.t === 'op' && ['(', '[', '[?', '{'].includes(tok.v)) depth++;
    if (tok.t === 'op' && [')', ']', '}'].includes(tok.v)) depth--;
    if (depth === 0 && tok.t === 'op' && tok.v === ',') args.push([]);
    else args[args.length - 1].push(tok);
  }
  return args;
}
