// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Scene } from '../../demo';
import { closePanel, explorerLayout, holdWithStill, resetWorkspace } from './helpers';

/**
 * Go to Symbol in Workspace (Ctrl+T) finds OpenChoreo resources by name, in
 * the repository (and on the cluster when logged in).  DEMO_WORKSPACE=<language>/platform-config
 */
export const symbolSearch: Scene = {
  name: 'symbol-search',
  title: 'Ctrl+T finds OpenChoreo resources by name: types, traits, environments, pipelines',
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    await closePanel(demo);
    await explorerLayout(demo, { files: true, outline: false });
    // The repository index needs a moment after the window opens.
    await demo.pause(2500);
  },
  async run(demo) {
    const page = demo.page;
    await demo.pause(600);
    await demo.press('Control+T');
    await page.locator('.quick-input-widget input').waitFor({ timeout: 10_000 });
    await demo.pause(400);
    await demo.type('autoscaler', 110);
    const rows = page.locator('.quick-input-widget .monaco-list-row', { hasText: /autoscaler/ });
    await rows.first().waitFor({ timeout: 15_000 });
    await demo.pause(900);
    await demo.mark('results', page.locator('.quick-input-widget'));
    await holdWithStill(demo, 'symbol-results', 1600);
    await demo.press('Enter');
    await page.locator('.tab.active', { hasText: /autoscaler/ }).first().waitFor({ timeout: 10_000 });
    await demo.pause(1200);
  },
};

/**
 * Paste a `docker run` command into a YAML file as an OpenChoreo Workload
 * (Paste As…).  DEMO_WORKSPACE=<language>/platform-config
 */
export const pasteAsWorkload: Scene = {
  name: 'paste-as-workload',
  title: 'Paste a docker run command as an OpenChoreo Workload',
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    await closePanel(demo);
    await demo.command('View: Close Primary Side Bar');
    await demo.press('Control+N');
    await demo.page.locator('.tab.active', { hasText: /Untitled/ }).first().waitFor({ timeout: 10_000 });
    await demo.command('Change Language Mode');
    await demo.page.locator('.quick-input-widget input').waitFor({ timeout: 5_000 });
    await demo.type('yaml', 40);
    await demo.pause(600);
    await demo.press('Enter');
    await demo.page.locator('[id="status.editor.mode"]', { hasText: 'YAML' }).waitFor({ timeout: 10_000 });
    await demo.app.evaluate(({ clipboard }) => clipboard.writeText('docker run -d --name greeter -p 8080:9090 -e GREETING=hello ghcr.io/openchoreo/samples/greeter-service:latest'));
  },
  async run(demo) {
    const page = demo.page;
    await demo.pause(800);
    await demo.command('Paste As...');
    const option = page.locator('.action-widget, .quick-input-widget').getByText(/OpenChoreo Workload/).first();
    await option.waitFor({ timeout: 10_000 });
    await demo.pause(800);
    await demo.click(option);
    await page.locator('.monaco-editor .view-lines', { hasText: 'kind: Workload' }).first().waitFor({ timeout: 10_000 });
    await demo.pause(900);
    await holdWithStill(demo, 'pasted-workload', 1800);
    // The untitled file would ask to be saved when editors close after the take.
    await demo.command('View: Revert and Close Editor');
  },
};

/**
 * A runbook: a notebook whose cells run occ commands and OpenChoreo API calls.
 *   DEMO_WORKSPACE=<language>/platform-config (needs occ on PATH; `occ version` needs no login)
 */
export const runbook: Scene = {
  name: 'runbook',
  title: 'OpenChoreo runbooks: notebooks whose cells run occ and API calls',
  requires: ['workspace'],
  async setup(demo) {
    await closePanel(demo);
    await demo.command('View: Close Primary Side Bar');
  },
  async run(demo) {
    const page = demo.page;
    await demo.pause(600);
    await demo.command('OpenChoreo: New Runbook');
    const cells = page.locator('.notebook-editor .cell-list-container .code-cell-row');
    await cells.first().waitFor({ timeout: 15_000 });
    await demo.pause(1200);
    // A cell that needs no login, so the take works anywhere.
    await demo.click(cells.first().locator('.monaco-editor'));
    await demo.press('Control+A');
    await demo.type('occ version', 90);
    await demo.pause(400);
    await page.keyboard.press('Escape');
    const run = cells.first().locator('.run-button-container .codicon-notebook-execute, .run-button-container .action-label').first();
    await cells.first().hover();
    await run.waitFor({ state: 'visible', timeout: 5_000 });
    await demo.click(run);
    // Cell outputs render in the notebook's own webview frame.
    const outputShown = async () => {
      for (const frame of page.frames()) if (await frame.getByText(/Version:/).count().catch(() => 0)) return true;
      return false;
    };
    // The first run may ask for the kernel: pick OpenChoreo.
    const kernel = page.locator('.quick-input-widget .monaco-list-row', { hasText: 'OpenChoreo' }).first();
    if (await kernel.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await demo.click(kernel);
    const deadline = Date.now() + 30_000;
    while (!(await outputShown())) {
      if (Date.now() > deadline) throw new Error('the occ cell printed no output');
      await demo.pause(300);
    }
    await demo.pause(900);
    await holdWithStill(demo, 'runbook-output', 1800);
  },
};
