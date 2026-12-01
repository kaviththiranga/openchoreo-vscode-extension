// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKLOG_MS, RuntimeLogTail, TailCursor } from '../devloop/runtimeLogTail';

vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode')>();
  return {
    ...actual,
    StatusBarAlignment: { Left: 1 },
    window: { ...actual.window, createStatusBarItem: () => ({ show() {}, dispose() {} }) },
  };
});

const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString();

describe('TailCursor', () => {
  it('writes each line once, though queries overlap at the newest timestamp', () => {
    const cursor = new TailCursor(Date.parse(at(0)));
    expect(cursor.take([{ timestamp: at(1), log: 'a' }, { timestamp: at(2), log: 'b' }]).map((e) => e.log)).toEqual(['a', 'b']);
    expect(cursor.start.toISOString()).toBe(at(2));
    // The next query starts at 10:00:02 (inclusive) and returns b again, plus a second line at that time.
    expect(cursor.take([{ timestamp: at(2), log: 'b' }, { timestamp: at(2), log: 'b2' }, { timestamp: at(3), log: 'c' }]).map((e) => e.log)).toEqual(['b2', 'c']);
    expect(cursor.take([{ timestamp: at(1), log: 'late' }])).toEqual([]);
  });

  it('keeps lines without a timestamp', () => {
    expect(new TailCursor(0).take([{ log: 'no time' }])).toEqual([{ log: 'no time' }]);
  });
});

describe('RuntimeLogTail', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts with recent history, then asks only for newer lines until stopped', async () => {
    const now = Date.parse(at(600));
    const lines: string[] = [];
    const query = vi.fn()
      .mockResolvedValueOnce([{ timestamp: at(590), log: 'api started' }])
      .mockResolvedValueOnce([{ timestamp: at(590), log: 'api started' }, { timestamp: at(603), log: 'GET /health 200' }])
      .mockResolvedValue([]);
    const onStop = vi.fn();
    const tail = new RuntimeLogTail('k', 'api (dev)', { appendLine: (l) => lines.push(l) }, query, onStop, now);
    await tail.start();
    expect(query.mock.calls[0][0].getTime()).toBe(now - BACKLOG_MS);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(query.mock.calls[1][0].toISOString()).toBe(at(590));
    expect(lines.slice(1)).toEqual([`[${at(590)}] api started`, `[${at(603)}] GET /health 200`]);
    tail.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(query).toHaveBeenCalledTimes(2);
    expect(onStop).toHaveBeenCalledOnce();
    expect(tail.running).toBe(false);
  });

  it('stops after repeated errors and says why', async () => {
    const lines: string[] = [];
    const tail = new RuntimeLogTail('k', 'api (dev)', { appendLine: (l) => lines.push(l) }, () => Promise.reject(new Error('403 Forbidden')), () => {});
    await tail.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(tail.running).toBe(false);
    expect(lines.at(-1)).toBe('--- stopped: 403 Forbidden ---');
  });
});
