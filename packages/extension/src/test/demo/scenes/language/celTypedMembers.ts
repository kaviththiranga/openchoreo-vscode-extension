// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Scene } from '../../demo';
import {
  closePanel, explorerLayout, holdWithStill, moveToLineEnd, openWorkspaceFile, resetWorkspace, selectSuggestion,
  suggestion, suggestWidget, writeWorkspaceFile,
} from './helpers';

const TYPE = 'component-types/config-files.yaml';

/** A component type that writes each config file of the workload into its own ConfigMap. */
const TYPE_LINES = [
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: ClusterComponentType',
  'metadata:',
  '  name: config-files',
  'spec:',
  '  workloadType: deployment',
  '  resources:',
  '    - id: config-file',
  '      forEach: ${configurations.toConfigFileList()}',
  '      var: file',
  '      template:',
  '        apiVersion: v1',
  '        kind: ConfigMap',
  '        metadata:',
  '          name: ',
  '          namespace: ${metadata.namespace}',
  '        data:',
  '          dependencies: ',
];

const line = (prefix: string) => TYPE_LINES.findIndex((l) => l.startsWith(prefix)) + 1;

/**
 * CEL knows the types OpenChoreo renders with: a forEach variable over a
 * helper's results, and a lambda variable over the component's dependencies,
 * complete their fields.
 *   DEMO_WORKSPACE=<language>/platform-config
 */
export const celTypedMembers: Scene = {
  name: 'cel-typed-members',
  title: 'CEL knows the types: forEach and lambda variables complete their fields',
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    writeWorkspaceFile(TYPE, TYPE_LINES);
    await closePanel(demo);
    await explorerLayout(demo, { files: true, outline: false });
    await openWorkspaceFile(demo, TYPE);
    await demo.goTo(line('          name: '), 17);
  },
  async run(demo) {
    const widget = suggestWidget(demo);
    // `file` is each element of configurations.toConfigFileList().
    await demo.type('${file.', 110);
    await suggestion(demo, 'mountPath').waitFor({ timeout: 10_000 });
    await demo.pause(300);
    await demo.mark('foreach', widget);
    await holdWithStill(demo, 'foreach-variable', 1200);
    await selectSuggestion(demo, 'resourceName');
    await demo.type('}', 90);
    await demo.pause(400);

    // A lambda over the component's dependencies.
    await moveToLineEnd(demo, line('          dependencies: ') - line('          name: '));
    await demo.type('${dependencies.items.map(d, d.', 70);
    await suggestion(demo, 'endpoint').waitFor({ timeout: 10_000 });
    await demo.pause(300);
    await demo.mark('lambda', widget);
    await holdWithStill(demo, 'lambda-variable', 1200);
    await selectSuggestion(demo, 'component');
    await demo.type(').join(",")}', 70);
    await demo.page.keyboard.press('Escape');
    await demo.pause(600);
    await holdWithStill(demo, 'done', 800);
  },
};
