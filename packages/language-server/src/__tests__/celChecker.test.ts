// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { checkCelExpressions, closest } from '../validation/celChecker';
import { validateDocument } from '../validation/validator';
import { schemas, yaml } from './complete';

/** CEL warnings for a document: message and the flagged text. */
function check(text: string, kind = /kind: (\w+)/.exec(text)![1]) {
  const doc = TextDocument.create('file:///t.yaml', 'yaml', 1, text);
  return checkCelExpressions(doc, kind).map((d) => ({ message: d.message, text: doc.getText(d.range), data: d.data }));
}
const messages = (text: string) => check(text).map((d) => d.message);

const componentType = (expr: string, ...extra: string[]) => yaml('ComponentType',
  'spec:',
  '  workloadType: deployment',
  '  parameters:',
  '    openAPIV3Schema:',
  '      type: object',
  '      properties:',
  '        replicas: {type: integer}',
  '        tier: {type: string}',
  '        labels: {type: object, additionalProperties: {type: string}}',
  '  resources:',
  '    - id: deployment',
  '      template:',
  `        name: ${expr}`,
  ...extra,
);

describe('CEL names', () => {
  it('unknown variables, with the closest name and a fix', () => {
    expect(check(componentType('${metdata.name}'))).toEqual([
      { message: "Unknown variable 'metdata'. Did you mean 'metadata'?", text: 'metdata', data: { replace: 'metadata' } },
    ]);
  });

  it('unknown fields of OpenChoreo types, nested too', () => {
    expect(check(componentType('${metadata.componentNme}'))).toEqual([
      expect.objectContaining({ message: "'componentNme' is not a field of MetadataContext. Did you mean 'componentName'?", text: 'componentNme' }),
    ]);
    expect(check(componentType('${gateway.ingress.external.htps.host}')).map((d) => d.text)).toEqual(['htps']);
    expect(messages(componentType("${workload.endpoints['http'].prot}"))).toEqual(["'prot' is not a field of EndpointData. Did you mean 'port'?"]);
  });

  it('parameters against the schema; open maps and missing schemas are not checked', () => {
    expect(messages(componentType('${parameters.replicaz}'))).toEqual(["'replicaz' is not a field of this object. Did you mean 'replicas'?"]);
    expect(messages(componentType('${parameters.labels.anything}'))).toEqual([]);
    expect(messages(yaml('ComponentType', 'spec:', '  resources:', '    - id: x', '      template:', '        name: ${parameters.whatever}'))).toEqual([]);
  });

  it('forEach and lambda variables, with their fields', () => {
    const each = (expr: string) => componentType(expr).replace('    - id: deployment', '    - id: deployment\n      forEach: ${configurations.toConfigFileList()}\n      var: file');
    expect(messages(each('${file.resourceName}'))).toEqual([]);
    expect(check(each('${file.mountPth}')).map((d) => d.text)).toEqual(['mountPth']);
    expect(messages(componentType('${dependencies.items.map(d, d.component).join(",")}'))).toEqual([]);
    expect(check(componentType('${dependencies.items.map(d, d.compnent)}')).map((d) => d.data)).toEqual([{ replace: 'component' }]);
    expect(messages(componentType('${dependencies.items.exists(i, v, v.endpoint == "http" && i > 0)}'))).toEqual([]);
  });

  it('helpers and functions', () => {
    expect(messages(componentType('${configurations.toVolume()}'))).toEqual(["'toVolume' is not a helper of configurations. Did you mean 'toVolumes'?"]);
    expect(messages(componentType('${oc_generate_nam(metadata.name)}'))).toEqual(["Unknown function 'oc_generate_nam'. Did you mean 'oc_generate_name'?"]);
    expect(messages(componentType('${has(parameters.tier) ? oc_merge(metadata.labels, {"a": "b"}) : math.greatest([1, 2])}'))).toEqual([]);
    expect(messages(componentType('${metadata.name.split("-").map(s, s.upperAscii()).join("")}'))).toEqual([]);
  });

  it('variables only where they exist', () => {
    expect(messages(componentType('${trait.name}'))).toEqual(["Unknown variable 'trait'."]);
    expect(messages(yaml('Trait', 'spec:', '  creates:', '    - template:', '        name: ${trait.instanceName}'))).toEqual([]);
    expect(messages(componentType('${resource.kind}'))).toEqual(["Unknown variable 'resource'."]);
    expect(messages(yaml('ComponentType', 'spec:', '  postRenderValidations:', '    - rule: ${resource.kind == "Deployment"}', '      message: x'))).toEqual([]);
    expect(messages(yaml('Workflow', 'spec:', '  runTemplate:', "    name: ${metadata.workflowRunName + workflowplane.secretStore + externalRefs['git'].spec.x}"))).toEqual([]);
    expect(messages(yaml('Workflow', 'spec:', '  runTemplate:', '    name: ${workload.container}'))).toEqual(["Unknown variable 'workload'."]);
  });

  it('YAML escapes in double-quoted scalars (as kubectl writes them) are not names', () => {
    expect(messages(componentType('"${has(parameters.tier)\\\n  \\ && parameters.replicas > 0\\n  ? 1 : 2}"'))).toEqual([]);
  });

  it('nothing to check: literals, comments, kinds that are not templates', () => {
    expect(messages(componentType('${{"a": 1, "b": true, "c": null}}'))).toEqual([]);
    expect(messages(componentType('x', '# ${unknownThing}'))).toEqual([]);
    expect(check(yaml('Component', 'spec:', '  parameters:', '    image: ${anything.here}'), 'Component')).toEqual([]);
  });

  it('reported with the other diagnostics of the document', () => {
    const text = componentType('${metdata.name}');
    const diagnostics = validateDocument(text, schemas.ComponentType!, TextDocument.create('file:///t.yaml', 'yaml', 1, text), {});
    expect(diagnostics.map((d) => d.message)).toContain("Unknown variable 'metdata'. Did you mean 'metadata'?");
  });

  it('suggest only close names', () => {
    expect(closest('metdata', ['metadata', 'parameters'])).toBe('metadata');
    expect(closest('xyz', ['metadata', 'parameters'])).toBeUndefined();
    expect(closest('Metadata', ['metadata'])).toBe('metadata');
  });
});
