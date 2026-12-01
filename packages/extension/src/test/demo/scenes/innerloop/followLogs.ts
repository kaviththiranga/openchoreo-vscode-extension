// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import * as path from 'path';
import type { Scene } from '../../demo';
import { contextMenu, parkMouse, presetPanel, resetWorkbench, treeNode, treeRow, workspaceFolder } from './helpers';
import { revealComponent } from './tree';
import { seedLinks } from './tunnels';

/**
 * Follow Runtime Logs: right-click a deployed environment → new log lines
 * arrive in the Output panel as the service writes them; stop from the status bar.
 * Workspace: innerloop/snip-digest (its workload.yaml makes fresh log lines in setup).
 */
export const followLogs: Scene = {
  name: 'follow-runtime-logs',
  title: 'Follow Runtime Logs: new lines from the observability plane as they arrive, until you stop',
  requires: ['cluster'],
  async setup(demo) {
    await seedLinks(path.join(workspaceFolder(), 'workload.yaml'), 'development');
    await resetWorkbench(demo);
    await presetPanel(demo, true);
    await revealComponent(demo, 'url-shortener', 'snip-api-service', { bindings: true });
    await parkMouse(demo.page);
  },
  async run(demo) {
    const page = demo.page;
    const environment = treeRow(page, 'development', treeNode(page, 'snip-api-service'));
    await environment.waitFor({ timeout: 15_000 });
    await demo.pause(700);
    await demo.click(await contextMenu(demo, environment, 'Follow Runtime Logs'));
    await parkMouse(page);

    const output = page.locator('.part.panel .view-lines');
    await output.filter({ hasText: /following runtime logs/ }).first().waitFor({ timeout: 30_000 });
    // More traffic while following: the new lines show up on their own.
    await seedLinks(path.join(workspaceFolder(), 'workload.yaml'), 'development');
    await output.filter({ hasText: /path=\/r\// }).first().waitFor({ timeout: 90_000 });
    await demo.pause(900);
    await demo.mark('key', page.locator('.part.panel'));
    await demo.screenshot('following');
    await demo.pause(1500);

    const stop = page.locator('.part.statusbar .statusbar-item', { hasText: /Following snip-api-service/ }).first();
    await demo.click(stop);
    await stop.waitFor({ state: 'detached', timeout: 10_000 });
    await demo.pause(800);
  },
};
