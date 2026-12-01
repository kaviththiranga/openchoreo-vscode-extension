// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { describeScope, formatGenerate, registerLanguageModelTools, TOOL_NAMES, type ToolDeps } from '../ai/tools';
import { generateInRepository, pickOne, scopeArgs } from '../gitops/generate';
import type { GitOpsRepoIndex, RepoEntry } from '../gitops/repoIndex';

const tools = new Map<string, { invoke: (o: { input: unknown }) => Promise<{ parts: Array<{ value: string }> }>; prepareInvocation: (o: { input: unknown }) => { invocationMessage: string; confirmationMessages?: { title: string } } }>();
vi.mock('vscode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vscode')>();
  return {
    ...actual,
    workspace: { asRelativePath: (u: { fsPath?: string } | string) => (typeof u === 'string' ? u : u.fsPath!).replace(/^.*\/repo\//, '') },
    lm: { registerTool: (name: string, tool: never) => { tools.set(name, tool); return { dispose() {} }; } },
    LanguageModelToolResult: class { constructor(readonly parts: unknown[]) {} },
    LanguageModelTextPart: class { constructor(readonly value: string) {} },
    MarkdownString: class { constructor(readonly value: string) {} },
  };
});

const FAKE_OCC = path.resolve(__dirname, '../../test-fixtures/fake-occ/occ-generate.mjs');
const ROOT = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gitops-tools-')), 'repo');
fs.mkdirSync(ROOT);
const root = { fsPath: ROOT, path: ROOT, toString: () => `file://${ROOT}` } as unknown as vscode.Uri;
const entry = (kind: string, name: string, namespace = 'shop-ns') =>
  ({ kind, name, namespace, uri: { fsPath: `${ROOT}/namespaces/${namespace}/${name}.yaml` }, docIndex: 0, line: 0 }) as unknown as RepoEntry;
const repoIndex = (entries: RepoEntry[], roots = [root]) =>
  ({ whenReady: async () => {}, repositoryFolders: () => roots, entries: () => entries, hasRepository: roots.length > 0 }) as unknown as GitOpsRepoIndex;
const deps = (entries: RepoEntry[], roots?: vscode.Uri[]) => ({ repoIndex: repoIndex(entries, roots), resolveBinary: () => FAKE_OCC });

describe('generate requests', () => {
  it('turn a scope into occ flags', () => {
    expect(scopeArgs({})).toEqual(['--all']);
    expect(scopeArgs({ project: 'shop' })).toEqual(['--project', 'shop']);
    expect(scopeArgs({ project: 'shop', component: 'api' })).toEqual(['--project', 'shop', '--component', 'api']);
    expect(() => scopeArgs({ component: 'api' })).toThrow(/project/);
  });

  it('take the only choice the repository has, or list the choices', () => {
    expect(pickOne(undefined, ['a', 'a'], 'namespace')).toBe('a');
    expect(pickOne('b', ['a'], 'namespace')).toBe('b');
    expect(() => pickOne(undefined, ['b', 'a'], 'deployment pipeline')).toThrow('Which deployment pipeline? The repository has: a, b.');
    expect(() => pickOne(undefined, [], 'namespace')).toThrow(/No namespace found/);
  });
});

describe('generateInRepository', () => {
  afterEach(() => delete process.env.FAKE_OCC_NOTHING);
  const entries = [entry('Project', 'shop'), entry('Component', 'api'), entry('DeploymentPipeline', 'standard'), entry('Environment', 'staging')];

  it('generates releases in the repository for the namespace it declares', async () => {
    const out = await generateInRepository(deps(entries), { project: 'shop', component: 'api' });
    expect(out.command).toBe('occ componentrelease generate --project shop --component api');
    expect(out.result.generated).toEqual(['namespaces/shop-ns/projects/shop/components/api/releases/api-1.yaml']);
  });

  it('promotes with the only pipeline, passing the root directory and file-system mode', async () => {
    const chunks: string[] = [];
    const out = await generateInRepository(deps(entries), { environment: 'staging' }, (c) => chunks.push(c));
    expect(out.command).toBe('occ releasebinding generate --target-env staging --use-pipeline standard --all');
    const printed = chunks.join('');
    expect(printed).toContain(`--mode file-system --root-dir ${ROOT}`);
    expect(printed).toContain('NAMESPACE shop-ns');
    expect(out.result.generated[0]).toContain('release-bindings/api-1.yaml');
  });

  it('needs to know which repository, namespace or pipeline when there are several', async () => {
    const two = [root, { ...root, fsPath: '/tmp/other' } as vscode.Uri];
    await expect(generateInRepository(deps(entries, two), {})).rejects.toThrow(/Which repository/);
    expect((await generateInRepository(deps(entries, two), { repository: ROOT })).result.generated).toHaveLength(1);
    await expect(generateInRepository(deps([...entries, entry('Component', 'web', 'other-ns')]), {})).rejects.toThrow('Which namespace? The repository has: other-ns, shop-ns.');
    await expect(generateInRepository(deps([...entries, entry('DeploymentPipeline', 'fast')]), { environment: 'prod' })).rejects.toThrow(/Which deployment pipeline/);
    await expect(generateInRepository(deps(entries, []), {})).rejects.toThrow(/No GitOps repository/);
  });

  it('runs the real occ against a copy of the sample GitOps repository', async () => {
    const fork = `${process.env.HOME}/git/openchoreo-sample-gitops`;
    if (!fs.existsSync(`${fork}/namespaces/gitops-demo`) || !fs.existsSync(`${process.env.HOME}/.local/bin/occ`)) return;
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'gitops-copy-'));
    try {
      fs.cpSync(fork, copy, { recursive: true, filter: (src) => !src.includes('/.git') });
      const copyRoot = { fsPath: copy, path: copy } as vscode.Uri;
      const real = { repoIndex: repoIndex([{ ...entry('Component', 'greeter', 'gitops-demo'), uri: { fsPath: `${copy}/namespaces/gitops-demo/greeter.yaml` } } as unknown as RepoEntry], [copyRoot]), resolveBinary: () => `${process.env.HOME}/.local/bin/occ` };
      const out = await generateInRepository(real, { project: 'shop' });
      expect(out.result.errors).toEqual([]);
      // A release that matches the repository is left alone, so a run writes one or finds one.
      expect(out.result.generated.length + (out.result.unchanged?.length ?? 0)).toBeGreaterThan(0);
      expect(formatGenerate(out, 'ComponentReleases')).toMatch(/Wrote 1 ComponentReleases file|Nothing changed since the last release/);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('chat tools', () => {
  const register = (gitops?: ToolDeps['gitops']) => {
    tools.clear();
    registerLanguageModelTools({ subscriptions: [] } as unknown as vscode.ExtensionContext, { gitops } as ToolDeps);
  };
  const entries = [entry('Project', 'shop'), entry('Component', 'api'), entry('DeploymentPipeline', 'standard')];

  it('ask before writing, and say what they will do', () => {
    register(deps(entries));
    const generate = tools.get(TOOL_NAMES.generateReleases)!.prepareInvocation({ input: { project: 'shop' } });
    expect(generate.invocationMessage).toBe('Generating ComponentReleases for project shop');
    expect(generate.confirmationMessages?.title).toBe('Generate ComponentReleases in the GitOps repository');
    const promote = tools.get(TOOL_NAMES.promoteInRepository)!.prepareInvocation({ input: { environment: 'prod', project: 'shop', component: 'api' } });
    expect(promote.confirmationMessages?.title).toBe('Promote to prod in the GitOps repository');
    expect(describeScope({})).toBe('all components');
  });

  it('return the files written and the next step', async () => {
    register(deps(entries));
    const result = await tools.get(TOOL_NAMES.promoteInRepository)!.invoke({ input: { environment: 'staging' } });
    const text = result.parts[0].value;
    expect(text).toContain(`Ran \`occ releasebinding generate --target-env staging --use-pipeline standard --all\` in ${ROOT}.`);
    expect(text).toContain('Wrote 1 ReleaseBindings for staging file:');
    expect(text).toContain('Nothing is committed yet.');
    await expect(tools.get(TOOL_NAMES.promoteInRepository)!.invoke({ input: {} })).rejects.toThrow(/environment/);
  });

  it('explain an empty run', async () => {
    process.env.FAKE_OCC_NOTHING = '1';
    register(deps(entries));
    const text = (await tools.get(TOOL_NAMES.generateReleases)!.invoke({ input: {} })).parts[0].value;
    expect(text).toContain('Nothing was generated (0 generated, 1 failed).');
    expect(text).toContain('must be declared there too');
    expect(text).toContain('- Error: component type "deployment/service" not found');
    delete process.env.FAKE_OCC_NOTHING;
  });

  it('say when no GitOps repository is available', async () => {
    register(undefined);
    await expect(tools.get(TOOL_NAMES.generateReleases)!.invoke({ input: {} })).rejects.toThrow(/No GitOps repository/);
    expect(formatGenerate({ root, command: 'occ x', result: { generated: [], errors: [] } }, 'X')).toBe(`Ran \`occ x\` in ${ROOT}.\nNothing was generated.`);
  });
});
