// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Scene } from '../../demo';
import { newestRelease, restorePipeline, setPipeline } from './cluster';
import { PIPELINE } from './data';
import { applyBinding, closePanel, Sidebar } from './sidebar';

let release = '';

/**
 * Deployment notifications: after a promotion is saved, the status bar follows
 * the ReleaseBinding until it is ready, then a message offers its logs and resources.
 */
export const deployNotification: Scene = {
  name: 'deploy-notification',
  title: 'Deployment notifications: the status bar follows a promotion until it is ready, then says so',
  requires: ['cluster'],
  async setup(demo) {
    const { component, v1, v2 } = PIPELINE;
    release = await newestRelease();
    await setPipeline({ development: release, staging: v2, production: v1 });
    await closePanel(demo);
    const sb = new Sidebar(demo);
    await sb.showComponent(PIPELINE.project, component, ['Release Bindings']);
  },
  async teardown() {
    await restorePipeline();
  },
  async run(demo) {
    const page = demo.page;
    const sb = new Sidebar(demo);
    const bindings = sb.node('Release Bindings', sb.node(PIPELINE.component));

    await sb.menu(sb.row('development', bindings), 'Promote');
    await applyBinding(demo, release);
    const status = page.locator('.part.statusbar .statusbar-item', { hasText: /deploying to staging/ }).first();
    await status.waitFor({ timeout: 20_000 });
    await demo.pause(600);
    await demo.mark('following', status);
    const done = page.locator('.notification-toast', { hasText: /is deployed to staging/ }).first();
    await done.waitFor({ timeout: 300_000 });
    await demo.pause(700);
    await demo.mark('deployed', done);
    await demo.screenshot('deployed');
    await demo.pause(1800);
  },
};
