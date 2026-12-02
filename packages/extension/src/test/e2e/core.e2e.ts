// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * End-to-end checks in a real VS Code instance. They need no OpenChoreo
 * cluster: activation, command registration, and the language server
 * (validation, completion, hover) over the fixture workspace.
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const EXTENSION_ID = 'KavithLokuhewage.openchoreo-unofficial';
const workspace = () => vscode.workspace.workspaceFolders![0].uri;
const fixture = (name: string) => vscode.Uri.joinPath(workspace(), name);

async function open(name: string): Promise<vscode.TextDocument> {
  const doc = await vscode.workspace.openTextDocument(fixture(name));
  await vscode.window.showTextDocument(doc);
  return doc;
}

/** Wait until the language server publishes diagnostics matching `done`. */
async function diagnosticsFor(
  uri: vscode.Uri,
  done: (d: vscode.Diagnostic[]) => boolean,
  timeoutMs = 30_000,
): Promise<vscode.Diagnostic[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const diags = vscode.languages.getDiagnostics(uri).filter((d) => d.source === 'openchoreo');
    if (done(diags) || Date.now() > deadline) return diags;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Completions can be empty until the server finishes initializing — retry briefly. */
async function completionLabels(uri: vscode.Uri, position: vscode.Position): Promise<string[]> {
  for (let i = 0; i < 40; i++) {
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider', uri, position,
    );
    const labels = list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
    if (labels.includes('type')) return labels;
    await new Promise((r) => setTimeout(r, 500));
  }
  return [];
}

describe('OpenChoreo extension (e2e)', () => {
  before(async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext, `${EXTENSION_ID} is not installed in the test instance`);
    await ext.activate();
  });

  it('activates', () => {
    assert.strictEqual(vscode.extensions.getExtension(EXTENSION_ID)?.isActive, true);
  });

  it('registers every contributed command', async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)!;
    const contributed = (ext.packageJSON.contributes.commands as Array<{ command: string }>).map((c) => c.command);
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = contributed.filter((c) => !registered.has(c));
    assert.deepStrictEqual(missing, []);
  });

  it('flags a misspelled field the API server would drop', async () => {
    const doc = await open('workload-typo.yaml');
    const diags = await diagnosticsFor(doc.uri, (d) => d.some((x) => x.message.includes('enviroment')));
    assert.ok(
      diags.some((d) => d.message === 'Unknown property "enviroment" in spec.container'),
      `got: ${JSON.stringify(diags.map((d) => d.message))}`,
    );
  });

  it('accepts an OpenChoreo 1.3 Project with a project type', async () => {
    const doc = await open('project.yaml');
    // Give the server time to validate, then expect nothing from it.
    await new Promise((r) => setTimeout(r, 3_000));
    const diags = vscode.languages.getDiagnostics(doc.uri).filter((d) => d.source === 'openchoreo');
    assert.deepStrictEqual(diags.map((d) => d.message), []);
  });

  it('validates 1.3 kinds such as ProjectType', async () => {
    const doc = await open('project-type.yaml');
    const diags = await diagnosticsFor(doc.uri, (d) => d.length > 0);
    assert.ok(
      diags.some((d) => d.message === 'Unknown property "bogus" in spec'),
      `got: ${JSON.stringify(diags.map((d) => d.message))}`,
    );
    assert.ok(!diags.some((d) => d.code === 'cel-unknown'), `got: ${JSON.stringify(diags.map((d) => d.message))}`);
  });

  it('completes Project spec fields from the generated schema', async () => {
    const doc = await open('project.yaml');
    const labels = await completionLabels(doc.uri, new vscode.Position(6, 2));
    assert.ok(labels.includes('type') && labels.includes('parameters'), `got: ${labels.join(',')}`);
  });

  describe('completions in an untitled document', () => {
    /** Completion items at the `|` in new YAML text, once the server answers. */
    async function completionsIn(text: string): Promise<vscode.CompletionItem[]> {
      const offset = text.indexOf('|');
      const doc = await vscode.workspace.openTextDocument({ language: 'yaml', content: text.replace('|', '') });
      await vscode.window.showTextDocument(doc);
      for (let i = 0; i < 40; i++) {
        const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, doc.positionAt(offset));
        if (list.items.length) return list.items;
        await new Promise((r) => setTimeout(r, 500));
      }
      return [];
    }
    const name = (i: vscode.CompletionItem) => (typeof i.label === 'string' ? i.label : i.label.label);
    const componentType = [
      'apiVersion: openchoreo.dev/v1alpha1',
      'kind: ComponentType',
      'metadata:',
      '  name: local',
      'spec:',
      '  workloadType: deployment',
      '  parameters:',
      '    openAPIV3Schema:',
      '      type: object',
      '      properties:',
      '        port: {type: integer, default: 8080}',
      '  resources:',
      '    - id: deployment',
      '      template:',
      '        metadata:',
    ];

    it('completes CEL variables, their fields and helper macros', async () => {
      const fields = (await completionsIn([...componentType, '          name: ${metadata.|}'].join('\n'))).map(name);
      assert.ok(fields.includes('componentName') && fields.includes('podSelectors'), `got: ${fields.join(',')}`);
      const macros = (await completionsIn([...componentType, '          name: ${configurations.|}'].join('\n'))).map(name);
      assert.ok(macros.includes('toVolumes') && macros.includes('configs'), `got: ${macros.join(',')}`);
      const params = (await completionsIn([...componentType, '          name: ${parameters.|}'].join('\n'))).map(name);
      assert.ok(params.includes('port'), `got: ${params.join(',')}`);
    });

    it('offers Quick Fixes for a misspelled property and a CEL name', async () => {
      const doc = await vscode.workspace.openTextDocument({ language: 'yaml', content: [
        ...componentType, '          name: ${metdata.name}', '  bogs: 1',
      ].join('\n').replace('  workloadType: deployment', '  workloadTyp: deployment') });
      await vscode.window.showTextDocument(doc);
      const titles = async (line: number) => {
        for (let i = 0; i < 40; i++) {
          const diags = vscode.languages.getDiagnostics(doc.uri).filter((d) => d.range.start.line === line);
          if (diags.length) {
            const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', doc.uri, diags[0].range);
            const t = actions.map((a) => a.title);
            if (t.some((x) => x.startsWith('Change to'))) return t;
          }
          await new Promise((r) => setTimeout(r, 500));
        }
        return [];
      };
      const typo = doc.getText().split('\n').findIndex((l) => l.includes('workloadTyp:'));
      assert.ok((await titles(typo)).includes("Change to 'workloadType'"));
      const cel = doc.getText().split('\n').findIndex((l) => l.includes('metdata'));
      assert.ok((await titles(cel)).includes("Change to 'metadata'"));
    });

    it('renames a parameter, shows CEL signatures and inlay hints with defaults', async () => {
      const text = [
        ...componentType, '          name: ${parameters.port}', '          other: ${oc_merge(parameters, |)}',
        '---', 'apiVersion: openchoreo.dev/v1alpha1', 'kind: Component', 'metadata:', '  name: api', 'spec:',
        '  componentType:', '    kind: ComponentType', '    name: deployment/local', '  parameters: {}',
      ].join('\n');
      const offset = text.indexOf('|');
      const doc = await vscode.workspace.openTextDocument({ language: 'yaml', content: text.replace('|', '') });
      await vscode.window.showTextDocument(doc);
      const portLine = doc.getText().split('\n').findIndex((l) => l.includes('port: {type'));
      let edit: vscode.WorkspaceEdit | undefined;
      for (let i = 0; i < 40 && !edit?.size; i++) {
        edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>('vscode.executeDocumentRenameProvider', doc.uri, new vscode.Position(portLine, 10), 'httpPort')
          .then((e) => e, () => undefined);
        if (!edit?.size) await new Promise((r) => setTimeout(r, 500));
      }
      assert.strictEqual(edit?.get(doc.uri).length, 2, 'the declaration and its CEL use');

      const help = await vscode.commands.executeCommand<vscode.SignatureHelp>('vscode.executeSignatureHelpProvider', doc.uri, doc.positionAt(offset));
      assert.match(help?.signatures[0]?.label ?? '', /^oc_merge\(/);
      assert.strictEqual(help.activeParameter, 1);

      const hints = await vscode.commands.executeCommand<vscode.InlayHint[]>('vscode.executeInlayHintProvider', doc.uri, new vscode.Range(0, 0, doc.lineCount, 0));
      const labels = hints.map((h) => (typeof h.label === 'string' ? h.label : h.label.map((p) => p.value).join('')));
      assert.ok(labels.includes('port: 8080'), `got: ${labels.join(' | ')}`);
    });

    it('checks OpenChoreo 1.4 fields once openchoreo.schemaVersion is 1.4', async () => {
      const doc = await vscode.workspace.openTextDocument({ language: 'yaml', content: [
        'apiVersion: openchoreo.dev/v1alpha1', 'kind: ReleaseBinding', 'metadata:', '  name: api-next-dev', 'spec:',
        '  owner:', '    projectName: shop', '    componentName: api', '    releaseLine: next', '  environment: development',
      ].join('\n') });
      await vscode.window.showTextDocument(doc);
      const releaseLine = (d: vscode.Diagnostic[]) => d.some((x) => x.message.includes('releaseLine'));
      assert.ok(releaseLine(await diagnosticsFor(doc.uri, releaseLine)), 'flagged by the 1.3 schemas');
      const config = vscode.workspace.getConfiguration('openchoreo');
      await config.update('schemaVersion', '1.4', vscode.ConfigurationTarget.Global);
      try {
        assert.ok(!releaseLine(await diagnosticsFor(doc.uri, (d) => !releaseLine(d))), 'accepted by the 1.4 schemas');
      } finally {
        await config.update('schemaVersion', undefined, vscode.ConfigurationTarget.Global);
      }
    });

    it('completes parameters and type names from another document of the file', async () => {
      const component = (...lines: string[]) => [...componentType, '          name: x', '---', 'apiVersion: openchoreo.dev/v1alpha1', 'kind: Component', 'metadata:', '  name: api', 'spec:', ...lines].join('\n');
      const params = (await completionsIn(component('  componentType:', '    kind: ComponentType', '    name: deployment/local', '  parameters:', '    |'))).map(name);
      assert.deepStrictEqual(params, ['port']);
      const items = await completionsIn(component('  componentType:', '    kind: ComponentType', '    name: deployment/lo|'));
      const local = items.find((i) => name(i) === 'deployment/local');
      assert.ok(local, `got: ${items.map(name).join(',')}`);
      const range = local.range as vscode.Range;
      assert.strictEqual(range.start.character, '    name: '.length, 'the whole typed name is replaced, slash included');
    });
  });

  it('shows hover documentation from the CRD', async () => {
    const doc = await open('project.yaml');
    const line = doc.getText().split('\n').findIndex((l) => l.includes('deploymentPipelineRef'));
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      'vscode.executeHoverProvider', doc.uri, new vscode.Position(line, 4),
    );
    const text = hovers
      .flatMap((h) => h.contents)
      .map((c) => (typeof c === 'string' ? c : 'value' in c ? c.value : ''))
      .join('\n');
    assert.match(text, /deploymentPipelineRef|pipeline/i);
  });

  it('opens its fixtures from the workspace', () => {
    assert.strictEqual(path.basename(workspace().fsPath), 'e2e-workspace');
  });

  it('ships the chat skills, agents and instructions it contributes', () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID)!;
    const { chatSkills, chatAgents, chatInstructions } = extension.packageJSON.contributes;
    assert.ok(chatSkills.length > 0, 'no skills contributed');
    for (const entry of [...chatSkills, ...chatAgents, ...chatInstructions]) {
      const file = path.join(extension.extensionPath, entry.path);
      assert.ok(fs.existsSync(file), `${entry.path} is missing`);
    }
    for (const entry of chatSkills) {
      const name = /^name:\s*(\S+)/m.exec(fs.readFileSync(path.join(extension.extensionPath, entry.path), 'utf8'))?.[1];
      assert.strictEqual(name, path.basename(path.dirname(entry.path)), `${entry.path} name must match its folder`);
    }
  });

  describe('chat tools', () => {
    async function invoke(name: string, input: object): Promise<string> {
      const result = await vscode.lm.invokeTool(name, { input, toolInvocationToken: undefined });
      return result.content
        .map((part) => (part instanceof vscode.LanguageModelTextPart ? part.value : ''))
        .join('');
    }

    it('validates a file, including unsaved buffers, through the language server', async () => {
      const report = await invoke('openchoreo_validate_yaml', { filePath: fixture('workload-typo.yaml').fsPath });
      assert.match(report, /Workload line 12, column 5 \[\w+\]: .*enviroment/);
    });

    it('validates YAML text and multi-document streams', async () => {
      const project = fs.readFileSync(fixture('project.yaml').fsPath, 'utf8');
      const report = await invoke('openchoreo_validate_yaml', { content: `${project}\n---\n${project}` });
      assert.match(report, /\(Project, Project\): no problems found/);
    });

    it('describes the session and the active OpenChoreo resource', async () => {
      await open('project.yaml');
      const context = JSON.parse(await invoke('openchoreo_get_context', {}));
      assert.strictEqual(typeof context.connected, 'boolean');
      assert.deepStrictEqual(context.activeEditor.kind, 'Project');
      assert.deepStrictEqual(context.activeEditor.name, 'shop');
    });

    it('offers GitOps release and promotion tools, which need an environment to promote to', async () => {
      const names = vscode.lm.tools.map((t) => t.name);
      for (const tool of ['openchoreo_generate_releases', 'openchoreo_promote_in_repository']) assert.ok(names.includes(tool), `${tool} missing: ${names.join(', ')}`);
      await assert.rejects(invoke('openchoreo_promote_in_repository', {}), /environment/);
    });

    it('scaffolds a resource for the requested kind', async () => {
      const yaml = await invoke('openchoreo_scaffold_resource', { kind: 'Component', namespace: 'acme' });
      assert.match(yaml, /kind: Component/);
      assert.match(yaml, /namespace: "?acme"?/);
    });
  });

  it('previews the portal form for a type beside its YAML', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: [
        'apiVersion: openchoreo.dev/v1alpha1',
        'kind: ComponentType',
        'metadata:',
        '  name: service',
        'spec:',
        '  workloadType: deployment',
        '  parameters:',
        '    openAPIV3Schema:',
        '      type: object',
        '      properties:',
        '        port: { type: integer, default: 8080 }',
        '',
      ].join('\n'),
    });
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand('openchoreo.previewPortalForm');
    let tab: vscode.Tab | undefined;
    for (let i = 0; i < 40 && !tab; i++) {
      tab = vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputWebview && t.label.startsWith('Portal Form'));
      if (!tab) await new Promise((r) => setTimeout(r, 250));
    }
    assert.ok(tab, 'no Portal Form tab opened');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('notifies about followed builds and deployments by default', () => {
    const config = vscode.workspace.getConfiguration('openchoreo.notifications');
    assert.strictEqual(config.get('builds'), true);
    assert.strictEqual(config.get('deployments'), true);
    assert.strictEqual(vscode.workspace.getConfiguration('openchoreo.gitops.argocd').get('enabled'), true);
  });

  it('offers a Copilot quick fix for OpenChoreo problems', async () => {
    const doc = await open('workload-typo.yaml');
    const diags = await diagnosticsFor(doc.uri, (d) => d.length > 0);
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      'vscode.executeCodeActionProvider', doc.uri, diags[0].range, vscode.CodeActionKind.QuickFix.value,
    );
    const fix = actions.find((a) => a.title === 'Fix with Copilot');
    assert.ok(fix, `got: ${actions.map((a) => a.title).join(', ')}`);
    assert.strictEqual(fix.command?.command, 'openchoreo.fixWithCopilot');
  });

  describe('GitOps repository', () => {
    /** The diff editor tab once it opens. */
    async function diffTab(): Promise<vscode.TabInputTextDiff> {
      for (let i = 0; i < 40; i++) {
        const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        if (input instanceof vscode.TabInputTextDiff) return input;
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error('no diff editor opened');
    }

    afterEach(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

    it('compares a file with the cluster in a diff editor', async () => {
      const doc = await open('project.yaml');
      await vscode.commands.executeCommand('openchoreo.compareWithCluster', doc.uri);
      const tab = await diffTab();
      assert.strictEqual(tab.original.scheme, 'openchoreo-live');
      assert.strictEqual(tab.original.path, '/Project/default/shop.yaml');
      assert.strictEqual(tab.modified.toString(), doc.uri.toString());
      // No cluster in this suite: the cluster side explains why it is empty.
      const live = await vscode.workspace.openTextDocument(tab.original);
      assert.match(live.getText(), /^# Could not read Project "shop" from the cluster/);
    });

    it('finds the repository file for a tree resource', async () => {
      const node = { label: 'shop', type: 'project', contextValue: 'project', namespace: 'default', resourceName: 'shop', childrenMode: 'none' };
      await vscode.commands.executeCommand('openchoreo.compareWithRepository', node);
      const tab = await diffTab();
      assert.strictEqual(tab.original.scheme, 'openchoreo-live');
      assert.strictEqual(tab.modified.toString(), fixture('project.yaml').toString());
    });

    it('goes to the definition of a referenced resource in the repository', async () => {
      const doc = await open('project.yaml');
      const line = doc.getText().split('\n').findIndex((l) => /^\s+name: standard/.test(l));
      const position = new vscode.Position(line, doc.lineAt(line).text.indexOf('standard') + 2);
      let targets: Array<vscode.Location | vscode.LocationLink> = [];
      for (let i = 0; i < 20 && targets.length === 0; i++) {
        targets = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', doc.uri, position);
        if (targets.length === 0) await new Promise((r) => setTimeout(r, 250));
      }
      const uris = targets.map((t) => ('targetUri' in t ? t.targetUri : t.uri).toString());
      assert.ok(uris.includes(fixture('gitops/pipelines/standard.yaml').toString()), `got: ${uris.join(', ')}`);
    });

    it('defaults to guarding resources that GitOps tools label', () => {
      const config = vscode.workspace.getConfiguration('openchoreo.gitops');
      assert.strictEqual(config.get('mode'), 'detect');
      assert.strictEqual(config.get('allowDirectChanges'), true);
    });
  });

  describe('editor integration (0.8)', () => {
    afterEach(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));
    const until = async <T>(get: () => Promise<T | undefined> | T | undefined, ms = 15_000): Promise<T | undefined> => {
      const deadline = Date.now() + ms;
      for (;;) {
        const v = await get();
        if (v || Date.now() > deadline) return v;
        await new Promise((r) => setTimeout(r, 250));
      }
    };

    it('finds repository resources with Go to Symbol in Workspace', async () => {
      const symbols = await until(async () => {
        const found = await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', 'standard');
        return found.some((s) => s.name === 'standard') ? found : undefined;
      });
      const pipeline = symbols?.find((s) => s.name === 'standard');
      assert.ok(pipeline, 'no symbol for the standard pipeline');
      assert.strictEqual(pipeline.location.uri.toString(), fixture('gitops/pipelines/standard.yaml').toString());
      assert.match(pipeline.containerName, /DeploymentPipeline/);
    });

    it('links a kind to its API reference', async () => {
      const doc = await open('project.yaml');
      const links = await vscode.commands.executeCommand<vscode.DocumentLink[]>('vscode.executeLinkProvider', doc.uri);
      assert.ok(links.some((l) => l.target?.toString() === 'https://openchoreo.dev/docs/reference/api/application/project'), `got: ${links.map((l) => l.target?.toString()).join(', ')}`);
    });

    it('prepares the ownership hierarchy on a reference', async () => {
      const doc = await open('project.yaml');
      const line = doc.getText().split('\n').findIndex((l) => /^\s+name: standard/.test(l));
      const items = await vscode.commands.executeCommand<vscode.CallHierarchyItem[]>('vscode.prepareCallHierarchy', doc.uri, new vscode.Position(line, doc.lineAt(line).text.indexOf('standard') + 2));
      assert.strictEqual(items[0]?.name, 'standard');
      assert.match(items[0].detail ?? '', /DeploymentPipeline/);
      assert.strictEqual(items[0].uri.toString(), fixture('gitops/pipelines/standard.yaml').toString());
    });

    it('offers occ tasks for the GitOps repository and the current file', async () => {
      const tasks = await vscode.tasks.fetchTasks({ type: 'openchoreo' });
      const names = tasks.map((t) => t.name);
      assert.ok(names.includes('generate releases (all components)'), `got: ${names.join(', ')}`);
      assert.ok(names.includes('promote to development'), `got: ${names.join(', ')}`);
      assert.ok(names.includes('apply current file'), `got: ${names.join(', ')}`);
    });

    it('opens a DeploymentPipeline in the visual editor', async () => {
      await vscode.commands.executeCommand('vscode.openWith', fixture('gitops/pipelines/standard.yaml'), 'openchoreo.pipelineEditor');
      const tab = await until(() => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputCustom && t.input.viewType === 'openchoreo.pipelineEditor'));
      assert.ok(tab, 'no pipeline editor tab');
    });

    it('creates a runbook notebook', async () => {
      await vscode.commands.executeCommand('openchoreo.newRunbook');
      const editor = await until(() => vscode.window.activeNotebookEditor);
      assert.strictEqual(editor?.notebook.notebookType, 'openchoreo-runbook');
      assert.ok(editor.notebook.cellCount >= 3);
    });

    it('registers the OpenChoreo account without forcing a login', async () => {
      const session = await vscode.authentication.getSession('openchoreo', [], { silent: true });
      assert.strictEqual(session, undefined);
    });

    it('offers the follow, logs and form chat tools', async () => {
      const names = vscode.lm.tools.map((t) => t.name);
      for (const tool of ['openchoreo_follow_deployment', 'openchoreo_query_logs', 'openchoreo_preview_form']) assert.ok(names.includes(tool), `${tool} missing`);
      const result = await vscode.lm.invokeTool('openchoreo_preview_form', {
        input: { content: 'apiVersion: openchoreo.dev/v1alpha1\nkind: Trait\nmetadata:\n  name: t\nspec:\n  parameters:\n    openAPIV3Schema:\n      type: object\n      properties:\n        maxReplicas: {type: integer, default: 3}\n' },
        toolInvocationToken: undefined,
      });
      const text = result.content.map((p) => (p instanceof vscode.LanguageModelTextPart ? p.value : '')).join('');
      assert.match(text, /\*\*Max Replicas\*\* \(`maxReplicas`\): integer, default 3/);
    });
  });
});
