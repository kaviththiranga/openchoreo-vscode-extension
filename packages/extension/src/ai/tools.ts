// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Language model tools for chat agents: what only the editor knows (the
 * language server's validation, the occ session, version-aware scaffolds).
 * Everything that reads or changes the platform stays with the MCP servers.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { TextValidation } from '../services/languageServerValidation';
import type { OccConfigAuthProvider } from '../auth/authProvider';
import type { ServerInfoService } from '../services/serverInfoService';
import { CRD_KIND_TO_SCAFFOLD, scaffoldTemplate } from '../services/yamlService';
import { registeredMcpServers } from '../mcp/mcpProvider';
import { formatValidation, type ValidationResult } from './format';
import { generateInRepository, type GenerateOutcome, type GenerateRequest, type PromoteRequest } from '../gitops/generate';
import type { GitOpsRepoIndex } from '../gitops/repoIndex';
import type { ApiClientManager } from '../api/apiClient';
import type { ObserverClient } from '../observability/observerClient';
import { describeForm, followDeployment, queryLogs, type FollowInput, type LogsInput } from './observeTools';
import { resourceAt } from '../editor/formPreviewPanel';

export const TOOL_NAMES = {
  validate: 'openchoreo_validate_yaml',
  context: 'openchoreo_get_context',
  scaffold: 'openchoreo_scaffold_resource',
  generateReleases: 'openchoreo_generate_releases',
  promoteInRepository: 'openchoreo_promote_in_repository',
  followDeployment: 'openchoreo_follow_deployment',
  queryLogs: 'openchoreo_query_logs',
  previewForm: 'openchoreo_preview_form',
} as const;

export interface ToolDeps {
  validate: (text: string) => Promise<TextValidation>;
  authProvider: OccConfigAuthProvider;
  serverInfo: ServerInfoService;
  /** The workspace's GitOps repository and occ, for the tools that write releases and bindings there. */
  gitops?: { repoIndex: GitOpsRepoIndex; resolveBinary: () => string };
  apiClientManager?: ApiClientManager;
  observer?: Pick<ObserverClient, 'logs'>;
}

const text = (value: string) => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(value)]);

export function registerLanguageModelTools(context: vscode.ExtensionContext, deps: ToolDeps): void {
  if (!vscode.lm?.registerTool) return;
  context.subscriptions.push(
    vscode.lm.registerTool<{ filePath?: string; content?: string }>(TOOL_NAMES.validate, {
      prepareInvocation: ({ input }) => ({
        invocationMessage: input.filePath
          ? `Validating ${path.basename(input.filePath)}`
          : 'Validating OpenChoreo YAML',
      }),
      async invoke({ input }) {
        const source = await readSource(input);
        const documents = splitDocuments(source.text);
        const results: ValidationResult[] = [];
        for (const doc of documents) {
          const result = await deps.validate(doc.text);
          results.push({ ...result, lineOffset: doc.line });
        }
        return text(formatValidation(source.label, results));
      },
    }),

    vscode.lm.registerTool<Record<string, never>>(TOOL_NAMES.context, {
      prepareInvocation: () => ({ invocationMessage: 'Reading the OpenChoreo session' }),
      async invoke() {
        return text(JSON.stringify(await describeContext(deps), null, 2));
      },
    }),

    vscode.lm.registerTool<{ kind: string; namespace?: string; project?: string }>(TOOL_NAMES.scaffold, {
      prepareInvocation: ({ input }) => ({ invocationMessage: `Scaffolding a ${input.kind}` }),
      async invoke({ input }) {
        const template = scaffoldTemplate(input.kind, (major, minor) => deps.serverInfo.supports(major, minor, true));
        if (!template) {
          throw new Error(
            `No scaffold for kind "${input.kind}". Known kinds: ${Object.keys(CRD_KIND_TO_SCAFFOLD).join(', ')}.`,
          );
        }
        const session = deps.authProvider.getSession();
        const yaml = template
          .replace(/\{\{namespace\}\}/g, input.namespace ?? session?.context.namespace ?? 'default')
          .replace(/\{\{project\}\}/g, input.project ?? session?.context.project ?? 'default');
        return text(
          `Scaffold for ${input.kind} on OpenChoreo ${deps.serverInfo.getVersion()?.raw ?? '(version unknown)'}. ` +
            `Replace placeholder names, then validate with ${TOOL_NAMES.validate}.\n\n\`\`\`yaml\n${yaml}\`\`\``,
        );
      },
    }),

    vscode.lm.registerTool<GenerateRequest>(TOOL_NAMES.generateReleases, {
      prepareInvocation: ({ input }) => ({
        invocationMessage: `Generating ComponentReleases for ${describeScope(input)}`,
        confirmationMessages: {
          title: 'Generate ComponentReleases in the GitOps repository',
          message: new vscode.MarkdownString(
            `Run \`occ componentrelease generate\` for ${describeScope(input)}. It writes release files into the repository; nothing is committed or applied to the cluster.`,
          ),
        },
      }),
      async invoke({ input }) {
        return text(formatGenerate(await generateInRepository(requireGitOps(deps), input), 'ComponentReleases'));
      },
    }),

    vscode.lm.registerTool<PromoteRequest>(TOOL_NAMES.promoteInRepository, {
      prepareInvocation: ({ input }) => ({
        invocationMessage: `Promoting ${describeScope(input)} to ${input.environment} in the repository`,
        confirmationMessages: {
          title: `Promote to ${input.environment} in the GitOps repository`,
          message: new vscode.MarkdownString(
            `Run \`occ releasebinding generate --target-env ${input.environment}\` for ${describeScope(input)}. ` +
              `It writes ReleaseBindings into the repository; your GitOps tool applies them after you commit and push.`,
          ),
        },
      }),
      async invoke({ input }) {
        if (!input.environment) throw new Error('Pass the environment to promote to.');
        return text(formatGenerate(await generateInRepository(requireGitOps(deps), input), `ReleaseBindings for ${input.environment}`));
      },
    }),

    vscode.lm.registerTool<FollowInput>(TOOL_NAMES.followDeployment, {
      prepareInvocation: ({ input }) => ({ invocationMessage: `Waiting for ${input.component} in ${input.environment}` }),
      async invoke({ input }, token) {
        if (!deps.apiClientManager) throw new Error('Not available.');
        if (!input.component || !input.environment) throw new Error('Pass component and environment.');
        return text(await followDeployment(deps.apiClientManager, { ...input, namespace: namespaceFor(deps, input.namespace) }, () => token.isCancellationRequested));
      },
    }),

    vscode.lm.registerTool<LogsInput>(TOOL_NAMES.queryLogs, {
      prepareInvocation: ({ input }) => ({ invocationMessage: `Reading runtime logs of ${input.component} in ${input.environment}` }),
      async invoke({ input }) {
        if (!deps.observer) throw new Error('Not available.');
        if (!input.component || !input.environment) throw new Error('Pass component and environment.');
        return text(await queryLogs(deps.observer, { ...input, namespace: namespaceFor(deps, input.namespace) }));
      },
    }),

    vscode.lm.registerTool<{ filePath?: string; content?: string; section?: string }>(TOOL_NAMES.previewForm, {
      prepareInvocation: () => ({ invocationMessage: 'Reading the portal form' }),
      async invoke({ input }) {
        const source = await readSource(input);
        return text(describeForm(resourceAt(source.text), input.section));
      },
    }),
  );
}

function namespaceFor(deps: ToolDeps, asked: string | undefined): string {
  const ns = asked ?? deps.authProvider?.getSession()?.context.namespace;
  if (!ns) throw new Error('No namespace: pass one, or ask the user to log in with occ.');
  return ns;
}

function requireGitOps(deps: ToolDeps): NonNullable<ToolDeps['gitops']> {
  if (!deps.gitops) throw new Error('No GitOps repository is open in this window. Open the repository that declares the OpenChoreo resources.');
  return deps.gitops;
}

export function describeScope(req: GenerateRequest): string {
  if (req.component) return `component ${req.component} of project ${req.project ?? '?'}`;
  if (req.project) return `project ${req.project}`;
  return 'all components';
}

/** What a generate run did, for the model: files, errors, and what to do next. */
export function formatGenerate(outcome: GenerateOutcome, what: string): string {
  const { result, root, command } = outcome;
  const rel = (f: string) => vscode.workspace.asRelativePath(path.isAbsolute(f) ? f : path.join(root.fsPath, f));
  const lines = [`Ran \`${command}\` in ${root.fsPath}.`];
  if (result.generated.length) {
    lines.push(`Wrote ${result.generated.length} ${what} file${result.generated.length === 1 ? '' : 's'}:`, ...result.generated.map((f) => `- ${rel(f)}`));
    lines.push('Nothing is committed yet. Show the user the files; they review, commit and push (or use "Commit on a New Branch" from the GitOps view) for the GitOps tool to sync.');
  } else if (result.unchanged?.length && !result.errors.length) {
    lines.push(`Nothing changed since the last release, so nothing new was written. Current: ${result.unchanged.join(', ')}.`);
  } else {
    lines.push(`Nothing was generated${result.summary ? ` (${result.summary})` : ''}.`);
    if (result.errors.some((e) => /component type .* not found|trait .* not found/i.test(e))) {
      lines.push('occ renders releases from the repository, so the ComponentTypes and Traits the components use must be declared there too.');
    }
  }
  if (result.errors.length) lines.push('Errors:', ...result.errors.map((e) => `- ${e}`));
  if (result.summary && result.generated.length) lines.push(`Summary: ${result.summary}`);
  return lines.join('\n');
}

async function readSource(input: { filePath?: string; content?: string }): Promise<{ label: string; text: string }> {
  if (input.content?.trim()) return { label: 'the YAML provided', text: input.content };
  if (!input.filePath) throw new Error('Pass either filePath (absolute) or content.');
  const uri = path.isAbsolute(input.filePath)
    ? vscode.Uri.file(input.filePath)
    : vscode.workspace.workspaceFolders?.[0]
      ? vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, input.filePath)
      : vscode.Uri.file(input.filePath);
  // Prefer the editor buffer, which may have unsaved edits.
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) return { label: path.basename(uri.fsPath), text: open.getText() };
  if (!fs.existsSync(uri.fsPath)) throw new Error(`File not found: ${uri.fsPath}. Pass an absolute path.`);
  return { label: path.basename(uri.fsPath), text: fs.readFileSync(uri.fsPath, 'utf8') };
}

/** Split a multi-document YAML stream, remembering where each document starts. */
export function splitDocuments(source: string): Array<{ text: string; line: number }> {
  const lines = source.split('\n');
  const docs: Array<{ text: string; line: number }> = [];
  let start = 0;
  lines.forEach((line, i) => {
    if (/^---\s*$/.test(line)) {
      docs.push({ text: lines.slice(start, i).join('\n'), line: start });
      start = i + 1;
    }
  });
  docs.push({ text: lines.slice(start).join('\n'), line: start });
  return docs.filter((d) => d.text.trim().length > 0);
}

async function describeContext(deps: ToolDeps): Promise<Record<string, unknown>> {
  const session = deps.authProvider.getSession();
  const version = deps.serverInfo.getVersion();
  const editor = vscode.window.activeTextEditor?.document;
  const resource = editor ? activeResource(editor.getText()) : undefined;
  return {
    connected: !!session,
    ...(session
      ? {
          controlPlaneUrl: session.controlPlaneUrl,
          occContext: session.context.name,
          namespace: session.context.namespace,
          project: session.context.project || undefined,
          component: session.context.component || undefined,
          authentication: session.securityEnabled ? 'enabled' : 'disabled',
        }
      : { hint: 'Not signed in. Ask the user to run "OpenChoreo: Login" or `occ login`.' }),
    serverVersion: version?.raw,
    features: {
      projectTypes: deps.serverInfo.supports(1, 3),
      releaseLines: deps.serverInfo.supports(1, 4),
    },
    mcpServers: await registeredMcpServers(),
    activeEditor: editor
      ? { file: editor.uri.scheme === 'file' ? editor.uri.fsPath : editor.uri.toString(), ...resource }
      : undefined,
  };
}

function activeResource(source: string): { kind?: string; name?: string } | undefined {
  if (!/^apiVersion:\s*openchoreo\.dev\//m.test(source)) return undefined;
  return {
    kind: /^kind:\s*(\S+)/m.exec(source)?.[1],
    name: /^metadata:\s*\n(?:[ \t]+.*\n)*?[ \t]+name:\s*(\S+)/m.exec(source)?.[1],
  };
}
