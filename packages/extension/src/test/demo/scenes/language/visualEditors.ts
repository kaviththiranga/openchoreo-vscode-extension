// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Frame } from 'playwright-core';
import type { Demo, Scene } from '../../demo';
import { closePanel, holdWithStill, openWorkspaceFile, resetWorkspace, writeWorkspaceFile } from './helpers';

/** The webview frame holding `selector`, looked up again each time (a re-render makes a new frame). */
async function frameWith(demo: Demo, selector: string, timeoutMs = 20_000): Promise<Frame> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const frame of demo.page.frames()) {
      if (await frame.locator(selector).count().catch(() => 0)) return frame;
    }
    if (Date.now() > deadline) throw new Error(`no webview with ${selector}`);
    await demo.pause(250);
  }
}

const TYPE = [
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
  '        port: {type: integer, minimum: 1, maximum: 65535, description: Port the container listens on}',
  '        replicas: {type: integer, default: 1, minimum: 1}',
  '        imagePullPolicy: {type: string, enum: [Always, IfNotPresent, Never], default: IfNotPresent}',
  '  resources:',
  '    - id: deployment',
  '      template:',
  '        apiVersion: apps/v1',
  '        kind: Deployment',
  '        metadata:',
  '          name: ${metadata.name}',
];

const COMPONENT = [
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: Component',
  'metadata:',
  '  name: greeter',
  '  namespace: default',
  'spec:',
  '  owner:',
  '    projectName: shop',
  '  componentType:',
  '    kind: ComponentType',
  '    name: deployment/api-service',
  '  parameters:',
  '    port: 8080 # the HTTP listener',
];

/**
 * The pipeline editor: a DeploymentPipeline as a promotion graph; add a path
 * and the YAML follows.  DEMO_WORKSPACE=<language>/platform-config
 */
export const pipelineEditor: Scene = {
  name: 'pipeline-editor',
  title: 'Visual pipeline editor: the promotion graph of a DeploymentPipeline, edited in place',
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    await closePanel(demo);
    await demo.command('View: Close Primary Side Bar');
    await openWorkspaceFile(demo, 'pipelines/default.yaml');
  },
  async run(demo) {
    await demo.pause(700);
    await demo.command('OpenChoreo: Open Visual Editor');
    let frame = await frameWith(demo, '#add');
    await demo.pause(1400);
    await demo.mark('graph', frame.locator('body'));
    await demo.click(frame.locator('#source'));
    await frame.locator('#source').selectOption('development');
    await demo.pause(400);
    await demo.click(frame.locator('#target'));
    await demo.type('qa', 110);
    await demo.pause(400);
    await demo.click(frame.locator('#add'));
    frame = await frameWith(demo, '.paths li:has-text("development → qa")');
    await demo.pause(900);
    await holdWithStill(demo, 'pipeline-edited', 1600);
    await demo.click(frame.locator('#text'));
    await demo.page.locator('.monaco-editor .view-lines', { hasText: 'name: qa' }).first().waitFor({ timeout: 10_000 });
    await demo.pause(1200);
    await demo.mark('yaml', demo.page.locator('.monaco-editor').first());
    await demo.pause(800);
    await demo.press('Control+S');
  },
};

/**
 * The Component editor: a Component's parameters as the form of its type
 * (from the repository); a change is written back, keeping comments.
 */
export const componentEditor: Scene = {
  name: 'component-editor',
  title: "Visual Component editor: a component's parameters as its type's form, written back to the YAML",
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    writeWorkspaceFile('component-types/api-service.yaml', TYPE);
    writeWorkspaceFile('components/greeter.yaml', COMPONENT);
    await closePanel(demo);
    await demo.command('View: Close Primary Side Bar');
    await openWorkspaceFile(demo, 'components/greeter.yaml');
    // Let the repository index pick up the new type.
    await demo.pause(2500);
  },
  async run(demo) {
    await demo.pause(600);
    await demo.command('OpenChoreo: Open Visual Editor');
    let frame = await frameWith(demo, '.field[data-key=replicas]');
    await demo.pause(1200);
    await demo.mark('form', frame.locator('body'));
    const replicas = frame.locator('.field[data-key=replicas] input');
    await demo.click(replicas);
    await replicas.fill('');
    await demo.type('3', 150);
    await demo.pause(500);
    await demo.click(frame.locator('.field[data-key=imagePullPolicy] select'));
    await frame.locator('.field[data-key=imagePullPolicy] select').selectOption({ label: 'Always' });
    await demo.pause(1200);
    frame = await frameWith(demo, '#text');
    await demo.click(frame.locator('#text'));
    const editor = demo.page.locator('.monaco-editor .view-lines').first();
    await editor.filter({ hasText: 'replicas: 3' }).waitFor({ timeout: 10_000 });
    await editor.filter({ hasText: 'the HTTP listener' }).waitFor({ timeout: 5_000 });
    await demo.pause(900);
    await holdWithStill(demo, 'component-yaml', 1800);
    await demo.press('Control+S');
  },
};
