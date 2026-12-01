// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode';

let outputChannel: vscode.OutputChannel | undefined;

/** The last lines written, for issue reports. */
const recent: string[] = [];
const RECENT_LINES = 200;

function write(line: string): void {
  outputChannel?.appendLine(line);
  recent.push(line);
  if (recent.length > RECENT_LINES) recent.shift();
}

/** The last `count` log lines. */
export function recentLog(count = 60): string[] {
  return recent.slice(-count);
}

/** Initialize the output channel. Call once during extension activation. */
export function initLogger(): void {
  outputChannel = vscode.window.createOutputChannel('OpenChoreo');
}

function timestamp(): string {
  return new Date().toISOString();
}

export const log = {
  info(msg: string): void {
    write(`[${timestamp()}] INFO  ${msg}`);
  },
  error(msg: string, err?: unknown): void {
    const errMsg = err instanceof Error ? `: ${err.message}` : err ? `: ${String(err)}` : '';
    write(`[${timestamp()}] ERROR ${msg}${errMsg}`);
  },
  debug(msg: string): void {
    write(`[${timestamp()}] DEBUG ${msg}`);
  },
};
