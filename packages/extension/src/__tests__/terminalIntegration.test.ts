// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { findResourceLinks } from '../terminal/terminalLinks';
import { changedBindings, classify, words } from '../terminal/shellCommands';

describe('terminal links', () => {
  it('find kind/name references in occ and kubectl output', () => {
    const line = 'componentrelease.openchoreo.dev/api-20261201-1 created, releasebinding/api-dev configured, deployment/foo';
    expect(findResourceLinks(line).map((l) => [l.spec.kind, l.name, line.substr(l.startIndex, l.length)])).toEqual([
      ['ComponentRelease', 'api-20261201-1', 'componentrelease.openchoreo.dev/api-20261201-1'],
      ['ReleaseBinding', 'api-dev', 'releasebinding/api-dev'],
    ]);
    expect(findResourceLinks('workflowruns/api-build-x')[0].spec.kind).toBe('WorkflowRun');
  });
});

describe('terminal commands', () => {
  it('split words with quotes', () => {
    expect(words(`occ apply -f "my file.yaml" --x 'a b'`)).toEqual(['occ', 'apply', '-f', 'my file.yaml', '--x', 'a b']);
  });

  it('know what a command did', () => {
    expect(classify('occ apply -f a.yaml -f b.yaml')).toEqual({ type: 'apply', files: ['a.yaml', 'b.yaml'] });
    expect(classify('kubectl apply -f binding.yaml')).toEqual({ type: 'apply', files: ['binding.yaml'] });
    expect(classify('cd x && /usr/local/bin/occ component deploy api -n acme --to staging --release-line next')).toEqual({
      type: 'deploy', component: 'api', namespace: 'acme', project: undefined, to: 'staging', releaseLine: 'next',
    });
    expect(classify('occ component workflow run api --project shop')).toEqual({ type: 'build', component: 'api', namespace: undefined, project: 'shop' });
    expect(classify('occ component delete api')).toEqual({ type: 'refresh' });
    expect(classify('occ component list')).toEqual({ type: 'none' });
    expect(classify('kubectl get pods')).toEqual({ type: 'none' });
    expect(classify('npm run build')).toEqual({ type: 'none' });
  });

  it('find the bindings a deploy changed', () => {
    const b = (env: string, generation: number, observed: number, line?: string) => ({
      metadata: { name: `api-${env}`, generation, creationTimestamp: '2026-01-01T00:00:00Z' },
      spec: { environment: env, owner: { componentName: 'api', ...(line ? { releaseLine: line } : {}) } },
      status: { conditions: [{ type: 'Ready', observedGeneration: observed }] },
    });
    const items = [b('development', 3, 2), b('staging', 2, 2), b('staging', 5, 5, 'next')];
    expect(changedBindings(items, { type: 'deploy', component: 'api' }, Date.now()).map((x) => x.metadata!.name)).toEqual(['api-development']);
    expect(changedBindings(items, { type: 'deploy', component: 'api', to: 'staging' }, Date.now()).map((x) => x.spec!.owner!.releaseLine ?? 'main')).toEqual(['main']);
    expect(changedBindings(items, { type: 'deploy', component: 'api', to: 'staging', releaseLine: 'next' }, Date.now())).toHaveLength(1);
  });
});
