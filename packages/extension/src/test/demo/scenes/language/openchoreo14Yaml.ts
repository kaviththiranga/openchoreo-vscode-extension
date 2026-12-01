// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Scene } from '../../demo';
import {
  closePanel, explorerLayout, holdWithStill, openWorkspaceFile, resetWorkspace, suggestion, waitForSuggestions, workspaceLine, writeWorkspaceFile,
} from './helpers';

const FILE = 'endpoint-types/public-http.yaml';

const LINES = [
  'apiVersion: openchoreo.dev/v1alpha1',
  'kind: ClusterEndpointType',
  'metadata:',
  '  name: public-http',
  'spec:',
  '  parameters:',
  '    openAPIV3Schema:',
  '      type: object',
  '      properties:',
  '        pathPrefix: {type: string, default: /}',
  '  resources:',
  '    - id: route',
  '      includeWhen: ${"external" in visibility}',
  '      template:',
  '        apiVersion: gateway.networking.k8s.io/v1',
  '        kind: HTTPRoute',
  '        metadata:',
  '          name: ${metadata.endpointName}',
  '        spec:',
  '          rules:',
  '            - backendRefs: |',
  '                ${backends.map(b, {"name": b.})}',
];

/**
 * OpenChoreo 1.4 YAML: with openchoreo.schemaVersion at 1.4 (or a 1.4 control
 * plane), EndpointTypes get their own CEL context, e.g. each backend's fields.
 *   DEMO_WORKSPACE=<language>/platform-config
 */
export const openchoreo14Yaml: Scene = {
  name: 'openchoreo-14-yaml',
  title: 'OpenChoreo 1.4 YAML: endpoint types and their CEL',
  requires: ['workspace'],
  async setup(demo) {
    resetWorkspace();
    writeWorkspaceFile('.vscode/settings.json', ['{', '  "openchoreo.schemaVersion": "1.4"', '}']);
    writeWorkspaceFile(FILE, LINES);
    await closePanel(demo);
    await explorerLayout(demo, { files: true, outline: false });
    await openWorkspaceFile(demo, FILE);
  },
  async run(demo) {
    // Members of a backend inside the map() lambda.
    const line = workspaceLine(FILE, '                ${backends');
    const column = LINES[line - 1].indexOf('b.})') + 3;
    await waitForSuggestions(demo, line, column, 'serviceName');
    await demo.press('Control+Space');
    await suggestion(demo, 'serviceName').waitFor({ timeout: 10_000 });
    await demo.pause(500);
    await demo.mark('backend-fields', suggestion(demo, 'serviceName'));
    await holdWithStill(demo, 'backend-fields', 1600);
    await demo.page.keyboard.press('Escape');
  },
};
