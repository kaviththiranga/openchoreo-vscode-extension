// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Trace IDs in OpenChoreo log output become links to the trace's span
 * waterfall: `trace_id=…`, `traceId: …`, `"trace_id":"…"` and W3C
 * `traceparent: 00-<id>-…` in runtime logs and pod logs.
 */
import * as vscode from 'vscode';

const TRACE = /\b(?:trace[_-]?id|traceId|traceID|traceparent)["']?\s*[:=]\s*["']?(?:00-)?([0-9a-f]{32})\b/gi;

export interface TraceLink { line: number; start: number; end: number; traceId: string }

export function findTraceIds(text: string): TraceLink[] {
  const out: TraceLink[] = [];
  text.split('\n').forEach((lineText, line) => {
    for (const m of lineText.matchAll(TRACE)) {
      const start = m.index! + m[0].lastIndexOf(m[1]);
      out.push({ line, start, end: start + m[1].length, traceId: m[1].toLowerCase() });
    }
  });
  return out;
}

/** The component and environment of an "OpenChoreo Logs: <component> (<environment>)" channel, from its output URI. */
export function channelScope(uri: { path: string; fragment?: string }): { component?: string; environment?: string } {
  const text = decodeURIComponent(`${uri.path}#${uri.fragment ?? ''}`);
  const m = /OpenChoreo Logs: ([a-z0-9-]+) \(([a-z0-9-]+)\)/.exec(text);
  return m ? { component: m[1], environment: m[2] } : {};
}

export function registerTraceLinks(context: vscode.ExtensionContext, namespace: () => string | undefined): void {
  context.subscriptions.push(
    vscode.languages.registerDocumentLinkProvider({ scheme: 'output' }, {
      provideDocumentLinks(document) {
        const text = document.getText();
        if (!/trace/i.test(text)) return [];
        const scope = channelScope(document.uri);
        return findTraceIds(text).map((t) => {
          const args = encodeURIComponent(JSON.stringify([{ traceId: t.traceId, namespace: namespace(), ...scope }]));
          const link = new vscode.DocumentLink(new vscode.Range(t.line, t.start, t.line, t.end), vscode.Uri.parse(`command:openchoreo.openTrace?${args}`));
          link.tooltip = 'Open the trace';
          return link;
        });
      },
    }),
  );
}
