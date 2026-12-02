// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Frame } from 'playwright-core';
import type { Demo, Scene } from '../../demo';
import { restorePipeline, newestRelease, setPipeline } from './cluster';
import { PIPELINE } from './data';
import { closePanel, Sidebar } from './sidebar';

/** The observability panel's frame, once its body has `selector` (it renders after the observer answers). */
async function panelFrame(demo: Demo, selector: string, timeoutMs = 60_000): Promise<Frame> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const frame of demo.page.frames()) if (await frame.locator(selector).count().catch(() => 0)) return frame;
    if (Date.now() > deadline) throw new Error(`no panel with ${selector}`);
    await demo.pause(500);
  }
}

async function showBindings(demo: Demo): Promise<Sidebar> {
  await closePanel(demo);
  const sb = new Sidebar(demo);
  await sb.showComponent(PIPELINE.project, PIPELINE.component, ['Release Bindings']);
  return sb;
}

/** Metrics of a deployed environment, from the observability plane (OpenChoreo 1.4). */
export const metricsPanel: Scene = {
  name: 'metrics-panel',
  title: 'Metrics: CPU and memory against requests and limits, requests, errors and latency, in the editor',
  requires: ['cluster'],
  setup: async (demo) => void (await showBindings(demo)),
  async run(demo) {
    const sb = new Sidebar(demo);
    const bindings = sb.node('Release Bindings', sb.node(PIPELINE.component));
    await sb.menu(sb.row('development', bindings), 'Show Metrics');
    const frame = await panelFrame(demo, '.chart svg, .chart .empty');
    await demo.pause(1200);
    await demo.mark('key', frame.locator('body'));
    await demo.click(frame.locator('[data-range="6h"]'));
    await panelFrame(demo, '[data-range="6h"].active');
    await demo.pause(1200);
    await demo.screenshot('metrics');
    await demo.pause(1200);
  },
};

/** The project's runtime topology, from real traffic. */
export const topologyPanel: Scene = {
  name: 'topology-panel',
  title: 'Runtime topology: who calls whom, with requests, errors and latency',
  requires: ['cluster'],
  setup: async (demo) => void (await showBindings(demo)),
  async run(demo) {
    const sb = new Sidebar(demo);
    const bindings = sb.node('Release Bindings', sb.node(PIPELINE.component));
    await sb.menu(sb.row('development', bindings), 'Show Runtime Topology');
    const frame = await panelFrame(demo, 'svg.topology, .empty');
    await demo.pause(1400);
    await demo.mark('key', frame.locator('body'));
    await demo.screenshot('topology');
    await demo.pause(1400);
  },
};

/** Open Locally: kubectl port-forward to the binding's Service, opened through VS Code. */
export const openLocally: Scene = {
  name: 'open-locally',
  title: 'Open Locally: port-forward to a deployed component that is not public',
  requires: ['cluster'],
  setup: async (demo) => void (await showBindings(demo)),
  async run(demo) {
    const page = demo.page;
    const sb = new Sidebar(demo);
    const bindings = sb.node('Release Bindings', sb.node(PIPELINE.component));
    await sb.menu(sb.row('development', bindings), 'Open Locally (Port Forward)');
    const quick = page.locator('.quick-input-widget .monaco-list-row').first();
    if (await quick.waitFor({ timeout: 4_000 }).then(() => true, () => false)) await demo.click(quick);
    const toast = page.locator('.notification-toast', { hasText: /is forwarded to http/ }).first();
    await toast.waitFor({ timeout: 40_000 });
    await demo.pause(800);
    await demo.mark('key', toast);
    await demo.screenshot('forwarded');
    await demo.pause(1200);
    await demo.command('OpenChoreo: Stop Port Forward');
    await demo.pause(600);
  },
};

let release = '';

/** A deploy run in the terminal is followed like one from the editor. */
export const terminalFollow: Scene = {
  name: 'terminal-follow',
  title: 'occ in the terminal: the sidebar refreshes and the deployment is followed to the end',
  requires: ['cluster'],
  async setup(demo) {
    const { v1, v2 } = PIPELINE;
    release = await newestRelease();
    await setPipeline({ development: release, staging: v2, production: v1 });
    await showBindings(demo);
  },
  teardown: async () => restorePipeline(),
  async run(demo) {
    const page = demo.page;
    await demo.command('Terminal: Create New Terminal');
    await page.locator('.terminal-wrapper.active .xterm').first().waitFor({ timeout: 15_000 });
    await demo.pause(1500);
    await demo.type(`occ component deploy ${PIPELINE.component} --project ${PIPELINE.project} --to staging`, 45);
    await demo.press('Enter');
    const status = page.locator('.part.statusbar .statusbar-item', { hasText: /deploying to staging/ }).first();
    await status.waitFor({ timeout: 60_000 });
    await demo.mark('following', status);
    const done = page.locator('.notification-toast', { hasText: /is deployed to staging/ }).first();
    await done.waitFor({ timeout: 300_000 });
    await demo.pause(800);
    await demo.mark('key', done);
    await demo.screenshot('terminal-deployed');
    await demo.pause(1500);
  },
};
