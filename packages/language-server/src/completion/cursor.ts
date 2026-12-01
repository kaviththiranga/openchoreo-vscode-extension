// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Where the cursor is in a YAML document, read from indentation so it works
 * on half-typed lines that do not parse: the key path to the cursor (with
 * `[]` for list items), whether a key, a value or a list item is being typed,
 * the text typed so far, and the sibling keys already present.
 */

/** A step of a path: a mapping key, or `[]` for an item of a list. */
export type PathSegment = string;
export const ITEM = '[]';

interface Frame {
  col: number;
  seg: PathSegment;
  /** Distinguishes the items of one list, so siblings stay within their item. */
  id: number;
}

export interface Sibling {
  key: string;
  /** The value on the key's line (empty for nested blocks). */
  value: string;
}

export interface Cursor {
  mode: 'key' | 'value' | 'item';
  /** Path of the mapping (key mode), of the key (value mode), or of the list item (item mode). */
  path: PathSegment[];
  /** The key whose value is being typed (value mode). */
  key?: string;
  /** Text typed so far: the partial key or value. */
  prefix: string;
  /** Column where the typed text starts, for the replacement range. */
  start: number;
  /** Column of the keys at this level. */
  col: number;
  /** Keys already present at this level (key mode), or around the key (value mode). */
  siblings: Sibling[];
}

const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"\-?:,[\]{}][^#]*?|-[^\s#][^#]*?)\s*:(?:\s+|$)/;
const BLOCK_SCALAR = /^[|>][-+0-9]*\s*(#.*)?$/;

function unquote(key: string): string {
  if (key.startsWith('"')) return key.slice(1, -1).replace(/\\(.)/g, '$1');
  if (key.startsWith("'")) return key.slice(1, -1).replace(/''/g, "'");
  return key;
}

interface LineInfo {
  /** Frames enclosing the line's key. */
  frames: Frame[];
  key?: string;
  keyCol?: number;
  value?: string;
}

/**
 * Walk the lines before `end`, keeping the stack of enclosing keys and list
 * items. Returns the stack and, per line, its key.
 */
function scan(lines: string[], end: number): { stack: Frame[]; info: LineInfo[]; nextId: number } {
  const stack: Frame[] = [];
  const info: LineInfo[] = [];
  let nextId = 0;
  let blockCol = -1;
  for (let i = 0; i < end; i++) {
    const line = lines[i] ?? '';
    const indent = line.search(/\S/);
    if (indent < 0 || line.trimStart().startsWith('#')) { info.push({ frames: [...stack] }); continue; }
    if (blockCol >= 0 && indent > blockCol) { info.push({ frames: [...stack] }); continue; }
    blockCol = -1;
    let col = indent;
    let rest = line.slice(indent);
    while (rest === '-' || rest.startsWith('- ')) {
      popWhile(stack, (f) => f.col > col || (f.col === col && f.seg === ITEM));
      stack.push({ col, seg: ITEM, id: nextId++ });
      const after = rest.slice(1);
      col += 1 + (after.length - after.trimStart().length);
      rest = after.trimStart();
    }
    const m = KEY.exec(rest);
    if (!m) { info.push({ frames: [...stack] }); continue; }
    const key = unquote(m[1]);
    popWhile(stack, (f) => f.col >= col);
    const value = rest.slice(m[0].length).replace(/\s+#.*$/, '').trim();
    info.push({ frames: [...stack], key, keyCol: col, value });
    stack.push({ col, seg: key, id: nextId++ });
    if (BLOCK_SCALAR.test(value)) blockCol = col;
  }
  return { stack, info, nextId };
}

function popWhile(stack: Frame[], pred: (f: Frame) => boolean): void {
  while (stack.length && pred(stack[stack.length - 1])) stack.pop();
}

const pathOf = (frames: Frame[]) => frames.map((f) => f.seg);
const identity = (frames: Frame[]) => frames.map((f) => (f.seg === ITEM ? `${ITEM}${f.id}` : f.seg)).join('\u0000');

/** The cursor at `line`, `character`. */
export function readCursor(lines: string[], line: number, character: number): Cursor {
  const { stack, info } = scan(lines, line);
  const text = lines[line] ?? '';
  const before = text.slice(0, character);
  const indent = before.search(/\S/);
  const frames = [...stack];

  // A blank line (up to the cursor): keys at the cursor's column.
  if (indent < 0) {
    popWhile(frames, (f) => f.col >= character);
    return { mode: 'key', path: pathOf(frames), prefix: '', start: character, col: character, siblings: siblingsOf(lines, info, frames, character, line) };
  }

  let col = indent;
  let rest = before.slice(indent);
  let item = false;
  while (rest === '-' || rest.startsWith('- ')) {
    popWhile(frames, (f) => f.col > col || (f.col === col && f.seg === ITEM));
    frames.push({ col, seg: ITEM, id: -1 });
    const after = rest.slice(1);
    col += 1 + (after.length - after.trimStart().length);
    rest = after.trimStart();
    item = true;
  }

  const m = KEY.exec(rest);
  if (m) {
    const key = unquote(m[1]);
    popWhile(frames, (f) => f.col >= col);
    const valueStart = col + m[0].length;
    let prefix = before.slice(valueStart);
    let start = valueStart;
    const quote = /^["']/.exec(prefix);
    if (quote) { prefix = prefix.slice(1); start++; }
    return { mode: 'value', path: [...pathOf(frames), key], key, prefix, start, col, siblings: siblingsOf(lines, info, frames, col, line) };
  }

  // `- partial` or `-` then the cursor: a list item (a scalar or the first key of a mapping).
  if (item && !rest.includes(':')) {
    const flowed = rest.replace(/^["']/, '');
    return { mode: 'item', path: pathOf(frames), prefix: flowed, start: character - flowed.length, col, siblings: [] };
  }

  // A key being typed.
  popWhile(frames, (f) => f.col >= col);
  return { mode: 'key', path: pathOf(frames), prefix: rest, start: col, col, siblings: siblingsOf(lines, info, frames, col, line) };
}

/** Keys (with their values) in the same mapping as the cursor, above and below it. */
function siblingsOf(lines: string[], above: LineInfo[], frames: Frame[], col: number, cursorLine: number): Sibling[] {
  const id = identity(frames);
  const out: Sibling[] = [];
  const all = scan(lines, lines.length).info;
  all.forEach((l, i) => {
    if (i === cursorLine || !l.key || l.keyCol !== col) return;
    // Lines above share frame ids with the cursor's scan; below, compare by position instead.
    const same = i < cursorLine ? identity(above[i]?.frames ?? []) === id : belowInSameBlock(lines, cursorLine, i, col) && pathOf(l.frames).join('/') === pathOf(frames).join('/');
    if (same) out.push({ key: l.key, value: l.value ?? '' });
  });
  return out;
}

/** True if line `i` (below the cursor) is still in the cursor's mapping: no shallower line in between. */
function belowInSameBlock(lines: string[], cursor: number, i: number, col: number): boolean {
  for (let j = cursor + 1; j < i; j++) {
    const line = lines[j];
    const indent = line.search(/\S/);
    if (indent < 0 || line.trimStart().startsWith('#')) continue;
    if (indent < col) return false;
    // A new item of the same list starts a different mapping.
    if (indent === col - 2 && line.trimStart().startsWith('- ')) return false;
  }
  return true;
}
