// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Scene } from '../../demo';
import {
  closePanel, editorToken, explorerLayout, holdWithStill, hover, hoverWidget, openWorkspaceFile, resetWorkspace, writeWorkspaceFile,
} from './helpers';

const TYPE = 'component-types/labelled.yaml';

const TYPE_LINES = [
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: ClusterComponentType',
  'metadata:',
  '  name: labelled',
  'spec:',
  '  workloadType: deployment',
  '  resources:',
  '    - id: config',
  '      template:',
  '        apiVersion: v1',
  '        kind: ConfigMap',
  '        metadata:',
  '          name: ${oc_generate_name(metdata.name, "labels")}',
  '          namespace: ${metadata.namespace}',
  '        data:',
  '          component: ${metadata.componentName}',
];

/**
 * CEL in a template is highlighted and checked: a misspelled variable gets a
 * warning with a Quick Fix, and hovers explain variables and fields.
 *   DEMO_WORKSPACE=<language>/platform-config
 */
export const editorAssists: Scene = {
  name: 'editor-assists',
  title: 'CEL highlighted and checked: Quick Fix for a typo, hover for fields',
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    writeWorkspaceFile(TYPE, TYPE_LINES);
    await closePanel(demo);
    await explorerLayout(demo, { files: true, outline: false });
    await openWorkspaceFile(demo, TYPE);
  },
  async run(demo) {
    const page = demo.page;
    // The typo is underlined.
    await page.locator('.monaco-editor .squiggly-warning').first().waitFor({ timeout: 20_000 });
    await demo.pause(800);
    await holdWithStill(demo, 'highlighted-and-checked', 1200);

    // Quick Fix: Ctrl+. on the typo.
    const typo = editorToken(demo, 'oc_generate_name', 'metdata');
    await demo.click(typo);
    await demo.press('Control+.');
    const fix = page.locator('.action-widget .monaco-list-row', { hasText: "Change to 'metadata'" }).first();
    await fix.waitFor({ timeout: 10_000 });
    await demo.pause(500);
    await demo.mark('quick-fix', fix);
    await holdWithStill(demo, 'quick-fix', 1200);
    await page.keyboard.press('Enter');
    await page.locator('.monaco-editor .squiggly-warning').first().waitFor({ state: 'detached', timeout: 10_000 });
    await demo.pause(600);

    // Hover on a field.
    await hover(demo, editorToken(demo, 'component: ${metadata.componentName}', 'componentName'));
    const tooltip = hoverWidget(demo, 'componentName');
    await tooltip.waitFor({ timeout: 10_000 });
    await demo.pause(400);
    await demo.mark('hover', tooltip);
    await holdWithStill(demo, 'hover', 1400);
  },
};
