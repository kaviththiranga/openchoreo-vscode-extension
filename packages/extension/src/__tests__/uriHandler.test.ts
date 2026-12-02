// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { linkFor, linkNode, parseLink } from '../integrations/uriHandler';

const at = (path: string, query: string) => ({ path, query });

describe('OpenChoreo links', () => {
  it('open a resource, a run, runtime logs or the source', () => {
    expect(parseLink(at('/open', 'kind=Component&name=api&namespace=default&project=shop'))).toEqual({ action: 'open', kind: 'Component', name: 'api', namespace: 'default', project: 'shop' });
    expect(linkNode(parseLink(at('/open', 'kind=ClusterComponentType&name=service')))).toMatchObject({ type: 'cluster-component-type', resourceName: 'service' });
    expect(linkNode(parseLink(at('/logs', 'namespace=default&name=api-build-1')))).toMatchObject({ type: 'workflow-run', resourceName: 'api-build-1', namespace: 'default' });
    expect(linkNode(parseLink(at('/runtime-logs/', 'namespace=default&project=shop&component=api')))).toMatchObject({ type: 'component', component: 'api', project: 'shop' });
  });

  it('say what is wrong with a link', () => {
    expect(() => parseLink(at('/delete', ''))).toThrow(/Unknown OpenChoreo link/);
    expect(() => parseLink(at('/open', 'kind=Component&name=api'))).toThrow('The open link needs namespace.');
    expect(() => parseLink(at('/clone', 'namespace=default'))).toThrow('The clone link needs project, component.');
    expect(() => parseLink(at('/open', 'kind=Bogus&name=x'))).toThrow(/can't open Bogus/);
  });

  it('refuse names that are not names', () => {
    expect(() => parseLink(at('/open', 'kind=Component&namespace=default&name=../../secrets'))).toThrow(/Invalid name/);
    expect(() => parseLink(at('/logs', 'namespace=a%2Fb&name=x'))).toThrow(/Invalid namespace/);
  });

  it('are made for tree nodes, round-tripping', () => {
    const link = linkFor({ label: 'api', type: 'component', contextValue: 'component', namespace: 'default', project: 'shop', resourceName: 'api', childrenMode: 'none' }, 'cursor')!;
    expect(link).toBe('cursor://KavithLokuhewage.openchoreo-unofficial/open?kind=Component&name=api&namespace=default&project=shop');
    const url = new URL(link);
    expect(parseLink({ path: url.pathname, query: url.search.slice(1) })).toMatchObject({ kind: 'Component', name: 'api' });
    expect(linkFor({ label: 'r', type: 'workflow-run', contextValue: 'workflow-run', namespace: 'default', resourceName: 'r', childrenMode: 'none' }, 'vscode')).toBe('vscode://KavithLokuhewage.openchoreo-unofficial/logs?name=r&namespace=default');
    expect(linkFor({ label: 'x', type: 'empty', contextValue: 'empty', childrenMode: 'none' }, 'vscode')).toBeUndefined();
  });
});
