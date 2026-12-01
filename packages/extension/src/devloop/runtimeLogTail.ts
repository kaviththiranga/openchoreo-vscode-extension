// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Follow a component's runtime logs as they arrive. The observer has no
 * streaming API, so this asks for what came after the newest line it has
 * seen, every few seconds, and writes only lines it hasn't written before.
 */
import * as vscode from 'vscode';
import { log } from '../logging/logger';

export interface TailEntry {
  timestamp?: string;
  log: string;
}

export type LogQuery = (start: Date, end: Date) => Promise<TailEntry[]>;

/** How far back the first query looks, so the output starts with some context. */
export const BACKLOG_MS = 5 * 60_000;
const POLL_MS = 3_000;
const MAX_ERRORS = 5;

/**
 * Keeps the newest timestamp seen and the lines at that timestamp: the next
 * query starts at that instant (the observer's start time is inclusive), so
 * those lines come back and must not be written twice.
 */
export class TailCursor {
  private newest = 0;
  private atNewest = new Set<string>();

  constructor(start: number) {
    this.newest = start;
  }

  get start(): Date {
    return new Date(this.newest);
  }

  /** The entries not written yet, oldest first. */
  take(entries: TailEntry[]): TailEntry[] {
    const fresh: TailEntry[] = [];
    for (const entry of entries) {
      const time = entry.timestamp ? Date.parse(entry.timestamp) : NaN;
      if (Number.isNaN(time)) {
        fresh.push(entry);
        continue;
      }
      if (time < this.newest) continue;
      const key = `${entry.timestamp}\u0000${entry.log}`;
      if (time === this.newest && this.atNewest.has(key)) continue;
      if (time > this.newest) {
        this.newest = time;
        this.atNewest = new Set();
      }
      this.atNewest.add(key);
      fresh.push(entry);
    }
    return fresh;
  }
}

export class RuntimeLogTail implements vscode.Disposable {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly stopItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 97);
  private errors = 0;
  private stopped = false;

  constructor(
    readonly key: string,
    private readonly title: string,
    private readonly channel: { appendLine(line: string): void },
    private readonly query: LogQuery,
    private readonly onStop: () => void,
    now = Date.now(),
    private readonly cursor = new TailCursor(now - BACKLOG_MS),
  ) {
    this.stopItem.name = 'OpenChoreo Runtime Logs';
    this.stopItem.text = `$(debug-stop) Following ${title}`;
    this.stopItem.tooltip = 'Stop following these runtime logs';
    this.stopItem.command = { title: 'Stop', command: 'openchoreo.stopFollowingLogs', arguments: [key] };
    this.stopItem.show();
  }

  get running(): boolean {
    return !this.stopped;
  }

  /** Query once now, then keep going until stopped. */
  async start(): Promise<void> {
    this.channel.appendLine(`--- following runtime logs for ${this.title} (last ${BACKLOG_MS / 60_000} minutes first) ---`);
    await this.poll();
  }

  async poll(): Promise<void> {
    if (this.stopped) return;
    try {
      const entries = await this.query(this.cursor.start, new Date());
      this.errors = 0;
      for (const entry of this.cursor.take(entries)) {
        this.channel.appendLine(entry.timestamp ? `[${entry.timestamp}] ${entry.log}` : entry.log);
      }
    } catch (err) {
      log.error(`Following runtime logs for ${this.title} failed`, err);
      if (++this.errors >= MAX_ERRORS) {
        this.channel.appendLine(`--- stopped: ${err instanceof Error ? err.message : String(err)} ---`);
        this.dispose();
        return;
      }
    }
    if (!this.stopped) this.timer = setTimeout(() => void this.poll(), POLL_MS);
  }

  dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.stopItem.dispose();
    this.onStop();
  }
}
