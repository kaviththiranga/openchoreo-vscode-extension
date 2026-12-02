// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { parse, parseAllDocuments } from 'yaml';
import { deserialize, occCommands, parseApiCell, serialize, substitute } from '../notebooks/runbook';
import { addPromotion, findChunk, pipelineGraph, promotionOrder, pruneDefaults, removePromotion, setComponentParameters } from '../editor/visualEdits';
import { componentPage, pipelinePage, pipelineSvg } from '../editor/visualEditors';

vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode')>();
  class NotebookCellData { outputs?: unknown[]; constructor(readonly kind: number, readonly value: string, readonly languageId: string) {} }
  class NotebookData { constructor(readonly cells: NotebookCellData[]) {} }
  class NotebookCellOutputItem { constructor(readonly data: Uint8Array, readonly mime: string) {} }
  class NotebookCellOutput { constructor(readonly items: NotebookCellOutputItem[]) {} }
  return { ...actual, NotebookCellKind: { Markup: 1, Code: 2 }, NotebookCellData, NotebookData, NotebookCellOutputItem, NotebookCellOutput };
});

describe('runbooks', () => {
  it('round-trip cells, keeping outputs only when asked', () => {
    const text = JSON.stringify({ version: 1, cells: [
      { kind: 'markdown', value: '# Hi' },
      { kind: 'code', language: 'shellscript', value: 'occ component list', outputs: [{ mime: 'text/plain', data: 'api' }] },
      { kind: 'code', language: 'openchoreo-api', value: 'GET /api/v1/namespaces' },
    ] });
    const data = deserialize(text);
    expect(data.cells.map((c) => [c.kind, c.languageId])).toEqual([[1, 'markdown'], [2, 'shellscript'], [2, 'openchoreo-api']]);
    expect(JSON.parse(serialize(data, false)).cells[1]).toEqual({ kind: 'code', language: 'shellscript', value: 'occ component list' });
    expect(JSON.parse(serialize(data, true)).cells[1].outputs).toEqual([{ mime: 'text/plain', data: 'api' }]);
    expect(deserialize('').cells).toEqual([]);
    expect(deserialize('not json').cells[0].value).toMatch(/could not be read/);
  });

  it('run occ commands only, one per line', () => {
    expect(occCommands('# list\nocc component list --namespace "my ns"\n\nocc project list')).toEqual([['component', 'list', '--namespace', 'my ns'], ['project', 'list']]);
    expect(occCommands('occ component logs api \\\n  --env dev')).toEqual([['component', 'logs', 'api', '--env', 'dev']]);
    expect(() => occCommands('rm -rf /')).toThrow(/only occ commands/);
    expect(() => occCommands('occ component list | grep api')).toThrow(/pipes, redirects/);
    expect(() => occCommands('occ apply -f $(curl evil)')).toThrow(/shell syntax/);
  });

  it('read API cells and substitute the session', () => {
    expect(parseApiCell('GET /api/v1/namespaces/default/components')).toEqual({ method: 'GET', path: '/api/v1/namespaces/default/components' });
    expect(parseApiCell('# create\nPOST /api/v1/namespaces/d/projects\nmetadata:\n  name: shop')).toEqual({ method: 'POST', path: '/api/v1/namespaces/d/projects', body: { metadata: { name: 'shop' } } });
    expect(() => parseApiCell('curl http://x')).toThrow(/Start an API cell/);
    expect(substitute('/namespaces/${namespace}/x/${project}/${other}', { namespace: 'acme', project: undefined })).toBe('/namespaces/acme/x/${project}/${other}');
  });
});

describe('pipeline editor', () => {
  const file = [
    '# promotion order for the shop',
    'apiVersion: openchoreo.dev/v1alpha1',
    'kind: DeploymentPipeline',
    'metadata:',
    '  name: standard # the default',
    'spec:',
    '  promotionPaths:',
    '    - sourceEnvironmentRef:',
    '        name: development',
    '      targetEnvironmentRefs:',
    '        - name: staging',
    '---',
    'apiVersion: openchoreo.dev/v1alpha1',
    'kind: Environment',
    'metadata:',
    '  name: qa',
  ].join('\n');

  it('reads the graph and orders environments by promotion', () => {
    const g = pipelineGraph({ promotionPaths: [{ sourceEnvironmentRef: { name: 'dev' }, targetEnvironmentRefs: [{ name: 'staging' }, { name: 'qa' }] }, { sourceEnvironmentRef: { name: 'staging' }, targetEnvironmentRefs: [{ name: 'prod' }] }] });
    expect(g.edges).toEqual([['dev', 'staging'], ['dev', 'qa'], ['staging', 'prod']]);
    expect(promotionOrder(g)).toEqual([['dev'], ['staging', 'qa'], ['prod']]);
    expect(pipelineSvg(g)).toContain('marker-end="url(#arrow)"');
  });

  it('adds and removes paths in the pipeline document only, keeping comments', () => {
    const added = addPromotion(file, 'staging', 'production');
    expect(added).toContain('# promotion order for the shop');
    expect(added).toContain('name: standard # the default');
    expect(added.endsWith('kind: Environment\nmetadata:\n  name: qa')).toBe(true);
    const graph = pipelineGraph(parseAllDocuments(added)[0].toJS().spec);
    expect(graph.edges).toEqual([['development', 'staging'], ['staging', 'production']]);
    const more = addPromotion(added, 'development', 'qa');
    expect(pipelineGraph(parseAllDocuments(more)[0].toJS().spec).edges).toContainEqual(['development', 'qa']);
    expect(addPromotion(more, 'development', 'qa')).toBe(more);
    const removed = removePromotion(removePromotion(more, 'staging', 'production'), 'development', 'qa');
    expect(pipelineGraph(parseAllDocuments(removed)[0].toJS().spec).edges).toEqual([['development', 'staging']]);
    expect(() => addPromotion(file, 'dev', 'Bad Name')).toThrow(/lowercase/);
    expect(() => addPromotion(file, 'dev', 'dev')).toThrow(/itself/);
    expect(findChunk(file, 'Environment')?.index).toBe(1);
  });

  it('renders the page with environments to pick', () => {
    const html = pipelinePage(file, ['production'], 'n', 'csp');
    expect(html).toContain('DeploymentPipeline standard');
    expect(html).toContain('development → staging');
    expect(html).toContain('<option value="production">production</option>');
    expect(html).toContain("script-src 'nonce-n'");
  });
});

describe('component editor', () => {
  const file = [
    'apiVersion: openchoreo.dev/v1alpha1',
    'kind: Component',
    'metadata:',
    '  name: api',
    'spec:',
    '  componentType: {kind: ClusterComponentType, name: deployment/service}',
    '  parameters:',
    '    replicas: 2 # keep two',
    '    port: 8080',
  ].join('\n');
  const schema = { type: 'object', properties: { replicas: { type: 'integer', default: 1 }, port: { type: 'integer' }, imagePullPolicy: { type: 'string', default: 'IfNotPresent' } } };

  it('writes only changed keys, and leaves defaults the file never set', () => {
    const values = { replicas: 2, port: 9090, imagePullPolicy: 'IfNotPresent' };
    const params = pruneDefaults(values, { replicas: 1, imagePullPolicy: 'IfNotPresent' }, { replicas: 2, port: 8080 }) as Record<string, unknown>;
    expect(params).toEqual({ replicas: 2, port: 9090 });
    const next = setComponentParameters(file, params);
    expect(next).toContain('replicas: 2 # keep two');
    expect(parse(next).spec.parameters).toEqual({ replicas: 2, port: 9090 });
    expect(parse(setComponentParameters(file, {})).spec.parameters).toBeUndefined();
    expect(pruneDefaults({ a: { b: 1 } }, { a: { b: 1 } }, undefined)).toEqual({});
  });

  it('renders the type form filled with the component values', () => {
    const html = componentPage(file, schema, 'ClusterComponentType deployment/service', 'n', 'csp');
    expect(html).toContain('Component api');
    expect(html).toMatch(/data-key="replicas"[\s\S]*value="2"/);
    expect(html).toMatch(/data-key="port"[\s\S]*value="8080"/);
    expect(html).toContain('<div class="section" data-name="parameters">');
    expect(componentPage(file, undefined, 'x', 'n', 'csp', 'not found')).toContain('not found');
  });
});
