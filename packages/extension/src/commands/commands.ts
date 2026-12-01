// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { lineOf, lineOwner, MAIN_LINE, newBindingName, onLine } from '../services/releaseLines';
import { renderedObjects, renderedYaml } from '../services/renderedResources';
import type { GitOpsRepoIndex } from '../gitops/repoIndex';
import { confirmApiWrite, gitopsOwner, ownerFromExtra, type GitOpsOwner } from '../gitops/managed';
import { fetchLive, liveUri } from '../gitops/compare';
import * as vscode from 'vscode';
import { getResourceContextId } from '../services/resourceContext';
import { spawn } from 'child_process';
import { parse as parseYaml, stringify } from 'yaml';
import { OccConfigAuthProvider } from '../auth/authProvider';
import type { LoginRunner } from '../auth/loginRunner';
import { ResourceExplorerProvider } from '../treeView/resourceExplorer';
import { InfrastructureExplorerProvider } from '../treeView/infrastructureExplorer';
import type { ApiClientManager } from '../api/apiClient';
import type { CapabilityService } from '../services/capabilityService';
import type { DeleteService } from '../services/deleteService';
import type { ResourceNodeData } from '../treeView/types';
import { CRD_KIND_TO_SCAFFOLD, cleanCrdForWriting, crdToYaml, scaffoldTemplate, withName } from '../services/yamlService';
import { ResourceService } from '../services/resourceService';
import { buildPutRequest, fetchResource } from '../services/apiRoutes';
import { kindSpec } from '../kinds/registry';
import type { ComponentService } from '../services/componentService';
import { newRunName, type WorkflowRunService } from '../services/workflowRunService';
import type { ReleaseBindingService } from '../services/releaseBindingService';
import type { LogOutputService } from '../services/logOutputService';
import type { SidebarViewProvider } from '../webview/sidebarViewProvider';
import {
  buildResourceUri,
  FS_SCHEME,
  type OpenChoreoFileSystemProvider,
} from '../filesystem/fileSystemProvider';
import { analyzeWorkspace, type ProjectProfile } from '../scaffolder';
import { renderComponentYaml } from '../scaffolder/renderers/component';
import { folderSource } from '../scaffolder/source';
import { renderWorkloadYaml } from '../scaffolder/renderers/workload';
import type { ServerInfoService } from '../services/serverInfoService';
import {
  checkExistingFiles,
  writeScaffoldFiles,
  tryCommitScaffold,
  COMPONENT_REL_PATH,
  WORKLOAD_REL_PATH,
} from '../scaffolder/writer';
import { downloadAndInstallOccCli } from '../cli/downloader';
import { updateTerminalPath } from '../cli/terminalPath';
import { openChat } from '../ai/chatHandoffs';
import type { OccCliDetector } from '../auth/occCliDetector';
import { occEnv } from '../cli/cliPath';

/**
 * Run `occ logout` as a one-shot child process. Resolves on exit code 0,
 * rejects with the stderr tail (or a spawn error message) otherwise.
 * Includes a 5s safety-net timeout since `occ logout` is a synchronous
 * file rewrite and should complete almost instantly.
 */
function runOccLogout(binaryPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(binaryPath, ['logout'], { env: occEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      reject(new Error(`Failed to run occ: ${String(err)}`));
      return;
    }

    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('occ logout timed out after 5s'));
    }, 5000);

    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        reject(new Error('occ CLI not found on PATH'));
      } else {
        reject(new Error(err.message));
      }
    });

    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        const tail = stderr.trim() || `occ logout exited with code ${code ?? 'unknown'}`;
        reject(new Error(tail));
      }
    });
  });
}

/**
 * Resolve a command argument into a ResourceNodeData.
 * Works for both native tree view items and webview context menu contexts.
 */
export function resolveNode(
  arg: unknown,
  sidebarProvider?: SidebarViewProvider,
): ResourceNodeData | undefined {
  if (!arg || typeof arg !== 'object') return undefined;
  const obj = arg as Record<string, unknown>;
  // Native tree view: has childrenMode (ResourceNodeData property)
  if ('childrenMode' in obj) return obj as unknown as ResourceNodeData;
  // Webview context menu: has nodeId set via data-vscode-context
  if ('nodeId' in obj && typeof obj.nodeId === 'string' && sidebarProvider) {
    return sidebarProvider.getNode(obj.nodeId);
  }
  return undefined;
}

export function registerCommands(
  context: vscode.ExtensionContext,
  authProvider: OccConfigAuthProvider,
  resourceExplorer: ResourceExplorerProvider,
  infrastructureExplorer: InfrastructureExplorerProvider,
  apiClientManager: ApiClientManager,
  deleteService: DeleteService,
  capabilityService: CapabilityService,
  fsProvider: OpenChoreoFileSystemProvider,
  componentService: ComponentService,
  workflowRunService: WorkflowRunService,
  releaseBindingService: ReleaseBindingService,
  logOutputService: LogOutputService,
  loginRunner: LoginRunner,
  resolveBinary: () => string,
  occCliDetector: OccCliDetector,
  serverInfo: ServerInfoService,
  sidebarProvider?: SidebarViewProvider,
  repoIndex?: GitOpsRepoIndex,
): void {
  activeServerInfo = serverInfo;
  activeRepoIndex = repoIndex;

  // Refresh resources
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.refreshResources', async () => {
      authProvider.loadConfig();
      const ctxInfo = authProvider.getContextInfo();
      await capabilityService.refresh(ctxInfo?.namespace);
      resourceExplorer.refresh();
    }),
  );

  // Refresh infrastructure
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.refreshInfrastructure',
      async () => {
        authProvider.loadConfig();
        const ctxInfo = authProvider.getContextInfo();
        await capabilityService.refresh(ctxInfo?.namespace);
        infrastructureExplorer.refresh();
      },
    ),
  );

  // Switch context, then prompt for namespace
  const CREATE_CTX_LABEL = '$(add) Create New Context...';

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.switchContext',
      async () => {
        const contexts = authProvider.getAvailableContexts();
        const currentCtx = authProvider.getContextInfo()?.contextName;

        const items: vscode.QuickPickItem[] = contexts.map((name) => ({
          label: name,
          description: name === currentCtx ? '(current)' : undefined,
        }));

        if (items.length > 0) {
          items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
        }
        items.push({ label: CREATE_CTX_LABEL, alwaysShow: true });

        const selected = await vscode.window.showQuickPick(items, {
          placeHolder: 'Select OpenChoreo context',
        });

        if (!selected) return;

        if (selected.label === CREATE_CTX_LABEL) {
          await createContextViaLogin();
          return;
        }

        if (selected.label === currentCtx) return;

        authProvider.switchContext(selected.label);
        vscode.window.showInformationMessage(
          `Switched to context: ${selected.label}`,
        );

        // Follow up with namespace selection
        await vscode.commands.executeCommand('openchoreo.selectNamespace');
      },
    ),
  );

  async function createContextViaLogin(): Promise<void> {
    const ctxName = await vscode.window.showInputBox({
      prompt: 'Enter a name for the new context',
      placeHolder: 'e.g., my-cluster',
      validateInput: (value) => {
        if (!value) return 'Name is required';
        if (!/^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(value)) {
          return 'Must be lowercase alphanumeric (hyphens, dots, underscores allowed)';
        }
        if (authProvider.getAvailableContexts().includes(value)) {
          return `Context '${value}' already exists`;
        }
        return undefined;
      },
    });
    if (!ctxName) return;

    const cpUrl = await vscode.window.showInputBox({
      prompt: 'Enter the control plane URL',
      placeHolder: 'e.g., https://api.openchoreo.example.com',
      validateInput: (value) => {
        if (!value) return 'URL is required';
        try {
          new URL(value);
          return undefined;
        } catch {
          return 'Must be a valid URL';
        }
      },
    });
    if (!cpUrl) return;

    loginRunner.start(['--context', ctxName, '--controlplane', cpUrl]);
  }

  // Login — spawns `occ login` as a managed child process and streams
  // output to the "OpenChoreo Login" Output Channel. The sidebar shows
  // "Waiting for browser…" while this runs.
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.login', () => {
      loginRunner.start();
    }),
  );

  // Reveal the login Output Channel — used by the "Open Output" link in
  // the sidebar's "logging in" view.
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.showLoginOutput', () => {
      loginRunner.showOutput();
    }),
  );

  // Logout — runs `occ logout` after a modal confirmation. Because this
  // extension shares its session with the occ CLI (both read
  // ~/.openchoreo/config), logging out from here also logs out the CLI.
  // `occ logout` is synchronous and non-interactive: it clears the
  // token/refreshToken in the current credential and exits. On success
  // we force an immediate config reload so the sidebar flips to the
  // no-session state without waiting for the 5s file-watcher poll.
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.logout', async () => {
      const ctxInfo = authProvider.getContextInfo();
      if (!ctxInfo) {
        vscode.window.showInformationMessage('Not logged in to OpenChoreo.');
        return;
      }

      const confirm = await vscode.window.showWarningMessage(
        `Logout from OpenChoreo context "${ctxInfo.contextName}"?`,
        {
          modal: true,
          detail:
            'This runs `occ logout` and clears cached credentials for the current context. ' +
            'Your occ CLI session will also be logged out — any terminal commands using the ' +
            'CLI will need to re-authenticate. You can log back in at any time.',
        },
        'Logout',
      );
      if (confirm !== 'Logout') return;

      try {
        await runOccLogout(resolveBinary());
        authProvider.reload();
        vscode.window.showInformationMessage('Logged out of OpenChoreo.');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`Logout failed: ${msg}`);
      }
    }),
  );

  // Download the pinned `occ` CLI release into extension global storage.
  // Triggered from the NotConnectedView "Download for me" button, from the
  // first-run prompt, and from the command palette.
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.downloadCli', async () => {
      const result = await downloadAndInstallOccCli(context);
      switch (result.status) {
        case 'installed':
          // Refresh detector so the sidebar transitions out of no-cli.
          await occCliDetector.recheck();
          authProvider.reload();
          updateTerminalPath(context);
          vscode.window.showInformationMessage(
            'occ CLI installed. Run "OpenChoreo: Login" to continue.',
          );
          break;
        case 'cancelled':
          // Quiet — user knows they cancelled.
          break;
        case 'unsupported':
          vscode.window.showWarningMessage(
            result.error ??
              'occ is not published for this platform — please install manually.',
          );
          break;
        case 'failed':
          vscode.window.showErrorMessage(
            `Could not install occ: ${result.error ?? 'unknown error'}`,
          );
          break;
      }
    }),
  );

  // Open K8s resource definition as read-only YAML via virtual filesystem
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.openK8sDefinition',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.extra?.objectYaml || !node?.extra?.kind || !node?.resourceName) return;
        try {
          const k8sType = `k8s-${node.extra.kind.toLowerCase()}`;
          const path = node.namespace
            ? `/namespaces/${node.namespace}/${k8sType}/${node.resourceName}.yaml`
            : `/${k8sType}/${node.resourceName}.yaml`;
          const uri = vscode.Uri.from({
            scheme: FS_SCHEME,
            authority: getResourceContextId(),
            path,
            query: 'readonly',
          });
          fsProvider.setReadonlyContent(uri, node.extra.objectYaml);
          const doc = await vscode.workspace.openTextDocument(uri);
          if (doc.languageId !== 'yaml') {
            await vscode.languages.setTextDocumentLanguage(doc, 'yaml');
          }
          await vscode.window.showTextDocument(doc);
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to open definition: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Open resource via the virtual filesystem
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.openResource',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node) {
          return;
        }

        try {
          const uri = buildResourceUri(node);
          const doc = await vscode.workspace.openTextDocument(uri);
          // Force YAML language for custom scheme documents
          if (doc.languageId !== 'yaml') {
            await vscode.languages.setTextDocumentLanguage(doc, 'yaml');
          }
          await vscode.window.showTextDocument(doc);
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to open resource: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Add lightweight resource reference to chat
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.addToChat',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node) return;
        const name = node.resourceName ?? node.label;
        const kind = new ResourceService().getCrdKind(node.type) ?? node.type;
        let ref = `Regarding OpenChoreo ${kind} "${name}"`;
        if (node.component && node.component !== name) ref += ` in Component "${node.component}"`;
        if (node.project && node.project !== name) ref += ` in Project "${node.project}"`;
        if (node.namespace) ref += ` in Namespace "${node.namespace}"`;

        try {
          await vscode.commands.executeCommand('workbench.action.chat.open', {
            query: `${ref}: `,
            isPartialQuery: true,
          });
        } catch {
          vscode.window.showInformationMessage(`Chat not available.`);
        }
      },
    ),
  );

  // Add the resource's YAML to chat as an attachment (the openchoreo:// document)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.addYamlToChat',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node) return;
        const name = node.resourceName ?? node.label;
        const kind = new ResourceService().getCrdKind(node.type) ?? node.type;
        let ref = `Regarding the attached OpenChoreo ${kind} "${name}"`;
        if (node.component && node.component !== name) ref += ` in Component "${node.component}"`;
        if (node.project && node.project !== name) ref += ` in Project "${node.project}"`;
        if (node.namespace) ref += ` in Namespace "${node.namespace}"`;
        await openChat(`${ref}: `, { attach: [buildResourceUri(node)] });
      },
    ),
  );

  // Generate an immutable release snapshot from a component
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.generateRelease',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.component) return;

        const releaseName = await vscode.window.showInputBox({
          prompt: 'Enter release name (leave empty to auto-generate)',
          placeHolder: 'e.g., v1.0.0',
          ignoreFocusOut: true,
        });
        if (releaseName === undefined) return; // Escape pressed

        try {
          const release = await componentService.generateRelease(
            node.namespace,
            node.component,
            releaseName || undefined,
          );
          const name = release?.metadata?.name ?? 'unknown';
          vscode.window.showInformationMessage(
            `Release '${name}' generated for component '${node.component}'.`,
          );
          resourceExplorer.refresh();
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to generate release: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Promote a release binding to the next environment in the pipeline
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.promoteBinding',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.component || !node?.extra?.environment) return;

        try {
          const client = await apiClientManager.getClient();
          if (!client) { vscode.window.showWarningMessage('Not authenticated.'); return; }

          const targets = (node.extra.promotionTargets ?? '').split(',').filter(Boolean);
          if (targets.length === 0) {
            vscode.window.showWarningMessage('No promotion targets available for this environment.');
            return;
          }

          let targetEnv: string;
          if (targets.length === 1) {
            targetEnv = targets[0];
          } else {
            const picked = await vscode.window.showQuickPick(
              targets.map(t => ({ label: t })),
              { placeHolder: 'Select target environment', ignoreFocusOut: true },
            );
            if (!picked) return;
            targetEnv = picked.label;
          }

          const releaseName = node.extra.releaseName;
          if (!releaseName) {
            vscode.window.showWarningMessage('No release deployed in this environment to promote.');
            return;
          }

          await openOrUpdateReleaseBinding(client, fsProvider, {
            namespace: node.namespace,
            project: node.project ?? '',
            component: node.component,
            environment: targetEnv,
            releaseName,
            action: 'Promote',
            owner: ownerFromExtra(node.extra),
            releaseLine: node.extra.releaseLine,
          });
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to promote: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Deploy a release to an inactive environment (from placeholder node)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.deployToEnv',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.component || !node?.extra?.environment) return;

        try {
          const client = await apiClientManager.getClient();
          if (!client) { vscode.window.showWarningMessage('Not authenticated.'); return; }

          // Fetch available releases for this component
          const { data } = await client.GET(
            '/api/v1/namespaces/{namespaceName}/componentreleases',
            {
              params: {
                path: { namespaceName: node.namespace },
                query: { component: node.component },
              },
            },
          );
          const releases = (data?.items ?? [])
            .filter(r => onLine(r, node.extra?.releaseLine))
            .map(r => (r.metadata?.name as string))
            .filter(Boolean);

          if (releases.length === 0) {
            vscode.window.showWarningMessage('No releases available. Generate a release first.');
            return;
          }

          const picked = await vscode.window.showQuickPick(
            releases.map(r => ({ label: r })),
            { placeHolder: 'Select release to deploy', ignoreFocusOut: true },
          );
          if (!picked) return;

          await openOrUpdateReleaseBinding(client, fsProvider, {
            namespace: node.namespace,
            project: node.project ?? '',
            component: node.component,
            environment: node.extra.environment,
            releaseName: picked.label,
            action: 'Deploy',
            owner: ownerFromExtra(node.extra),
            releaseLine: node.extra.releaseLine,
          });
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to prepare deployment: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Deploy a release to a chosen environment (from release node context menu)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.deployRelease',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.resourceName) return;

        try {
          const client = await apiClientManager.getClient();
          if (!client) { vscode.window.showWarningMessage('Not authenticated.'); return; }

          // Fetch environments from pipeline
          const { data: projectData } = await client.GET(
            '/api/v1/namespaces/{namespaceName}/projects/{projectName}',
            { params: { path: { namespaceName: node.namespace, projectName: node.project! } } },
          );
          const pipelineName = (projectData as { spec?: { deploymentPipelineRef?: { name?: string } } })
            ?.spec?.deploymentPipelineRef?.name;

          if (!pipelineName) {
            vscode.window.showWarningMessage('No deployment pipeline configured.');
            return;
          }

          const { data: pipelineData } = await client.GET(
            '/api/v1/namespaces/{namespaceName}/deploymentpipelines/{deploymentPipelineName}',
            { params: { path: { namespaceName: node.namespace, deploymentPipelineName: pipelineName } } },
          );
          const paths = (pipelineData as { spec?: { promotionPaths?: Array<{ sourceEnvironmentRef: { name: string }; targetEnvironmentRefs: Array<{ name: string }> }> } })
            ?.spec?.promotionPaths ?? [];

          const allEnvs = new Set<string>();
          for (const p of paths) {
            allEnvs.add(p.sourceEnvironmentRef.name);
            for (const t of p.targetEnvironmentRefs) allEnvs.add(t.name);
          }

          if (allEnvs.size === 0) {
            vscode.window.showWarningMessage('No environments found in pipeline.');
            return;
          }

          const picked = await vscode.window.showQuickPick(
            [...allEnvs].map(e => ({ label: e })),
            { placeHolder: 'Select environment to deploy to', ignoreFocusOut: true },
          );
          if (!picked) return;

          await openOrUpdateReleaseBinding(client, fsProvider, {
            namespace: node.namespace,
            project: node.project ?? '',
            component: node.component ?? '',
            environment: picked.label,
            releaseName: node.resourceName,
            action: 'Deploy',
            owner: ownerFromExtra(node.extra),
            releaseLine: node.extra?.releaseLine,
          });
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to prepare deployment: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Compare two releases of a component (what a promotion or rollback changes)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.compareReleases',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.component) return;
        try {
          const client = await apiClientManager.getClient();
          if (!client) { vscode.window.showWarningMessage('Not authenticated.'); return; }
          const current = node.type === 'component-release' ? node.resourceName : node.extra?.releaseName;
          if (!current) { vscode.window.showWarningMessage('No release to compare.'); return; }
          const [releases, bindings] = await Promise.all([
            listComponentReleases(client, node.namespace, node.component),
            client.GET('/api/v1/namespaces/{namespaceName}/releasebindings', {
              params: { path: { namespaceName: node.namespace }, query: { component: node.component } },
            }).then(({ data }) => (data?.items ?? []) as Array<{ spec?: { environment?: string; releaseName?: string } }>),
          ]);
          const deployed = bindings
            .filter((b) => b.spec?.releaseName && b.spec.releaseName !== current && b.spec.environment !== node.extra?.environment)
            .map((b) => ({ label: `$(server-environment) ${b.spec!.environment}`, description: b.spec!.releaseName, release: b.spec!.releaseName! }));
          const others = releases
            .filter((r) => r.name !== current)
            .map((r) => ({ label: `$(tag) ${r.name}`, description: r.created ? new Date(r.created).toLocaleString() : undefined, release: r.name }));
          const items = [
            ...(deployed.length ? [{ label: 'Deployed', kind: vscode.QuickPickItemKind.Separator, release: '' }, ...deployed] : []),
            ...(others.length ? [{ label: 'Releases', kind: vscode.QuickPickItemKind.Separator, release: '' }, ...others] : []),
          ];
          if (deployed.length + others.length === 0) {
            vscode.window.showInformationMessage(`${node.component} has no other release to compare with.`);
            return;
          }
          const picked = await vscode.window.showQuickPick(items, { placeHolder: `Compare ${current} with…`, ignoreFocusOut: true });
          if (!picked?.release) return;
          const key = (name: string) => ({ kind: 'ComponentRelease', name, namespace: node.namespace });
          // The older release on the left, so the diff reads as what the newer one changes,
          // e.g. what promoting staging's release to production would bring.
          const created = (name: string) => Date.parse(releases.find((r) => r.name === name)?.created ?? '');
          const [left, right] = created(picked.release) > created(current) ? [current, picked.release] : [picked.release, current];
          await vscode.commands.executeCommand(
            'vscode.diff',
            liveUri(key(left)),
            liveUri(key(right)),
            `${left} ↔ ${right}`,
            { preview: true },
          );
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to compare releases: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Roll an environment back to an earlier release of the component
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.rollbackBinding',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.component || !node?.extra?.environment) return;
        try {
          const client = await apiClientManager.getClient();
          if (!client) { vscode.window.showWarningMessage('Not authenticated.'); return; }
          const current = node.extra.releaseName;
          const releases = (await listComponentReleases(client, node.namespace, node.component, node.extra.releaseLine ?? MAIN_LINE)).filter((r) => r.name !== current);
          if (releases.length === 0) {
            vscode.window.showInformationMessage(`${node.component} has no earlier release to roll back to.`);
            return;
          }
          const picked = await vscode.window.showQuickPick(
            releases.map((r) => ({
              label: r.name,
              description: r.created ? new Date(r.created).toLocaleString() : undefined,
            })),
            { placeHolder: `Roll ${node.extra.environment}${node.extra.releaseLine ? ` (${node.extra.releaseLine})` : ''} back from ${current || 'its current release'} to…`, ignoreFocusOut: true },
          );
          if (!picked) return;
          await openOrUpdateReleaseBinding(client, fsProvider, {
            namespace: node.namespace,
            project: node.project ?? '',
            component: node.component,
            environment: node.extra.environment,
            releaseName: picked.label,
            action: 'Roll Back',
            owner: ownerFromExtra(node.extra),
            releaseLine: node.extra.releaseLine,
          });
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to roll back: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // What a binding rendered, as it is on the data plane, and how two environments differ.
  const renderedUri = (ns: string, binding: string) => vscode.Uri.from({
    scheme: FS_SCHEME, authority: getResourceContextId(), path: `/namespaces/${ns}/rendered/${binding}.yaml`, query: 'readonly',
  });
  const loadRendered = async (ns: string, binding: string, environment: string | undefined) => {
    const tree = await releaseBindingService.getK8sResourceTree(ns, binding);
    const uri = renderedUri(ns, binding);
    fsProvider.setReadonlyContent(uri, renderedYaml(renderedObjects(tree?.renderedReleases ?? []), `Rendered by ReleaseBinding ${binding}${environment ? ` (${environment})` : ''}, as on the data plane`));
    return uri;
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.showRendered', async (arg: unknown) => {
      const node = resolveNode(arg, sidebarProvider);
      if (!node?.namespace || !node.resourceName) return;
      try {
        const doc = await vscode.workspace.openTextDocument(await loadRendered(node.namespace, node.resourceName, node.extra?.environment));
        await vscode.languages.setTextDocumentLanguage(doc, 'yaml');
        await vscode.window.showTextDocument(doc, { preview: true });
      } catch (error) {
        vscode.window.showErrorMessage(`Failed to load the rendered resources: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }),
    vscode.commands.registerCommand('openchoreo.compareRendered', async (arg: unknown) => {
      const node = resolveNode(arg, sidebarProvider);
      if (!node?.namespace || !node.resourceName || !node.component) return;
      try {
        const client = await apiClientManager.getClient();
        if (!client) { vscode.window.showWarningMessage('Not authenticated.'); return; }
        const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/releasebindings', {
          params: { path: { namespaceName: node.namespace }, query: { component: node.component } },
        });
        const others = (data?.items ?? [])
          .map((b) => ({ name: b.metadata?.name as string, environment: (b as { spec?: { environment?: string } }).spec?.environment, line: lineOf(b) }))
          .filter((b) => b.name && b.name !== node.resourceName);
        if (!others.length) {
          vscode.window.showInformationMessage(`${node.component} is deployed to no other environment to compare with.`);
          return;
        }
        const picked = await vscode.window.showQuickPick(
          others.map((b) => ({ label: b.environment ?? b.name, description: b.line !== MAIN_LINE ? `${b.line} · ${b.name}` : b.name, binding: b })),
          { placeHolder: `Compare what ${node.extra?.environment ?? node.resourceName} rendered with…`, ignoreFocusOut: true },
        );
        if (!picked) return;
        const [left, right] = await Promise.all([
          loadRendered(node.namespace, node.resourceName, node.extra?.environment),
          loadRendered(node.namespace, picked.binding.name, picked.binding.environment),
        ]);
        await vscode.commands.executeCommand('vscode.diff', left, right,
          `Rendered: ${node.extra?.environment ?? node.resourceName} ↔ ${picked.label}`, { preview: true });
      } catch (error) {
        vscode.window.showErrorMessage(`Failed to compare the rendered resources: ${error instanceof Error ? error.message : 'Unknown error'}`);
      }
    }),
  );

  // A new release line of a component (OpenChoreo 1.4): a scaffold owned by it
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.createReleaseLine', async (arg: unknown) => {
      const node = resolveNode(arg, sidebarProvider);
      if (!node?.namespace || !node?.component) return;
      const name = await vscode.window.showInputBox({
        prompt: `Name of the new release line of ${node.component}`,
        placeHolder: 'e.g. next, v2, canary',
        ignoreFocusOut: true,
        validateInput: (v) => (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(v)
          ? 'Lowercase letters, digits and -, starting and ending with a letter or digit.'
          : v === 'main' || v === 'default' ? `${v} is reserved: main is the component's own line.` : undefined),
      });
      if (!name) return;
      const scaffold = withName(CRD_KIND_TO_SCAFFOLD.ReleaseLine, name)
        .replace('componentName: my-component', `componentName: ${node.component}`);
      await openScaffold('ReleaseLine', fsProvider, node.namespace, node.project, scaffold);
    }),
  );

  // Open the URL an endpoint resolved in an environment (OpenChoreo 1.4)
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.openEndpointUrl', async (arg: unknown) => {
      const node = resolveNode(arg, sidebarProvider);
      const url = node?.extra?.url;
      if (!url) {
        vscode.window.showInformationMessage(`${node?.label ?? 'This binding'} has no URL yet. It appears once the endpoint is ready in the environment.`);
        return;
      }
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }),
  );

  // Trigger the component's configured workflow directly
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.triggerBuild',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.component) return;

        try {
          const client = await apiClientManager.getClient();
          if (!client) {
            vscode.window.showWarningMessage('Not authenticated.');
            return;
          }

          const ns = node.namespace;
          // Fetch the component to get its configured workflow
          const { data: comp, error: compErr } = await client.GET(
            '/api/v1/namespaces/{namespaceName}/components/{componentName}',
            { params: { path: { namespaceName: ns, componentName: node.component } } },
          );
          if (compErr || !comp) {
            vscode.window.showErrorMessage('Failed to fetch component.');
            return;
          }

          const wf = (comp as { spec?: { workflow?: { kind?: string; name?: string; parameters?: unknown } } })?.spec?.workflow;
          if (!wf?.name) {
            vscode.window.showWarningMessage('No workflow configured on this component.');
            return;
          }

          const runName = newRunName(node.component);
          const run = {
            metadata: {
              name: runName,
              namespace: ns,
              labels: {
                'openchoreo.dev/project': node.project ?? '',
                'openchoreo.dev/component': node.component,
              },
            },
            spec: {
              workflow: {
                kind: wf.kind ?? 'ClusterWorkflow',
                name: wf.name,
                ...(wf.parameters ? { parameters: wf.parameters } : {}),
              },
            },
          };
          await workflowRunService.createWorkflowRun(ns, run);

          vscode.window.showInformationMessage(
            `Build triggered: '${runName}' using workflow '${wf.name}'.`,
          );
          resourceExplorer.refresh();
          // Status bar progress and a message when it ends
          void vscode.commands.executeCommand('openchoreo.followActivity', { kind: 'WorkflowRun', ...run });
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to trigger build: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Trigger build with custom parameters — opens WorkflowRun YAML editor
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.triggerBuildWithParams',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.component) return;

        try {
          const client = await apiClientManager.getClient();
          if (!client) {
            vscode.window.showWarningMessage('Not authenticated.');
            return;
          }

          const ns = node.namespace;
          const { data: comp, error: compErr } = await client.GET(
            '/api/v1/namespaces/{namespaceName}/components/{componentName}',
            { params: { path: { namespaceName: ns, componentName: node.component } } },
          );
          if (compErr || !comp) {
            vscode.window.showErrorMessage('Failed to fetch component.');
            return;
          }

          const wf = (comp as { spec?: { workflow?: { kind?: string; name?: string; parameters?: unknown } } })?.spec?.workflow;
          if (!wf?.name) {
            vscode.window.showWarningMessage('No workflow configured on this component.');
            return;
          }

          // Build the full WorkflowRun object and serialize to YAML
          const runObj: Record<string, unknown> = {
            apiVersion: 'openchoreo.dev/v1alpha1',
            kind: 'WorkflowRun',
            metadata: {
              name: newRunName(node.component),
              namespace: ns,
              labels: {
                'openchoreo.dev/project': node.project ?? '',
                'openchoreo.dev/component': node.component,
              },
            },
            spec: {
              workflow: {
                kind: wf.kind ?? 'ClusterWorkflow',
                name: wf.name,
                ...(wf.parameters ? { parameters: wf.parameters } : {}),
              },
            },
          };
          const scaffold = stringify(runObj, { lineWidth: 0 });
          openScaffold('WorkflowRun', fsProvider, ns, undefined, scaffold);
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to prepare build: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Run a generic workflow (from Workflow/ClusterWorkflow tree items)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.runWorkflow',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.resourceName) return;

        const ctxInfo = authProvider.getContextInfo();
        const ns = node.namespace ?? ctxInfo?.namespace ?? 'default';
        const isCluster = node.type === 'cluster-workflow';
        const kind = isCluster ? 'ClusterWorkflow' : 'Workflow';

        const scaffold = `apiVersion: openchoreo.dev/v1alpha1
kind: WorkflowRun
metadata:
  name: ${newRunName(node.resourceName)}
  namespace: "${ns}"
spec:
  workflow:
    kind: ${kind}
    name: ${node.resourceName}
    parameters: {}
`;
        openScaffold('WorkflowRun', fsProvider, ns, undefined, scaffold);
      },
    ),
  );

  // View workflow run logs — live streaming
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.viewWorkflowRunLogs',
      (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.resourceName) return;
        const ns = node.namespace;
        const name = node.resourceName;
        logOutputService.startStreaming(
          `OpenChoreo: Logs - ${name}`,
          async () => {
            const logs = await workflowRunService.getLogs(ns, name);
            return logs.map((e: { timestamp?: string; log: string }) => {
              const prefix = e.timestamp ? `[${e.timestamp}] ` : '';
              return `${prefix}${e.log}`;
            });
          },
          { emptyMessage: 'No logs available yet. Waiting for new entries...' },
        );
      },
    ),
  );

  // View workflow run events — live streaming
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.viewWorkflowRunEvents',
      (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.resourceName) return;
        const ns = node.namespace;
        const name = node.resourceName;
        logOutputService.startStreaming(
          `OpenChoreo: Events - ${name}`,
          async () => {
            const events = await workflowRunService.getEvents(ns, name);
            return events.map((ev: { timestamp: string; type: string; reason: string; message: string }) => {
              const ts = ev.timestamp ? `[${ev.timestamp}] ` : '';
              return `${ts}${ev.type} ${ev.reason}: ${ev.message}`;
            });
          },
          { emptyMessage: 'No events recorded for this workflow run.' },
        );
      },
    ),
  );

  // View step-level workflow run logs — filtered by task name
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.viewStepLogs',
      (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.resourceName || !node?.extra?.taskName) return;
        const ns = node.namespace;
        const runName = node.resourceName;
        const task = node.extra.taskName;
        logOutputService.startStreaming(
          `OpenChoreo: Logs - ${runName}/${task}`,
          async () => {
            const logs = await workflowRunService.getLogs(ns, runName, task);
            return logs.map((e: { timestamp?: string; log: string }) => {
              const prefix = e.timestamp ? `[${e.timestamp}] ` : '';
              return `${prefix}${e.log}`;
            });
          },
          { emptyMessage: `No logs available for step "${task}" yet.` },
        );
      },
    ),
  );

  // View step-level workflow run events — filtered by task name
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.viewStepEvents',
      (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.resourceName || !node?.extra?.taskName) return;
        const ns = node.namespace;
        const runName = node.resourceName;
        const task = node.extra.taskName;
        logOutputService.startStreaming(
          `OpenChoreo: Events - ${runName}/${task}`,
          async () => {
            const events = await workflowRunService.getEvents(ns, runName, task);
            return events.map((ev: { timestamp: string; type: string; reason: string; message: string }) => {
              const ts = ev.timestamp ? `[${ev.timestamp}] ` : '';
              return `${ts}${ev.type} ${ev.reason}: ${ev.message}`;
            });
          },
          { emptyMessage: `No events for step "${task}".` },
        );
      },
    ),
  );

  // View K8s pod logs — live streaming
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.viewK8sResourceLogs',
      (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.extra?.releaseBindingName || !node?.resourceName) return;
        const ns = node.namespace;
        const rbName = node.extra.releaseBindingName;
        const podName = node.resourceName;
        logOutputService.startStreaming(
          `OpenChoreo: Pod Logs - ${podName}`,
          async () => {
            const entries = await releaseBindingService.getK8sResourceLogs(ns, rbName, podName);
            return entries.map((e) => {
              const prefix = e.timestamp ? `[${e.timestamp}] ` : '';
              return `${prefix}${e.log}`;
            });
          },
          { emptyMessage: 'No logs from this pod yet.' },
        );
      },
    ),
  );

  // View K8s resource events — live streaming
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.viewK8sResourceEvents',
      (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node?.namespace || !node?.extra) return;
        const { releaseBindingName, group, version, kind } = node.extra;
        if (!releaseBindingName || !version || !kind || !node.resourceName) return;
        const ns = node.namespace;
        const name = node.resourceName;
        logOutputService.startStreaming(
          `OpenChoreo: Events - ${kind}/${name}`,
          async () => {
            const events = await releaseBindingService.getK8sResourceEvents(
              ns, releaseBindingName, { group, version, kind, name },
            );
            return events.map((ev) => {
              const ts = ev.lastTimestamp ?? ev.firstTimestamp ?? '';
              const tsPrefix = ts ? `[${ts}] ` : '';
              const cnt = ev.count && ev.count > 1 ? ` (x${ev.count})` : '';
              return `${tsPrefix}${ev.type} ${ev.reason}${cnt}: ${ev.message}`;
            });
          },
          { emptyMessage: 'No events for this resource.' },
        );
      },
    ),
  );

  // Delete resource with confirmation
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.deleteResource',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node) {
          return;
        }

        const displayName = node.resourceName ?? node.label;
        const deleteKind = new ResourceService().getCrdKind(node.type) ?? node.type;
        const decision = await confirmApiWrite(
          { kind: deleteKind, name: displayName, owner: ownerFromExtra(node.extra) },
          'Delete',
          !!repoIndex?.hasRepository,
        );
        if (decision === 'cancel') return;
        if (decision === 'repository') {
          await revealInRepository(repoIndex, deleteKind, displayName, node.namespace, 'Remove this document, then commit and push to delete it.');
          return;
        }
        const answer = await vscode.window.showWarningMessage(
          `Are you sure you want to delete ${node.type} '${displayName}'? This cannot be undone.`,
          { modal: true },
          'Delete',
        );

        if (answer !== 'Delete') {
          return;
        }

        try {
          await deleteService.deleteResource(node);
          vscode.window.showInformationMessage(
            `Deleted ${node.type} '${displayName}'.`,
          );
          // Cluster-scoped kinds live in the third section, which has no explorer here.
          sidebarProvider?.refreshAll();
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to delete ${node.type} '${displayName}': ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Apply resource from active YAML editor to cluster (for untitled documents / scaffolds)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.applyResource',
      async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) {
          vscode.window.showWarningMessage('No active editor.');
          return;
        }

        const content = editor.document.getText();
        let resource: Record<string, unknown>;
        try {
          resource = parseYaml(content) as Record<string, unknown>;
        } catch {
          vscode.window.showErrorMessage(
            'Failed to parse YAML. Fix syntax errors and try again.',
          );
          return;
        }

        if (
          resource?.apiVersion !== 'openchoreo.dev/v1alpha1' ||
          typeof resource?.kind !== 'string'
        ) {
          vscode.window.showErrorMessage(
            'Document must have apiVersion: openchoreo.dev/v1alpha1 and a kind field.',
          );
          return;
        }

        const kind = resource.kind as string;
        const metadata = resource.metadata as
          | { name?: string; namespace?: string }
          | undefined;
        const name = metadata?.name;
        const ns = metadata?.namespace ?? '';

        if (!name) {
          vscode.window.showErrorMessage(
            'Resource metadata.name is required.',
          );
          return;
        }

        try {
          const client = await apiClientManager.getClient();
          if (!client) {
            vscode.window.showErrorMessage(
              'Not authenticated. Run "occ login" first.',
            );
            return;
          }

          const inRepository = !!repoIndex?.isInRepository(editor.document.uri);
          const live = await fetchLiveQuietly(apiClientManager, kind, name, ns);
          const owner = gitopsOwner((live?.metadata ?? undefined) as Parameters<typeof gitopsOwner>[0]);
          if (inRepository && !owner) {
            const go = await vscode.window.showWarningMessage(
              `Apply ${kind} "${name}" straight to the cluster?`,
              {
                modal: true,
                detail: 'This file is in your GitOps repository. Applying it skips review and the sync; commit and push it to change the cluster through GitOps.',
              },
              'Apply Anyway',
            );
            if (go !== 'Apply Anyway') return;
          } else {
            const decision = await confirmApiWrite({ kind, name, owner, isNew: !live }, 'Apply', !inRepository && !!repoIndex?.hasRepository);
            if (decision === 'cancel') return;
            if (decision === 'repository' && repoIndex) {
              const file = await repoIndex.writeResource(resource, live);
              if (file) vscode.window.showInformationMessage(`The change is in ${vscode.workspace.asRelativePath(file)}, ready to commit.`);
              return;
            }
          }

          const putReq = buildPutRequest(kind, name, ns, resource);
          if (!putReq) {
            vscode.window.showErrorMessage(
              `Unknown resource kind: ${kind}. Cannot determine API endpoint.`,
            );
            return;
          }

          const { error } = await client.PUT(putReq.path as never, {
            params: putReq.params,
            body: putReq.body,
          } as never);

          if (error) {
            const msg =
              typeof error === 'object' && error !== null && 'message' in error
                ? (error as { message: string }).message
                : JSON.stringify(error);
            vscode.window.showErrorMessage(
              `Failed to apply resource: ${msg}`,
            );
            return;
          }

          vscode.window.showInformationMessage(
            `${kind} '${name}' applied successfully.`,
          );

          resourceExplorer.refresh();
          infrastructureExplorer.refresh();
        } catch (error) {
          vscode.window.showErrorMessage(
            `Failed to apply resource: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      },
    ),
  );

  // Quick Fix for a reference to a resource that does not exist: a new resource with that name.
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.createNamedResource', async (kind: string, name: string) => {
      const ctxInfo = authProvider.getContextInfo();
      const template = scaffoldTemplate(kind, (major, minor) => activeServerInfo?.supports(major, minor, true) ?? true);
      if (!template) {
        vscode.window.showWarningMessage(`No template for ${kind}.`);
        return;
      }
      await openScaffold(kind, fsProvider, ctxInfo?.namespace, ctxInfo?.project, withName(template, name));
    }),
  );

  // Create resource scoped to Developer Resources (Project, Component)
  const DEV_KINDS = ['Project', 'Component'];
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.createDevResource',
      async () => {
        const selected = await vscode.window.showQuickPick(DEV_KINDS, {
          placeHolder: 'Select resource kind to create',
          ignoreFocusOut: true,
        });
        if (!selected) return;
        const ctxInfo = authProvider.getContextInfo();
        openScaffold(selected, fsProvider, ctxInfo?.namespace, ctxInfo?.project);
      },
    ),
  );

  // Create resource scoped to Platform Resources (namespace-scoped infra)
  const INFRA_KINDS = Object.keys(CRD_KIND_TO_SCAFFOLD).filter(
    (k) => !DEV_KINDS.includes(k) && !k.startsWith('Cluster'),
  );
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.createInfraResource',
      async () => {
        const selected = await vscode.window.showQuickPick(INFRA_KINDS, {
          placeHolder: 'Select resource kind to create',
          ignoreFocusOut: true,
        });
        if (!selected) return;
        const ctxInfo = authProvider.getContextInfo();
        openScaffold(selected, fsProvider, ctxInfo?.namespace);
      },
    ),
  );

  // Create resource scoped to Cluster Resources (cluster-scoped scaffolds, no namespace)
  const CLUSTER_KINDS = Object.keys(CRD_KIND_TO_SCAFFOLD).filter(
    (k) => kindSpec(k)?.scope === 'cluster',
  );
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.createClusterResource',
      async () => {
        const selected = await vscode.window.showQuickPick(CLUSTER_KINDS, {
          placeHolder: 'Select cluster resource kind to create',
          ignoreFocusOut: true,
        });
        if (!selected) return;
        openScaffold(selected, fsProvider);
      },
    ),
  );

  // Create component from project node (inline "+" button)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.createComponent',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node) return;
        const ctxInfo = authProvider.getContextInfo();
        const ns = node.namespace ?? ctxInfo?.namespace;
        openScaffold('Component', fsProvider, ns, node.project);
      },
    ),
  );

  // Create child resource from tree item context (inline "+" button on infra categories)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'openchoreo.createChildResource',
      async (arg: unknown) => {
        const node = resolveNode(arg, sidebarProvider);
        if (!node) {
          return;
        }

        const ctxInfo = authProvider.getContextInfo();
        const ns = node.namespace ?? ctxInfo?.namespace;

        if (node.type === 'infra-category' && node.lazyChildrenKey) {
          // Infrastructure category → create the matching kind
          const kindMap: Record<string, string> = {
            // Namespace-scoped
            'environments': 'Environment',
            'data-planes': 'DataPlane',
            'workflow-planes': 'WorkflowPlane',
            'component-types': 'ComponentType',
            'resource-types': 'ResourceType',
            'project-types': 'ProjectType',
            'endpoint-types': 'EndpointType',
            'workflows': 'Workflow',
            'traits': 'Trait',
            'secret-references': 'SecretReference',
            'observability-planes': 'ObservabilityPlane',
            'namespace-roles': 'AuthzRole',
            'namespace-role-bindings': 'AuthzRoleBinding',
            // Cluster-scoped
            'cluster-component-types': 'ClusterComponentType',
            'cluster-resource-types': 'ClusterResourceType',
            'cluster-project-types': 'ClusterProjectType',
            'cluster-endpoint-types': 'ClusterEndpointType',
            'cluster-workflows': 'ClusterWorkflow',
            'cluster-traits': 'ClusterTrait',
            'cluster-data-planes': 'ClusterDataPlane',
            'cluster-workflow-planes': 'ClusterWorkflowPlane',
            'cluster-observability-planes': 'ClusterObservabilityPlane',
            'cluster-roles': 'ClusterAuthzRole',
            'cluster-role-bindings': 'ClusterAuthzRoleBinding',
          };
          const kind = kindMap[node.lazyChildrenKey];
          if (kind) {
            openScaffold(kind, fsProvider, ns);
          }
          return;
        }

        // Fallback: generic picker
        const kinds = Object.keys(CRD_KIND_TO_SCAFFOLD);
        const selected = await vscode.window.showQuickPick(kinds, {
          placeHolder: 'Select resource kind to create',
          ignoreFocusOut: true,
        });
        if (selected) {
          openScaffold(selected, fsProvider, ns, node.project);
        }
      },
    ),
  );

  // Scaffold OpenChoreo manifests from the user's source repo.
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.scaffoldFromProject', async () => {
      await runScaffoldFromProject(authProvider);
    }),
  );
}

/**
 * Interactive flow:
 *   1. Pick a workspace folder (auto if only one).
 *   2. Analyze it → ProjectProfile.
 *   3. Confirm detection summary; offer Adjust overrides.
 *   4. Preview the two YAML files in split editors.
 *   5. On confirm, write to `.openchoreo/` and optionally commit.
 */
async function runScaffoldFromProject(
  authProvider: OccConfigAuthProvider,
): Promise<void> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    vscode.window.showWarningMessage(
      'Open a folder first to scaffold OpenChoreo manifests from it.',
    );
    return;
  }

  let folder: vscode.WorkspaceFolder;
  if (folders.length === 1) {
    folder = folders[0];
  } else {
    const picked = await vscode.window.showQuickPick(
      folders.map((f) => ({ label: f.name, description: f.uri.fsPath, folder: f })),
      { placeHolder: 'Select a workspace folder to scaffold from' },
    );
    if (!picked) return;
    folder = picked.folder;
  }

  const profile = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Analyzing project…' },
    () => analyzeWorkspace(folder),
  );

  // Adjust loop: user can keep tweaking overrides until they confirm or cancel.
  let finalProfile = profile;
  while (true) {
    const summary = describeProfile(finalProfile);
    const ctxInfo = authProvider.getContextInfo();
    const targetHint = `Target: namespace "${ctxInfo?.namespace ?? 'default'}", project "${ctxInfo?.project ?? 'default'}"`;

    const action = await vscode.window.showInformationMessage(
      `${summary}\n\n${targetHint}`,
      { modal: true },
      'Scaffold',
      'Adjust',
    );
    if (action === 'Scaffold') break;
    if (action !== 'Adjust') return; // cancelled

    const adjusted = await promptForAdjustments(finalProfile);
    if (!adjusted) return;
    finalProfile = adjusted;
  }

  const ctxInfo = authProvider.getContextInfo();
  const namespace = ctxInfo?.namespace ?? 'default';
  const projectRef = ctxInfo?.project ?? 'default';

  const componentYaml = renderComponentYaml(finalProfile, { namespace, projectRef, source: await folderSource(folder) });
  // Endpoint `type` is accepted by every release: 1.4 deprecates it for
  // `protocol` but its admission webhook mirrors the two, while 1.4
  // milestones before the rename (m.1, m.2) and 1.3 reject `protocol`.
  const workloadYaml = renderWorkloadYaml(finalProfile, { namespace, projectRef });

  // Show the two files side-by-side as untitled documents so the user can
  // edit before saving. Each is tied to its target path, so its tab reads
  // component.yaml / workload.yaml and Cmd+S saves it there.
  const componentTarget = vscode.Uri.joinPath(folder.uri, COMPONENT_REL_PATH);
  const workloadTarget = vscode.Uri.joinPath(folder.uri, WORKLOAD_REL_PATH);
  const componentPreview = await showPreview(componentTarget, componentYaml);
  const workloadPreview = await showPreview(workloadTarget, workloadYaml, vscode.ViewColumn.Beside);

  const existing = await checkExistingFiles(folder);
  if (existing.componentExists || existing.workloadExists) {
    const overwrite = await vscode.window.showWarningMessage(
      `Existing manifests found in ${folder.name}/.openchoreo/. Overwrite?`,
      { modal: true },
      'Overwrite',
    );
    if (overwrite !== 'Overwrite') return;
  }

  const saveChoice = await vscode.window.showInformationMessage(
    `Save manifests to ${folder.name}/${COMPONENT_REL_PATH} and ${WORKLOAD_REL_PATH}?`,
    { modal: true },
    'Save',
  );
  if (saveChoice !== 'Save') return;

  // Keep edits made in the previews, then replace them with the saved files.
  const result = await writeScaffoldFiles(folder, {
    componentYaml: componentPreview.isClosed ? componentYaml : componentPreview.getText(),
    workloadYaml: workloadPreview.isClosed ? workloadYaml : workloadPreview.getText(),
  });
  await closePreview(componentPreview);
  await closePreview(workloadPreview);
  await vscode.window.showTextDocument(result.componentUri, { preview: false });
  await vscode.window.showTextDocument(result.workloadUri, { viewColumn: vscode.ViewColumn.Beside, preview: false });

  const commitChoice = await vscode.window.showInformationMessage(
    `Manifests saved. Commit them to git now?`,
    'Commit',
    'Skip',
  );
  if (commitChoice === 'Commit') {
    const committed = await tryCommitScaffold(folder, result);
    if (committed) {
      vscode.window.showInformationMessage('Committed OpenChoreo manifests.');
    } else {
      vscode.window.showWarningMessage(
        'Could not commit — git extension unavailable or folder is not a git repo. Files were still saved.',
      );
    }
  }
}

/** Human-readable summary for the confirmation modal. */
function describeProfile(profile: ProjectProfile): string {
  const parts: string[] = [];
  parts.push(`Detected: ${profile.frameworkName ?? capitalize(profile.language)}`);
  parts.push(`Component type: ${profile.componentType}`);
  if (profile.port !== undefined) parts.push(`Port: ${profile.port}`);
  parts.push(`Build workflow: ${profile.workflow.name}`);
  parts.push(`Component name: ${profile.projectName}`);
  if (profile.confidence !== 'high') parts.push(`Confidence: ${profile.confidence}`);
  return parts.join('\n');
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}

/** Multi-step QuickPick to let the user override name, componentType, port. */
async function promptForAdjustments(
  profile: ProjectProfile,
): Promise<ProjectProfile | undefined> {
  const newName = await vscode.window.showInputBox({
    prompt: 'Component name',
    value: profile.projectName,
    validateInput: (v) => {
      if (!v) return 'Name is required';
      if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(v)) {
        return 'Must be lowercase DNS label: letters, digits, hyphens';
      }
      return undefined;
    },
  });
  if (newName === undefined) return undefined;

  const componentTypes: Array<{ label: string; value: ProjectProfile['componentType'] }> = [
    { label: 'service', value: 'service' },
    { label: 'web-application', value: 'web-application' },
    { label: 'scheduled-task', value: 'scheduled-task' },
    { label: 'worker', value: 'worker' },
  ];
  const ctPick = await vscode.window.showQuickPick(
    componentTypes.map((c) => ({
      ...c,
      description: c.value === profile.componentType ? '(current)' : undefined,
    })),
    { placeHolder: 'Component type' },
  );
  if (!ctPick) return undefined;

  const portStr = await vscode.window.showInputBox({
    prompt: 'Container port (leave empty for none)',
    value: profile.port !== undefined ? String(profile.port) : '',
    validateInput: (v) => {
      if (!v) return undefined;
      const n = parseInt(v, 10);
      if (Number.isNaN(n) || n < 1 || n > 65535) return 'Must be 1–65535';
      return undefined;
    },
  });
  if (portStr === undefined) return undefined;

  return {
    ...profile,
    projectName: newName,
    componentType: ctPick.value,
    port: portStr ? parseInt(portStr, 10) : undefined,
  };
}

/**
 * Preview a manifest in an untitled document tied to `target` (its tab reads
 * the file name, and saving writes there) so the user can review it before
 * it is written. Running the flow again reuses the open preview.
 */
async function showPreview(
  target: vscode.Uri,
  content: string,
  column: vscode.ViewColumn = vscode.ViewColumn.Active,
): Promise<vscode.TextDocument> {
  const uri = target.with({ scheme: 'untitled' });
  let doc = await vscode.workspace.openTextDocument(uri);
  if (doc.languageId !== 'yaml') doc = await vscode.languages.setTextDocumentLanguage(doc, 'yaml');
  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, doc.validateRange(new vscode.Range(0, 0, doc.lineCount, 0)), content);
  await vscode.workspace.applyEdit(edit);
  await vscode.window.showTextDocument(doc, { viewColumn: column, preview: false });
  return doc;
}

/** Close a preview without the "save changes?" prompt; its content is on disk now. */
async function closePreview(doc: vscode.TextDocument): Promise<void> {
  if (doc.isClosed) return;
  await vscode.window.showTextDocument(doc, { preview: false });
  await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
}

/** Open a scaffold YAML on the openchoreo:// filesystem so Cmd+S creates on cluster. */
async function openScaffold(
  kind: string,
  provider: OpenChoreoFileSystemProvider,
  namespace?: string,
  project?: string,
  customScaffold?: string,
): Promise<void> {
  // Unknown server version → assume the current GA line the client targets.
  let scaffold =
    customScaffold ??
    scaffoldTemplate(kind, (major, minor) => activeServerInfo?.supports(major, minor, true) ?? true);
  if (!scaffold) {
    return;
  }

  const isCluster = kind.startsWith('Cluster');
  const ns = namespace ?? 'default';
  scaffold = scaffold.replace(/\{\{namespace\}\}/g, ns);
  scaffold = scaffold.replace(/\{\{project\}\}/g, project ?? 'default');

  // Build a URI with a unique counter to support multiple new resources
  const counter = (openScaffold as { _counter?: number })._counter =
    ((openScaffold as { _counter?: number })._counter ?? 0) + 1;
  const placeholderName = `new-${kind.toLowerCase()}-${counter}`;
  const nodeType = kindToNodeType(kind);
  const path = isCluster
    ? `/${nodeType}/${placeholderName}.yaml`
    : `/namespaces/${ns}/${nodeType}/${placeholderName}.yaml`;
  const uri = vscode.Uri.from({
    scheme: FS_SCHEME,
            authority: getResourceContextId(),
    path,
  });

  // Store empty content for readFile — the scaffold is applied via edit
  // so VSCode treats the document as dirty (unsaved).
  provider.setPendingContent(uri, '');

  const doc = await vscode.workspace.openTextDocument(uri);
  if (doc.languageId !== 'yaml') {
    await vscode.languages.setTextDocumentLanguage(doc, 'yaml');
  }
  const editor = await vscode.window.showTextDocument(doc);

  // Replace the empty content with the scaffold — this makes the doc dirty
  const fullRange = new vscode.Range(
    new vscode.Position(0, 0),
    doc.lineAt(doc.lineCount - 1).range.end,
  );
  await editor.edit((eb) => {
    eb.replace(fullRange, scaffold);
  });
}

/** Connected control plane info, for version-dependent scaffolds. */
let activeRepoIndex: GitOpsRepoIndex | undefined;
let activeServerInfo: ServerInfoService | undefined;

/** Map CRD kind name to ResourceNodeType for URI construction. */
function kindToNodeType(kind: string): string {
  return kindSpec(kind)?.nodeType ?? kind.toLowerCase();
}

type ApiClient = NonNullable<Awaited<ReturnType<ApiClientManager['getClient']>>>;

/**
 * Open or create a ReleaseBinding for a component+environment.
 * If a binding already exists, opens it with the releaseName updated.
 * If not, opens a new scaffold.
 */
async function openOrUpdateReleaseBinding(
  client: ApiClient,
  fsProvider: OpenChoreoFileSystemProvider,
  opts: {
    namespace: string;
    project: string;
    component: string;
    environment: string;
    releaseName: string;
    action?: string;
    /** Owner of the component or source binding, when a GitOps tool manages it. */
    owner?: GitOpsOwner;
    /** Release line (OpenChoreo 1.4); main when unset. */
    releaseLine?: string;
  },
): Promise<void> {
  const { namespace: ns, project, component, environment, releaseName, releaseLine } = opts;
  const newName = newBindingName(component, environment, releaseLine);

  // Check if a binding already exists for this component, line and environment
  const { data } = await client.GET(
    '/api/v1/namespaces/{namespaceName}/releasebindings',
    { params: { path: { namespaceName: ns }, query: { component } } },
  );
  const existing = (data?.items ?? []).find(
    (b) => (b as { spec?: { environment?: string } }).spec?.environment === environment && onLine(b, releaseLine),
  );

  const desired: Record<string, unknown> = existing
    ? {
        apiVersion: 'openchoreo.dev/v1alpha1',
        kind: 'ReleaseBinding',
        ...(existing as Record<string, unknown>),
        spec: { ...((existing as { spec?: object }).spec ?? {}), releaseName },
      }
    : {
        apiVersion: 'openchoreo.dev/v1alpha1',
        kind: 'ReleaseBinding',
        metadata: { name: newName, namespace: ns },
        spec: { owner: lineOwner(project, component, releaseLine), environment, releaseName },
      };
  const decision = await confirmApiWrite(
    {
      kind: 'ReleaseBinding',
      name: (existing?.metadata?.name as string) ?? newName,
      owner: gitopsOwner(existing?.metadata as Parameters<typeof gitopsOwner>[0]) ?? opts.owner,
      isNew: !existing,
    },
    opts.action ?? 'Deploy',
    !!activeRepoIndex?.hasRepository,
  );
  if (decision === 'cancel') return;
  if (decision === 'repository' && activeRepoIndex) {
    const before = existing
      ? { apiVersion: 'openchoreo.dev/v1alpha1', kind: 'ReleaseBinding', ...(existing as Record<string, unknown>) }
      : undefined;
    const file = await activeRepoIndex.writeResource(desired, before);
    if (file) {
      vscode.window.showInformationMessage(
        `${releaseName} → ${environment} is in ${vscode.workspace.asRelativePath(file)}. Review it, then commit and push for ${opts.owner?.tool ?? 'your GitOps tool'} to sync it.`,
      );
    }
    return;
  }

  if (existing) {
    // Open the existing binding with updated releaseName
    const existingName = (existing.metadata?.name as string) ?? '';
    // Open via the virtual filesystem — this fetches from API, but we want the modified version
    const uri = vscode.Uri.from({
      scheme: FS_SCHEME,
      authority: getResourceContextId(),
      path: `/namespaces/${ns}/release-binding/${existingName}.yaml`,
    });
    // The binding with the new releaseName, as a change to review: no status or server-set metadata.
    const yamlContent = stringify(cleanCrdForWriting(desired), { lineWidth: 0 });
    // Use setReadonlyContent (not setPendingContent) to avoid marking as new — Cmd+S will use PUT
    fsProvider.setReadonlyContent(uri, yamlContent);
    const doc = await vscode.workspace.openTextDocument(uri);
    if (doc.languageId !== 'yaml') {
      await vscode.languages.setTextDocumentLanguage(doc, 'yaml');
    }
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    // Mark as dirty by replacing content via edit
    const fullRange = new vscode.Range(
      new vscode.Position(0, 0),
      doc.lineAt(doc.lineCount - 1).range.end,
    );
    await editor.edit((eb) => {
      eb.replace(fullRange, yamlContent);
    });
  } else {
    // Create a new scaffold
    const scaffold = stringify({
      apiVersion: 'openchoreo.dev/v1alpha1',
      kind: 'ReleaseBinding',
      metadata: {
        name: newName,
        namespace: ns,
      },
      spec: {
        owner: lineOwner(project, component, releaseLine),
        environment,
        releaseName,
      },
    }, { lineWidth: 0 });
    openScaffold('ReleaseBinding', fsProvider, ns, project, scaffold);
  }
}

/** Open the repository file that declares a resource, with a hint about what to do there. */
async function revealInRepository(
  repoIndex: GitOpsRepoIndex | undefined,
  kind: string,
  name: string,
  namespace: string | undefined,
  hint: string,
): Promise<void> {
  const [entry] = repoIndex?.find(kind, name, namespace) ?? [];
  if (!entry) {
    vscode.window.showInformationMessage(`${kind} "${name}" isn't declared in the GitOps repository open in this window.`);
    return;
  }
  const editor = await vscode.window.showTextDocument(entry.uri, { preview: false });
  const start = new vscode.Position(entry.line, 0);
  editor.selection = new vscode.Selection(start, start);
  editor.revealRange(new vscode.Range(start, start), vscode.TextEditorRevealType.InCenter);
  vscode.window.showInformationMessage(hint);
}

/** The live resource, or undefined when it doesn't exist or can't be read. */
async function fetchLiveQuietly(
  apiClientManager: ApiClientManager,
  kind: string,
  name: string,
  namespace: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    return await fetchLive(apiClientManager, { kind, name, namespace: namespace || undefined });
  } catch {
    return undefined;
  }
}

/** A component's releases, newest first: those of one release line when `line` is given. */
async function listComponentReleases(
  client: ApiClient,
  namespace: string,
  component: string,
  line?: string,
): Promise<Array<{ name: string; created?: string }>> {
  const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/componentreleases', {
    params: { path: { namespaceName: namespace }, query: { component } },
  });
  return (data?.items ?? [])
    .filter((r) => line === undefined || onLine(r, line))
    .map((r) => ({ name: r.metadata?.name as string, created: r.metadata?.creationTimestamp as string | undefined }))
    .filter((r) => !!r.name)
    .sort((a, b) => Date.parse(b.created ?? '') - Date.parse(a.created ?? ''));
}
