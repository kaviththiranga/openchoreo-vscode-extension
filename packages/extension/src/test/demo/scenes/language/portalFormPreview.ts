// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Frame } from 'playwright-core';
import type { Demo, Scene } from '../../demo';
import { closePanel, holdWithStill, newLine, openWorkspaceFile, resetWorkspace, workspaceLine, writeWorkspaceFile } from './helpers';

const FILE = 'component-types/api-service.yaml';

const LINES = [
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: ComponentType',
  'metadata:',
  '  name: api-service',
  'spec:',
  '  workloadType: deployment',
  '  parameters:',
  '    openAPIV3Schema:',
  '      type: object',
  '      required: [port]',
  '      properties:',
  '        port:',
  '          type: integer',
  '          minimum: 1',
  '          maximum: 65535',
  '          description: Port the container listens on',
  '        imagePullPolicy:',
  '          type: string',
  '          enum: [Always, IfNotPresent, Never]',
  '          default: IfNotPresent',
  '        tags:',
  '          type: array',
  '          items: {type: string}',
  '  environmentConfigs:',
  '    openAPIV3Schema:',
  '      type: object',
  '      properties:',
  '        replicas: {type: integer, default: 1, minimum: 1}',
  '        resources:',
  '          type: object',
  '          default: {}',
  '          properties:',
  '            cpu: {type: string, default: 100m}',
  '            memory: {type: string, default: 256Mi}',
  '  resources:',
  '    - id: deployment',
  '      template:',
  '        apiVersion: apps/v1',
  '        kind: Deployment',
  '        metadata:',
  '          name: ${metadata.name}',
];

/** The preview's page: the webview frame that holds the form. */
async function formFrame(demo: Demo): Promise<Frame> {
  for (let i = 0; i < 80; i++) {
    for (const frame of demo.page.frames()) {
      if (await frame.locator('#values').count().catch(() => 0)) return frame;
    }
    await demo.pause(250);
  }
  throw new Error('the Portal Form preview did not open');
}

/**
 * Wait for `selector` (with `text`) in the form. Each edit of the YAML can
 * render the form again in a new frame, so look the frame up on every try.
 */
async function waitInForm(demo: Demo, selector: string, text?: string | RegExp, timeoutMs = 15_000): Promise<Frame> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const frame = await formFrame(demo);
    const found = await frame.locator(selector, text ? { hasText: text } : {}).first()
      .waitFor({ timeout: 1_500 }).then(() => true, () => false);
    if (found) return frame;
    if (Date.now() > deadline) throw new Error(`no ${selector}${text ? ` with ${text}` : ''} in the Portal Form preview`);
  }
}

/**
 * Preview Portal Form: the form the portal builds from a type's
 * openAPIV3Schema, beside the YAML. Fill it in, add an item, see the values it
 * sends and the checks it makes; add a property and the form follows.
 *   DEMO_WORKSPACE=<language>/platform-config
 */
export const portalFormPreview: Scene = {
  name: 'portal-form-preview',
  title: "Preview Portal Form: the form developers fill in for a type's schema, live beside the YAML",
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    writeWorkspaceFile(FILE, LINES);
    await closePanel(demo);
    // The form needs the room: no side bar.
    await demo.command('View: Close Primary Side Bar');
    await openWorkspaceFile(demo, FILE);
  },
  async run(demo) {
    await demo.pause(800);
    await demo.command('OpenChoreo: Preview Portal Form');
    let frame = await formFrame(demo);
    await demo.pause(1200);
    await demo.mark('form', frame.locator('body'));

    // A required port, out of range first: the form says so.
    const port = frame.locator('.field[data-key=port] input');
    await demo.click(port);
    await demo.type('70000', 120);
    await frame.locator('#problems', { hasText: 'valid value' }).waitFor({ timeout: 5_000 });
    await demo.pause(1200);
    await port.fill('');
    await demo.type('8080', 120);
    await frame.locator('#values', { hasText: 'port: 8080' }).waitFor({ timeout: 5_000 });
    await demo.pause(600);

    await demo.click(frame.locator('.field[data-key=imagePullPolicy] select'));
    await demo.pause(400);
    await frame.locator('.field[data-key=imagePullPolicy] select').selectOption({ label: 'Always' });
    await demo.pause(600);

    await demo.click(frame.locator('.field[data-key=tags] > button.add'));
    await demo.pause(400);
    await demo.click(frame.locator('.field[data-key=tags] .items input').first());
    await demo.type('public-api', 90);
    await frame.locator('#values', { hasText: 'public-api' }).waitFor({ timeout: 5_000 });
    await demo.pause(700);
    await holdWithStill(demo, 'form-values', 1800);

    // The environment configs tab.
    await demo.click(frame.locator('.section-tab', { hasText: 'environmentConfigs' }));
    await demo.pause(1600);
    await demo.click(frame.locator('.section-tab', { hasText: 'parameters' }));
    await demo.pause(600);

    // A new property in the schema shows up in the form.
    await demo.command('View: Focus First Editor Group');
    const line = workspaceLine(FILE, '          items: {type: string}');
    await demo.goTo(line, 34);
    // The status bar shows the new position a moment late; newLine reads it.
    await demo.page.locator('[id="status.editor.selection"]', { hasText: `Ln ${line},` }).waitFor({ timeout: 5_000 });
    await newLine(demo, 8);
    await demo.type('healthPath: {type: string, default: /healthz}', 60);
    // The new field starts from its default, and what was typed before the schema changed is still there.
    await waitInForm(demo, '#values', 'healthPath: /healthz');
    frame = await waitInForm(demo, '#values', /port: 8080[\s\S]*public-api/);
    await demo.pause(900);
    await demo.mark('new-field', frame.locator('.field[data-key=healthPath]'));
    await holdWithStill(demo, 'form-new-field', 1800);
    // Saved, so closing editors after the take asks nothing (the next scene resets the workspace).
    await demo.command('View: Focus First Editor Group');
    await demo.press('Control+S');
  },
};
