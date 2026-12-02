// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Small, dependency-free charts for the observability panels, rendered as
 * SVG on the extension side: line charts, bars, a span waterfall and the
 * runtime topology graph. Colours come from the editor theme.
 */
import type { Point, SpanInfo, Topology, TopologyNodeRef } from './observerClient';

export const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const formatCpu = (cores: number | null | undefined) => (cores == null ? '–' : cores > 0 && cores < 0.0005 ? '<1m' : cores < 1 ? `${Math.round(cores * 1000)}m` : `${cores.toFixed(2)} cores`);
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return '–';
  const units = ['B', 'Ki', 'Mi', 'Gi', 'Ti'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)}${units[i]}`;
}
export const formatSeconds = (s: number | null | undefined) => (s == null ? '–' : s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(2)} s`);
export const formatMs = (ms: number | null | undefined) => (ms == null ? '–' : ms < 1000 ? `${Math.round(ms)} ms` : ms < 3_600_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 3_600_000).toFixed(1)} h`);
export const formatMoney = (n: number | null | undefined) => (n == null ? '–' : n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(2)}`);
export const formatPercent = (r: number | null | undefined) => (r == null || Number.isNaN(r) ? '–' : `${(r * 100).toFixed(r < 0.01 && r > 0 ? 2 : 1)}%`);

const COLORS = ['var(--vscode-charts-blue)', 'var(--vscode-charts-orange)', 'var(--vscode-charts-green)', 'var(--vscode-charts-purple)', 'var(--vscode-charts-red)', 'var(--vscode-charts-yellow)'];

export interface Series { label: string; points: Point[] | undefined; color?: string; dashed?: boolean }

/** A line chart of time series sharing one y axis. Empty series show "No data". */
export function lineChart(title: string, series: Series[], format: (v: number) => string, width = 560, height = 160): string {
  const all = series.flatMap((s) => (s.points ?? []).map((p) => ({ t: Date.parse(p.timestamp), v: Number(p.value) }))).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v));
  const head = `<div class="chart"><div class="chart-title">${esc(title)}</div>`;
  if (!all.length) return `${head}<div class="empty">No data in this window.</div></div>`;
  const pad = { l: 56, r: 8, t: 8, b: 20 };
  const t0 = Math.min(...all.map((p) => p.t));
  const t1 = Math.max(...all.map((p) => p.t));
  const max = Math.max(...all.map((p) => p.v)) || 1;
  const x = (t: number) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * (width - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / max) * (height - pad.t - pad.b);
  const lines = series.map((s, i) => {
    const pts = (s.points ?? []).map((p) => `${x(Date.parse(p.timestamp)).toFixed(1)},${y(Number(p.value)).toFixed(1)}`).join(' ');
    return pts ? `<polyline fill="none" stroke="${s.color ?? COLORS[i % COLORS.length]}" stroke-width="1.6"${s.dashed ? ' stroke-dasharray="4 3"' : ''} points="${pts}"/>` : '';
  }).join('');
  const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const axes = `<line x1="${pad.l}" y1="${height - pad.b}" x2="${width - pad.r}" y2="${height - pad.b}" class="axis"/>`
    + `<text x="${pad.l - 4}" y="${pad.t + 8}" class="tick" text-anchor="end">${esc(format(max))}</text>`
    + `<text x="${pad.l - 4}" y="${height - pad.b}" class="tick" text-anchor="end">${esc(format(0))}</text>`
    + `<text x="${pad.l}" y="${height - 4}" class="tick">${time(t0)}</text>`
    + `<text x="${width - pad.r}" y="${height - 4}" class="tick" text-anchor="end">${time(t1)}</text>`;
  const legend = series.map((s, i) => {
    const last = s.points?.length ? format(Number(s.points[s.points.length - 1].value)) : '–';
    return `<span class="legend"><i style="background:${s.color ?? COLORS[i % COLORS.length]}"></i>${esc(s.label)} <b>${esc(last)}</b></span>`;
  }).join('');
  return `${head}<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(title)}">${axes}${lines}</svg><div class="legends">${legend}</div></div>`;
}

/** Vertical bars, e.g. deployments per day. */
export function barChart(title: string, bars: Array<{ label: string; value: number }>, width = 560, height = 120): string {
  const head = `<div class="chart"><div class="chart-title">${esc(title)}</div>`;
  if (!bars.length) return `${head}<div class="empty">No data in this window.</div></div>`;
  const max = Math.max(...bars.map((b) => b.value)) || 1;
  const w = (width - 8) / bars.length;
  const rects = bars.map((b, i) => {
    const h = (b.value / max) * (height - 24);
    return `<rect x="${(4 + i * w + 1).toFixed(1)}" y="${(height - 18 - h).toFixed(1)}" width="${Math.max(1, w - 2).toFixed(1)}" height="${h.toFixed(1)}" class="bar"><title>${esc(b.label)}: ${b.value}</title></rect>`;
  }).join('');
  return `${head}<svg viewBox="0 0 ${width} ${height}" width="100%">${rects}<text x="4" y="${height - 4}" class="tick">${esc(bars[0].label)}</text><text x="${width - 4}" y="${height - 4}" class="tick" text-anchor="end">${esc(bars[bars.length - 1].label)}</text></svg></div>`;
}

export interface WaterfallRow { span: SpanInfo; depth: number; offsetPct: number; widthPct: number }

/** Spans in tree order (parents before children), placed on the trace's time line. */
export function waterfall(spans: SpanInfo[]): WaterfallRow[] {
  const start = (s: SpanInfo) => Date.parse(s.startTime ?? '');
  const valid = spans.filter((s) => Number.isFinite(start(s)));
  if (!valid.length) return [];
  const t0 = Math.min(...valid.map(start));
  const t1 = Math.max(...valid.map((s) => start(s) + (s.durationNs ?? 0) / 1e6));
  const total = Math.max(1, t1 - t0);
  const ids = new Set(valid.map((s) => s.spanId));
  const children = new Map<string, SpanInfo[]>();
  for (const s of valid) {
    const parent = s.parentSpanId && ids.has(s.parentSpanId) ? s.parentSpanId : '';
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(s);
  }
  const rows: WaterfallRow[] = [];
  const walk = (parent: string, depth: number) => {
    for (const s of (children.get(parent) ?? []).sort((a, b) => start(a) - start(b))) {
      rows.push({ span: s, depth, offsetPct: ((start(s) - t0) / total) * 100, widthPct: Math.max(0.3, (((s.durationNs ?? 0) / 1e6) / total) * 100) });
      walk(s.spanId, depth + 1);
    }
  };
  walk('', 0);
  return rows;
}

export function waterfallHtml(rows: WaterfallRow[]): string {
  if (!rows.length) return '<div class="empty">No spans.</div>';
  return `<div class="waterfall">${rows.map((r) => {
    const error = r.span.status?.code && /error/i.test(r.span.status.code);
    const attrs = Object.entries(r.span.attributes ?? {}).slice(0, 12).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n');
    return `<div class="span-row" title="${esc(`${r.span.spanName}\n${formatSeconds((r.span.durationNs ?? 0) / 1e9)}${r.span.status?.message ? `\n${r.span.status.message}` : ''}${attrs ? `\n\n${attrs}` : ''}`)}">`
      + `<div class="span-name" style="padding-left:${r.depth * 12}px">${esc(r.span.spanName ?? r.span.spanId)}</div>`
      + `<div class="span-track"><div class="span-bar${error ? ' error' : ''}" style="left:${r.offsetPct.toFixed(2)}%;width:${r.widthPct.toFixed(2)}%"></div></div>`
      + `<div class="span-time">${esc(formatSeconds((r.span.durationNs ?? 0) / 1e9))}</div></div>`;
  }).join('')}</div>`;
}

export const nodeId = (n: TopologyNodeRef) => `${n.kind}:${n.namespace ?? ''}/${n.project ?? ''}/${n.component ?? n.name ?? n.host ?? n.service ?? ''}`;
export const nodeLabel = (n: TopologyNodeRef) => n.component ?? n.name ?? n.host ?? n.service ?? n.kind;

/** Columns for the topology: callers left of callees (longest path from a source), gateways first. */
export function layoutTopology(topo: Topology): Map<string, { column: number; row: number }> {
  const ids = new Set(topo.nodes.map(nodeId));
  for (const e of topo.edges) { ids.add(nodeId(e.source)); ids.add(nodeId(e.target)); }
  const column = new Map<string, number>([...ids].map((id) => [id, id.startsWith('gateway:') ? 0 : -1]));
  for (const id of ids) if (column.get(id)! < 0 && !topo.edges.some((e) => nodeId(e.target) === id)) column.set(id, 0);
  for (let pass = 0; pass < ids.size; pass++) {
    let moved = false;
    for (const e of topo.edges) {
      const s = column.get(nodeId(e.source)) ?? 0;
      const t = nodeId(e.target);
      if ((column.get(t) ?? -1) < s + 1 && s + 1 < ids.size) { column.set(t, s + 1); moved = true; }
    }
    if (!moved) break;
  }
  const rows = new Map<number, number>();
  const out = new Map<string, { column: number; row: number }>();
  for (const id of [...ids].sort()) {
    const c = Math.max(0, column.get(id) ?? 0);
    const r = rows.get(c) ?? 0;
    rows.set(c, r + 1);
    out.set(id, { column: c, row: r });
  }
  return out;
}

export function topologySvg(topo: Topology): string {
  const layout = layoutTopology(topo);
  if (!layout.size) return '<div class="empty">No traffic between components in this window.</div>';
  const W = 190, H = 64, GX = 90, GY = 28;
  const pos = (id: string) => { const p = layout.get(id)!; return { x: 16 + p.column * (W + GX), y: 16 + p.row * (H + GY) }; };
  const cols = Math.max(...[...layout.values()].map((p) => p.column)) + 1;
  const rows = Math.max(...[...layout.values()].map((p) => p.row)) + 1;
  const width = 32 + cols * W + (cols - 1) * GX;
  const height = 32 + rows * H + (rows - 1) * GY;
  const byId = new Map(topo.nodes.map((n) => [nodeId(n), n]));
  const edges = topo.edges.map((e) => {
    const a = pos(nodeId(e.source)); const b = pos(nodeId(e.target));
    const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2;
    const errors = e.metrics?.requestCount ? (e.metrics.unsuccessfulRequestCount ?? 0) / e.metrics.requestCount : 0;
    const label = e.metrics?.requestCount !== undefined ? `${Math.round(e.metrics.requestCount)} req${errors ? ` · ${formatPercent(errors)} err` : ''}` : '';
    return `<path d="M${x1},${y1} C${x1 + GX / 2},${y1} ${x2 - GX / 2},${y2} ${x2},${y2}" class="edge${errors > 0.05 ? ' bad' : ''}" marker-end="url(#arrow)"/>`
      + (label ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 4}" class="edge-label" text-anchor="middle">${esc(label)}</text>` : '');
  }).join('');
  const nodes = [...layout.keys()].map((id) => {
    const { x, y } = pos(id);
    const n = byId.get(id) ?? { kind: id.split(':')[0] as TopologyNodeRef['kind'], name: id.split('/').pop() };
    const m = (n as { metrics?: { requestCount?: number; unsuccessfulRequestCount?: number; latencyP90?: number } }).metrics;
    const errors = m?.requestCount ? (m.unsuccessfulRequestCount ?? 0) / m.requestCount : 0;
    const sub = m ? `${m.requestCount !== undefined ? `${Math.round(m.requestCount)} req` : ''}${m.latencyP90 !== undefined ? ` · p90 ${formatSeconds(m.latencyP90)}` : ''}` : n.kind;
    return `<g class="node ${n.kind}${errors > 0.05 ? ' bad' : ''}"><rect x="${x}" y="${y}" width="${W}" height="${H}" rx="6"/>`
      + `<text x="${x + 10}" y="${y + 24}" class="node-title">${esc(nodeLabel(n))}</text>`
      + `<text x="${x + 10}" y="${y + 44}" class="node-sub">${esc(sub)}</text></g>`;
  }).join('');
  return `<svg viewBox="0 0 ${width} ${height}" width="${width}" class="topology"><defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" class="arrow"/></marker></defs>${edges}${nodes}</svg>`;
}

export const STYLE = `
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 8px 16px 24px; }
h2 { margin: 8px 0 2px; } .sub { color: var(--vscode-descriptionForeground); margin: 0 0 12px; }
.toolbar { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0 12px; }
.toolbar button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 3px 10px; cursor: pointer; border-radius: 2px; font: inherit; }
.toolbar button.active { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(420px, 1fr)); gap: 14px; }
.chart { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 8px 10px; }
.chart-title { font-weight: 600; margin-bottom: 4px; }
.axis { stroke: var(--vscode-panel-border); } .tick { fill: var(--vscode-descriptionForeground); font-size: 10px; }
.legends { display: flex; gap: 12px; flex-wrap: wrap; font-size: 0.9em; } .legend i { display: inline-block; width: 10px; height: 3px; margin-right: 4px; vertical-align: middle; }
.bar { fill: var(--vscode-charts-blue); }
.empty, .note { color: var(--vscode-descriptionForeground); padding: 6px 0; }
.error-box { color: var(--vscode-errorForeground); border: 1px solid var(--vscode-inputValidation-errorBorder); padding: 8px; border-radius: 3px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; margin-bottom: 14px; }
.card { border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 10px 12px; } .card .v { font-size: 1.6em; font-weight: 600; margin: 4px 0; }
.card .k { color: var(--vscode-descriptionForeground); } .badge { border-radius: 8px; padding: 0 7px; font-size: 0.85em; border: 1px solid var(--vscode-panel-border); }
.Elite, .High { color: var(--vscode-charts-green); } .Medium { color: var(--vscode-charts-yellow); } .Low { color: var(--vscode-charts-red); }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); } th { font-weight: 600; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.waterfall { font-size: 0.92em; } .span-row { display: grid; grid-template-columns: 36% 1fr 80px; gap: 8px; align-items: center; padding: 2px 0; border-bottom: 1px solid var(--vscode-panel-border); }
.span-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .span-track { position: relative; height: 10px; background: var(--vscode-editorWidget-background); }
.span-bar { position: absolute; top: 0; height: 10px; background: var(--vscode-charts-blue); border-radius: 2px; } .span-bar.error { background: var(--vscode-charts-red); } .span-time { text-align: right; font-variant-numeric: tabular-nums; }
.topology-wrap { overflow: auto; } .node rect { fill: var(--vscode-editorWidget-background); stroke: var(--vscode-charts-blue); } .node.gateway rect { stroke: var(--vscode-charts-purple); }
.node.external rect { stroke: var(--vscode-descriptionForeground); stroke-dasharray: 4 3; } .node.bad rect { stroke: var(--vscode-charts-red); stroke-width: 2; }
.node-title { fill: var(--vscode-foreground); font-weight: 600; font-size: 13px; } .node-sub, .edge-label { fill: var(--vscode-descriptionForeground); font-size: 11px; }
.edge { fill: none; stroke: var(--vscode-descriptionForeground); stroke-width: 1.4; } .edge.bad { stroke: var(--vscode-charts-red); } .arrow { fill: var(--vscode-descriptionForeground); }
a { color: var(--vscode-textLink-foreground); cursor: pointer; }
`;
