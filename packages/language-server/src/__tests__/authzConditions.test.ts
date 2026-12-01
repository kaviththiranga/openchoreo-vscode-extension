// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from 'vitest';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { checkConditions, conditionAttributes } from '../completion/authzConditions';
import { validateDocument } from '../validation/validator';
import { labels, schemas, yaml } from './complete';

const binding = (actions: string, expression: string) => yaml('AuthzRoleBinding', 'spec:', '  entitlement: {claim: groups, value: devs}', '  roleMappings:',
  '    - roleRef: {kind: AuthzRole, name: deployer}', '      conditions:', `        - actions: ${actions}`, `          expression: ${expression}`);
const names = { resourceNames: { Environment: ['development', 'production'], ClusterComponentType: ['deployment/service'] } };

describe('role binding conditions', () => {
  it('the attributes every action supports, with wildcards', () => {
    expect(conditionAttributes(['releasebinding:create'])).toEqual(['environment']);
    expect(conditionAttributes(['releasebinding:*'])).toEqual(['environment']);
    expect(conditionAttributes(['component:create', 'component:exec'])).toEqual([]);
    expect(conditionAttributes(['component:create', 'component:update'])).toEqual(['componentType']);
    // With the cluster's actions, * also covers actions that support nothing.
    expect(conditionAttributes(['*'], ['component:view', 'releasebinding:create'])).toEqual([]);
  });

  it('resource, then its attributes for the actions', () => {
    expect(labels(binding('[releasebinding:create]', '"|"'), names)).toEqual(expect.arrayContaining(['resource', 'has', 'in']));
    expect(labels(binding('[releasebinding:create, releasebinding:update]', '"resource.|"'), names)).toEqual(['environment']);
    expect(labels(binding('[component:create]', '"resource.|"'), names)).toEqual(['componentType']);
  });

  it('the names an attribute compares against', () => {
    expect(labels(binding('[releasebinding:create]', `"resource.environment == '|'"`), names)).toEqual(['development', 'production']);
    expect(labels(binding('[releasebinding:create]', `"resource.environment in ['development', '|']"`), names)).toEqual(['development', 'production']);
    expect(labels(binding('[component:create]', `"resource.componentType == 'se|'"`), names)).toEqual(['service']);
  });

  it('warn on attributes the actions do not support', () => {
    const check = (actions: string, expression: string) => {
      const text = binding(actions, expression);
      const doc = TextDocument.create('file:///b.yaml', 'yaml', 1, text);
      return checkConditions(doc, 'AuthzRoleBinding').map((d) => `${doc.getText(d.range)}: ${d.message}`);
    };
    expect(check('[releasebinding:create]', '"resource.environment == \'production\'"')).toEqual([]);
    expect(check('[releasebinding:create]', '"resource.componentType == \'x\'"')).toEqual(["componentType: 'componentType' is not an attribute these actions support. Available: environment."]);
    expect(check('[component:view]', 'resource.environment == "dev"')).toEqual(["environment: These actions support no condition attributes, so 'resource.environment' is not available."]);
  });

  it('reported with the document diagnostics', () => {
    const text = binding('[releasebinding:create]', '"resource.workflow == \'x\'"');
    expect(validateDocument(text, schemas.AuthzRoleBinding!, TextDocument.create('file:///b.yaml', 'yaml', 1, text), {}).map((d) => d.message))
      .toContain("'workflow' is not an attribute these actions support. Available: environment.");
  });
});
