// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Scene } from '../../demo';
import { expandGitOpsRows, gitopsRow, gitopsTree, glide, hideCursor, hold, parkMouse, showGitOpsView } from './ui';

const APP = 'acme-retail-online-boutique';

/**
 * Argo CD in the GitOps view: the Applications that deploy OpenChoreo
 * resources, with sync, health and revision, and how Argo CD sees each
 * resource. Read-only: the scene shows the Sync action but doesn't run it.
 *   DEMO_WITH=argocd DEMO_WORKSPACE=<a clone of the repository the Applications sync>
 *   (KUBECONFIG must reach the cluster, since VS Code runs with a throwaway HOME)
 */
export const argocdStatus: Scene = {
  name: 'argocd-status',
  title: 'Argo CD in the GitOps view: each Application deploying OpenChoreo resources, with sync, health and its resources',
  requires: ['argocd'],
  async setup(demo) {
    const page = demo.page;
    await showGitOpsView(demo, 620);
    await gitopsRow(page, 'Argo CD').waitFor({ timeout: 60_000 });
    // On a fresh window the Explorer can restore its panes after the first layout: lay it out again.
    await demo.pause(1500);
    await showGitOpsView(demo, 620);
    await gitopsRow(page, APP).waitFor({ timeout: 30_000 });
    // The repository's namespaces fold away: Argo CD is the subject.
    for (const ns of ['(cluster-scoped)', 'acme-retail', 'acme-sandbox']) {
      if (await gitopsRow(page, ns).count()) await expandGitOpsRows(page, [ns], false);
    }
    await demo.command('View: Focus Active Editor Group');
    await parkMouse(page);
  },
  async run(demo) {
    const page = demo.page;
    await demo.pause(800);
    await demo.mark('argocd', gitopsTree(page));
    await demo.pause(900);

    // An Application's sync, health and source.
    const app = gitopsRow(page, APP);
    const tooltip = page.locator('.workbench-hover, .monaco-hover', { hasText: /Argo CD Application/ }).first();
    for (let attempt = 0; ; attempt++) {
      await glide(demo, app.locator('.label-description'));
      if (await tooltip.waitFor({ timeout: 6_000 }).then(() => true, () => false)) break;
      if (attempt === 2) throw new Error('no tooltip on the Argo CD Application');
      await parkMouse(page);
    }
    await demo.pause(1800);

    // The OpenChoreo resources it deploys, each with Argo CD's status.
    await demo.click(app.locator('.monaco-tl-twistie'));
    await gitopsRow(page, 'Component cart').waitFor({ timeout: 10_000 });
    await demo.pause(900);
    await demo.mark('resources', gitopsTree(page));
    await hold(demo, 'argocd-resources', 1600);

    // Sync and Open in Argo CD sit on the row.
    await glide(demo, app);
    await app.locator('.action-label[aria-label="Sync"]').waitFor({ timeout: 5_000 });
    await glide(demo, app.locator('.action-label[aria-label="Sync"]'));
    await demo.pause(1400);
    await hideCursor(demo);
    await demo.pause(600);
  },
};
