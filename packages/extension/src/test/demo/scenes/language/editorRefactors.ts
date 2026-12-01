// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Scene } from '../../demo';
import { closePanel, explorerLayout, holdWithStill, openWorkspaceFile, resetWorkspace, workspaceLine, writeWorkspaceFile } from './helpers';

const FILE = 'component-types/web.yaml';

const LINES = [
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: ComponentType',
  'metadata:',
  '  name: web',
  'spec:',
  '  workloadType: deployment',
  '  parameters:',
  '    openAPIV3Schema:',
  '      type: object',
  '      properties:',
  '        replicas: {type: integer, default: 1}',
  '        port: {type: integer, default: 8080}',
  '  resources:',
  '    - id: service',
  '      template:',
  '        apiVersion: v1',
  '        kind: Service',
  '        metadata:',
  '          name: ${metadata.name}',
  '          labels: ${metadata.labels}',
  '          annotations:',
  '            openchoreo.dev/route: ${oc_generate_name(metadata.name, "web")}',
  '        spec:',
  '          ports:',
  '            - port: ${parameters.port}',
  '---',
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: Component',
  'metadata:',
  '  name: storefront',
  'spec:',
  '  owner:',
  '    projectName: default',
  '  componentType:',
  '    kind: ComponentType',
  '    name: deployment/web',
  '  parameters:',
  '    replicas: 2',
];

/**
 * Inlay hints show the defaults a Component leaves out, signature help shows
 * a CEL function's arguments, and Rename changes a parameter everywhere.
 *   DEMO_WORKSPACE=<language>/platform-config
 */
export const editorRefactors: Scene = {
  name: 'editor-refactors',
  title: 'Defaults as inlay hints, CEL signature help, rename a parameter everywhere',
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    writeWorkspaceFile(FILE, LINES);
    await closePanel(demo);
    await explorerLayout(demo, { files: true, outline: false });
    await openWorkspaceFile(demo, FILE);
  },
  async run(demo) {
    const page = demo.page;
    // The Component sets replicas; the type's default port shows after `parameters:`.
    await demo.goTo(LINES.lastIndexOf('  parameters:') + 1, 1);
    const hint = page.locator('.monaco-editor .view-line', { hasText: 'parameters:' }).last().locator('span', { hasText: 'port: 8080' }).first();
    await hint.waitFor({ timeout: 30_000 });
    await demo.pause(600);
    await demo.mark('inlay-hint', hint);
    await holdWithStill(demo, 'inlay-hint', 1400);

    // Signature help inside oc_generate_name(…, |).
    const route = workspaceLine(FILE, '            openchoreo.dev/route:');
    await demo.goTo(route, LINES[route - 1].indexOf('"web"') + 1);
    await demo.press('Control+Shift+Space');
    const signature = page.locator('.parameter-hints-widget.visible');
    await signature.waitFor({ timeout: 10_000 });
    await demo.pause(500);
    await demo.mark('signature-help', signature);
    await holdWithStill(demo, 'signature-help', 1400);
    await page.keyboard.press('Escape');

    // Rename the port parameter: the schema key and its CEL use change together.
    const port = workspaceLine(FILE, '        port: {type');
    await demo.goTo(port, 10);
    await demo.press('F2');
    const input = page.locator('.rename-box input');
    await input.waitFor({ timeout: 10_000 });
    await demo.pause(500);
    await input.fill('');
    await demo.type('httpPort', 90);
    await demo.pause(500);
    await holdWithStill(demo, 'rename-input', 900);
    await page.keyboard.press('Enter');
    await page.locator('.monaco-editor .view-line', { hasText: '${parameters.httpPort}' }).first().waitFor({ timeout: 10_000 });
    await demo.pause(700);
    await holdWithStill(demo, 'renamed', 1400);
  },
};
