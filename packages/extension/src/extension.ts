// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode';
import { spawn, type ChildProcess } from 'child_process';
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  CloseAction,
  ErrorAction,
} from 'vscode-languageclient/node';
import { OccConfigAuthProvider } from './auth/authProvider';
import { registerSessionPrompt } from './auth/sessionPrompt';
import { OccCliDetector } from './auth/occCliDetector';
import { LoginRunner } from './auth/loginRunner';
import { setVersionGate } from './kinds/registry';
import { registerResourceCodeLens, ResourceCodeLensProvider } from './editor/resourceCodeLens';
import { registerReportIssue } from './commands/reportIssue';
import { ApiClientManager } from './api/apiClient';
import { ResourceExplorerProvider } from './treeView/resourceExplorer';
import { InfrastructureExplorerProvider } from './treeView/infrastructureExplorer';
import { StatusBarManager } from './statusBar/statusBar';
import { CapabilityService } from './services/capabilityService';
import { DeleteService } from './services/deleteService';
import { registerCommands, resolveNode } from './commands/commands';
import { registerDevLoopCommands } from './commands/devLoopCommands';
import { registerDebugAgainstEnv } from './devloop/debugAgainstEnv';
import { registerNamespaceSelector } from './commands/namespaceSelector';
import { initLogger, log } from './logging/logger';
import { ClusterExplorerProvider } from './treeView/clusterExplorer';
import { SidebarViewProvider } from './webview/sidebarViewProvider';
import { registerMcpServers } from './mcp/mcpProvider';
import { getOccBinaryPath } from './cli/cliPath';
import { registerTerminalPath } from './cli/terminalPath';
import { registerLanguageModelTools } from './ai/tools';
import { ActivityFollower } from './notifications/activityFollower';
import { registerFormPreview } from './editor/formPreviewPanel';
import { registerUriHandler } from './integrations/uriHandler';
import { OpenChoreoWorkspaceSymbols } from './search/workspaceSymbols';
import { registerTerminalLinks } from './terminal/terminalLinks';
import { registerShellIntegration } from './terminal/shellCommands';
import { registerDocumentLinks } from './editor/documentLinks';
import { registerLanguageStatus } from './editor/languageStatus';
import { registerAuthenticationProvider } from './auth/vscodeAuthProvider';
import { registerOccTasks } from './tasks/occTasks';
import { registerDropAndPaste } from './editor/dropPaste';
import { OwnershipHierarchy } from './editor/ownership';
import { registerPortForward } from './devloop/portForward';
import { ObserverClient } from './observability/observerClient';
import { registerObservabilityPanels } from './observability/panels';
import { IncidentWatch } from './observability/incidentWatch';
import { registerTraceLinks } from './observability/traceLinks';
import { scheduleDeployCheck } from './observability/deployCheck';
import { RightSizingActions } from './observability/rightSizing';
import { registerRunbooks } from './notebooks/runbook';
import { registerVisualEditors } from './editor/visualEditors';
import { registerChatHandoffs } from './ai/chatHandoffs';
import { registerOtherAgentsGuide } from './ai/otherAgents';
import { setExtensionUri } from './treeView/shared';
import { registerGitOps } from './gitops';
import { ComponentSourceService } from './workspace/componentSources';
import { ComponentLinkService } from './workspace/componentLinks';
import { registerLinkedComponentCommands } from './workspace/linkedComponentCommands';
import { BuildFollower } from './workspace/builds';
import { registerCloneSource } from './workspace/cloneSource';
import { ComponentService } from './services/componentService';
import { WorkflowRunService } from './services/workflowRunService';
import { ReleaseBindingService } from './services/releaseBindingService';
import { LogOutputService } from './services/logOutputService';
import { ServerInfoService } from './services/serverInfoService';
import { getResourceContextId, resourceContextId, setResourceContextId } from './services/resourceContext';
import { AutomaticSuggestions } from './services/celSuggestions';
import { DefinitionUnderlines } from './services/definitionUnderlines';
import { RenderingValidationController } from './services/renderValidation';
import { LanguageServerValidation } from './services/languageServerValidation';
import { pushResourceNames, pushResourceSchemas } from './services/languageServerFeed';
import {
  OpenChoreoFileSystemProvider,
  FS_SCHEME,
} from './filesystem/fileSystemProvider';

import { checkOccLsp, OccLanguageServer, terminateServerProcess, type BackendPreference, type ManagedLanguageClient } from './services/occLanguageServer';
import { createBundledLanguageClient } from './services/bundledLanguageServer';

let languageServer: OccLanguageServer | undefined;
let languageStatusUpdate: (() => void) | undefined;

export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  // Initialize output channel logger
  initLogger();

  // Set extension URI for custom icon resolution
  setExtensionUri(context.extensionUri);

  // Initialize authentication provider (reads occ CLI session)
  const authProvider = new OccConfigAuthProvider(context);
  registerSessionPrompt(authProvider);
  context.subscriptions.push(authProvider);
  setResourceContextId(resourceContextId(authProvider.getContextInfo()));

  // All spawn-occ call sites resolve the binary through this thunk so a
  // download completing mid-session takes effect on the next invocation.
  const resolveOccBinary = (): string => getOccBinaryPath(context);

  // Detect whether the occ CLI is installed (drives the "no-cli" sidebar state)
  const occCliDetector = new OccCliDetector(resolveOccBinary);

  // Programmatic `occ login` runner — replaces the old terminal-based login
  const loginRunner = new LoginRunner(resolveOccBinary);
  context.subscriptions.push(loginRunner);

  // Initialize typed API client manager
  const apiClientManager = new ApiClientManager(authProvider);

  // Track the connected control plane's version for version-gated features
  const serverInfo = new ServerInfoService(authProvider, apiClientManager);
  context.subscriptions.push(serverInfo);

  // Tree views hide kinds the connected control plane doesn't serve yet.
  setVersionGate((major, minor) => serverInfo.supports(major, minor, true));

  // Initialize status bar
  const statusBar = new StatusBarManager(authProvider, occCliDetector, loginRunner, serverInfo);
  context.subscriptions.push(statusBar);

  // Initialize RBAC capability service
  const capabilityService = new CapabilityService(authProvider, apiClientManager);

  // Initialize delete service
  const deleteService = new DeleteService(apiClientManager);

  // Initialize new feature services
  const componentService = new ComponentService(apiClientManager);
  const workflowRunService = new WorkflowRunService(apiClientManager);
  const releaseBindingService = new ReleaseBindingService(apiClientManager);
  const logOutputService = new LogOutputService();
  context.subscriptions.push(logOutputService);

  // Initialize data providers (used by the sidebar webview)
  const resourceExplorer = new ResourceExplorerProvider(
    authProvider,
    apiClientManager,
    capabilityService,
    workflowRunService,
    releaseBindingService,
  );
  const infrastructureExplorer = new InfrastructureExplorerProvider(
    authProvider,
    apiClientManager,
    capabilityService,
  );
  const clusterExplorer = new ClusterExplorerProvider(
    authProvider,
    apiClientManager,
    capabilityService,
  );

  // Initialize sidebar webview
  const sidebarProvider = new SidebarViewProvider(
    context.extensionUri,
    authProvider,
    resourceExplorer,
    infrastructureExplorer,
    clusterExplorer,
    occCliDetector,
    loginRunner,
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      SidebarViewProvider.viewType,
      sidebarProvider,
    ),
  );

  // Register cluster refresh command
  context.subscriptions.push(
    vscode.commands.registerCommand('openchoreo.refreshCluster', () => {
      clusterExplorer.refresh();
    }),
  );

  // Register virtual filesystem provider for resource editing
  // The OpenChoreo observer's metrics, traces, incidents, topology, cost, DORA and audit APIs (1.4)
  const observer = new ObserverClient(authProvider);

  // Builds and deployments started from the editor, followed to the end
  const activity = new ActivityFollower(apiClientManager, workflowRunService);
  context.subscriptions.push(
    activity,
    vscode.commands.registerCommand('openchoreo.followActivity', (resource: Record<string, unknown>) => activity.followSaved(resource)),
  );

  const fsProvider = new OpenChoreoFileSystemProvider(
    apiClientManager,
    (resource) => {
      resourceExplorer.refresh();
      infrastructureExplorer.refresh();
      clusterExplorer.refresh();
      activity.followSaved(resource);
    },
  );
  context.subscriptions.push(
    vscode.workspace.registerFileSystemProvider(FS_SCHEME, fsProvider, {
      isCaseSensitive: true,
      isReadonly: false,
    }),
  );

  // GitOps: index the workspace's GitOps repository, compare it with the
  // cluster, and guard API writes to resources a GitOps tool manages
  const repoIndex = registerGitOps(context, {
    authProvider,
    apiClientManager,
    fsProvider,
    resolveNode: (arg) => resolveNode(arg, sidebarProvider),
    resolveBinary: resolveOccBinary,
    onModeChange: () => sidebarProvider.refreshAll(),
    languageServerActive: () => languageServer?.backend() === 'occ',
  });

  // Register commands
  registerCommands(
    context,
    authProvider,
    resourceExplorer,
    infrastructureExplorer,
    apiClientManager,
    deleteService,
    capabilityService,
    fsProvider,
    componentService,
    workflowRunService,
    releaseBindingService,
    logOutputService,
    loginRunner,
    resolveOccBinary,
    occCliDetector,
    serverInfo,
    sidebarProvider,
    repoIndex,
  );

  // Link workspace folders to the components built from them
  const componentSources = new ComponentSourceService(authProvider, apiClientManager);
  const componentLinks = new ComponentLinkService(authProvider, componentSources);
  context.subscriptions.push(componentLinks);
  const buildFollower = new BuildFollower(componentLinks, apiClientManager, workflowRunService, activity);
  context.subscriptions.push(buildFollower);
  registerLinkedComponentCommands(context, componentLinks, buildFollower);
  registerCloneSource(context, {
    sources: componentSources,
    links: componentLinks,
    resolveNode: (arg) => resolveNode(arg, sidebarProvider),
  });
  void componentLinks.start();
  // occ in Run Task and tasks.json
  registerOccTasks(context, { repoIndex, links: componentLinks, resolveBinary: resolveOccBinary });

  const devLoopDeps = {
    authProvider,
    apiClientManager,
    serverInfo,
    logOutputService,
    resolveBinary: resolveOccBinary,
    resolveNode: (arg: unknown) => resolveNode(arg, sidebarProvider),
  };
  registerDevLoopCommands(context, devLoopDeps);
  registerDebugAgainstEnv(context, devLoopDeps);

  // Register namespace selector
  registerNamespaceSelector(context, authProvider, apiClientManager);

  const definitionUnderlines = new DefinitionUnderlines((uri, position) => languageServer?.hasDefinition(uri, position) ?? Promise.resolve(false));
  const automaticSuggestions = new AutomaticSuggestions(
    (uri, position) => languageServer?.hasCELCompletions(uri, position) ?? Promise.resolve(false),
    (uri, position) => languageServer?.hasReferenceCompletions(uri, position) ?? Promise.resolve(false),
  );
  context.subscriptions.push(definitionUnderlines, automaticSuggestions);
  // Features that need occ lsp (e.g. rendering validation) check this context key.
  let shownBackend: string | undefined | null = null;
  const showBackend = () => {
    const backend = languageServer?.backend();
    if (backend === shownBackend) return;
    shownBackend = backend;
    void vscode.commands.executeCommand('setContext', 'openchoreo.languageServer', backend);
  };
  /** The OpenChoreo version the bundled server's schemas follow: the setting, else the connected server's. */
  const openchoreoVersion = () => {
    const setting = vscode.workspace.getConfiguration('openchoreo').get<string>('schemaVersion', 'auto');
    return setting === 'auto' ? serverInfo.getVersion()?.raw : setting;
  };
  languageServer = new OccLanguageServer({
    changed: () => { definitionUnderlines.refresh(); automaticSuggestions.invalidate(); showBackend(); languageStatusUpdate?.(); },
    resolveBinary: resolveOccBinary,
    checkBinary: checkOccLsp,
    createClient: (binary, closed) => createLanguageClient(binary, closed, () => definitionUnderlines.refresh()),
    createBundledClient: (closed) => createBundledLanguageClient(context.extensionPath, closed, openchoreoVersion()),
    preference: () => vscode.workspace.getConfiguration('openchoreo').get<BackendPreference>('languageServer', 'auto'),
    log: (message) => log.info(message),
    navigationContext: () => ({contextId: getResourceContextId() || null, namespace: authProvider.getContextInfo()?.namespace ?? null}),
    refresh: async (client, current, generation) => {
      // Only occ lsp resolves definitions, so only it needs resource locations.
      const navigation = languageServer?.backend() === 'occ'
        ? {contextId: getResourceContextId() || null, namespace: authProvider.getContextInfo()?.namespace ?? null, generation}
        : undefined;
      if (languageServer?.backend() === 'bundled' && current() && client.isRunning()) {
        await client.sendNotification('openchoreo/setVersion', { version: openchoreoVersion() });
        // References are checked per document namespace: say which namespace the names are for, and what Git declares.
        await client.sendNotification('openchoreo/updateResourceScope', {
          namespace: authProvider.getContextInfo()?.namespace,
          repository: repoIndex.namesByNamespace(),
        });
      }
      await Promise.all([
        pushResourceNames(client, apiClientManager, authProvider, current, navigation, (ns) => repoIndex.namesByKind(ns), {
          // Only the bundled server reads component, project and resource details.
          details: languageServer?.backend() === 'bundled',
        }),
        pushResourceSchemas(client, apiClientManager, authProvider, current),
      ]);
    },
    report: (message) => { void vscode.window.showErrorMessage(message); },
  });
  let repoPushTimer: ReturnType<typeof setTimeout> | undefined;
  context.subscriptions.push(
    repoIndex.onDidChange(() => {
      if (repoPushTimer) clearTimeout(repoPushTimer);
      repoPushTimer = setTimeout(() => void languageServer?.refresh(), 2000);
    }),
    { dispose: () => { if (repoPushTimer) clearTimeout(repoPushTimer); } },
    vscode.commands.registerCommand('openchoreo.restartLanguageServer', () => languageServer?.restart()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('openchoreo.languageServer')) void languageServer?.restart();
      else if (e.affectsConfiguration('openchoreo.schemaVersion')) void languageServer?.refresh();
    }),
    serverInfo.onDidChange(() => {
      void vscode.commands.executeCommand('setContext', 'openchoreo.releaseLines', serverInfo.supports(1, 4));
      void languageServer?.refresh();
      infrastructureExplorer.refresh();
      clusterExplorer.refresh();
    }),
    authProvider.onDidChangeSession(() => {
      void vscode.commands.executeCommand('setContext', 'openchoreo.loggedIn', !!authProvider.getSession());
      setResourceContextId(resourceContextId(authProvider.getContextInfo()));
      if (authProvider.getSession()) {
        // A login after a logout: the server was stopped, so start it again rather than refresh it.
        if (languageServer && !languageServer.isRunning()) void languageServer.restart();
        else void languageServer?.refresh();
      } else {
        void languageServer?.stop().catch(() => log.debug('Could not stop the language server after logout.'));
      }
    }),
  );
  registerReportIssue(context, async () => ({
    occ: (await occCliDetector.get()).version,
    controlPlane: serverInfo.getVersion()?.raw,
    languageServer: languageServer?.backend(),
    schemaVersion: vscode.workspace.getConfiguration('openchoreo').get<string>('schemaVersion'),
  }));
  void vscode.commands.executeCommand('setContext', 'openchoreo.loggedIn', !!authProvider.getSession());

  // CodeLens above resources: deployments, builds, readiness, URLs and the portal link.
  const codeLens = new ResourceCodeLensProvider(authProvider, apiClientManager, observer);
  registerResourceCodeLens(context, codeLens);
  context.subscriptions.push(
    resourceExplorer.onDidChangeTreeData(() => codeLens.refresh()),
    authProvider.onDidChangeSession(() => codeLens.refresh()),
  );

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const refreshNavigation = () => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { void languageServer?.refresh(); }, 75);
  };
  context.subscriptions.push(
    resourceExplorer.onDidChangeTreeData(refreshNavigation),
    infrastructureExplorer.onDidChangeTreeData(refreshNavigation),
    clusterExplorer.onDidChangeTreeData(refreshNavigation),
    { dispose: () => { if (refreshTimer) clearTimeout(refreshTimer); } },
  );
  context.subscriptions.push(new RenderingValidationController(() => languageServer, apiClientManager, authProvider));
  // Startup failures must not interrupt the explorer or authentication UI.
  void languageServer.start();

  // Resolve the security-enabled flag for the current control plane before
  // MCP registration so the first provideMcpServerDefinitions() call has a
  // populated cache (otherwise auth-disabled clusters can race and produce
  // an empty initial server list that some MCP hosts then never refresh).
  await authProvider.prewarm();
  void serverInfo.refresh();

  // Register OpenChoreo MCP servers for Copilot Chat
  registerMcpServers(context, authProvider, apiClientManager);

  // Let agents and skills run the extension-managed occ from integrated terminals
  registerTerminalPath(context);

  // Chat tools for what only the editor knows (validation, session, scaffolds)
  registerLanguageModelTools(context, {
    validate: (text) => languageServer ? languageServer.validate(text) : Promise.reject(new Error('Language server is not running.')),
    authProvider, serverInfo,
    gitops: { repoIndex, resolveBinary: resolveOccBinary },
    apiClientManager, observer,
  });

  // The portal form a type's openAPIV3Schema becomes
  registerFormPreview(context, (arg) => resolveNode(arg, sidebarProvider));

  // Observability panels, incidents, trace links, deploy health and right-sizing
  const currentNamespace = () => authProvider.getContextInfo()?.namespace;
  registerObservabilityPanels(context, { observer, apiClientManager, resolveNode: (arg) => resolveNode(arg, sidebarProvider), namespace: currentNamespace });
  registerTraceLinks(context, currentNamespace);
  const incidents = new IncidentWatch(observer, currentNamespace, () => !!authProvider.getSession() && serverInfo.supports(1, 4, true));
  resourceExplorer.incidentCount = (ns, project, component) => incidents.count(ns, project, component);
  const deployChecks = new Set<ReturnType<typeof setTimeout>>();
  activity.afterDeploy = (target, readyAt) => {
    const timer = scheduleDeployCheck(observer, target, readyAt);
    if (timer) deployChecks.add(timer);
  };
  // The version may already be known (read during login, before this listener existed): set the menus' flag now too.
  void vscode.commands.executeCommand('setContext', 'openchoreo.observer14', serverInfo.supports(1, 4));
  context.subscriptions.push(
    incidents,
    incidents.onDidChange(() => resourceExplorer.refresh()),
    authProvider.onDidChangeSession(() => (authProvider.getSession() ? incidents.start() : incidents.stop())),
    serverInfo.onDidChange(() => {
      void vscode.commands.executeCommand('setContext', 'openchoreo.observer14', serverInfo.supports(1, 4));
      if (authProvider.getSession()) incidents.start();
    }),
    { dispose: () => deployChecks.forEach(clearTimeout) },
    vscode.languages.registerCodeActionsProvider({ language: 'yaml' }, new RightSizingActions(observer, currentNamespace), { providedCodeActionKinds: RightSizingActions.kinds }),
  );
  if (authProvider.getSession()) incidents.start();

  // Runbooks (.ocnb notebooks with occ and API cells) and the visual editors
  registerRunbooks(context, {
    resolveBinary: resolveOccBinary,
    apiClientManager,
    vars: () => {
      const info = authProvider.getContextInfo();
      return { namespace: info?.namespace, project: info?.project || undefined };
    },
  });
  registerVisualEditors(context, { apiClientManager, repoIndex, namespace: currentNamespace });

  // Links into the editor (portal, chat, teammates), and Copy Link
  registerUriHandler(context, (arg) => resolveNode(arg, sidebarProvider));
  // OpenChoreo as a VS Code account
  registerAuthenticationProvider(context, authProvider);
  // Ctrl+T over cluster and repository resources
  const workspaceSymbols = new OpenChoreoWorkspaceSymbols(apiClientManager, authProvider, repoIndex);
  context.subscriptions.push(workspaceSymbols, vscode.languages.registerWorkspaceSymbolProvider(workspaceSymbols));
  // Resource names in terminal output, and occ/kubectl commands run in the terminal
  registerTerminalLinks(context, authProvider);
  registerShellIntegration(context, {
    activity, apiClientManager, authProvider,
    refresh: () => { resourceExplorer.refresh(); infrastructureExplorer.refresh(); clusterExplorer.refresh(); },
  });
  // Scaffolds from a dropped source folder; a pasted docker run or Deployment as a Workload
  registerDropAndPaste(context, () => {
    const info = authProvider.getContextInfo();
    return { namespace: info?.namespace || 'default', project: info?.project || 'default' };
  });
  // Who uses what (Show Call Hierarchy)
  context.subscriptions.push(vscode.languages.registerCallHierarchyProvider({ language: 'yaml' }, new OwnershipHierarchy(apiClientManager, authProvider, repoIndex)));
  // Open Locally: kubectl port-forward to a binding's Service
  registerPortForward(context, {
    resolveNode: (arg) => resolveNode(arg, sidebarProvider),
    tree: (ns, binding) => releaseBindingService.getK8sResourceTree(ns, binding),
    bindings: async (ns, component) => {
      const client = await apiClientManager.getClient();
      if (!client) return [];
      const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/releasebindings', { params: { path: { namespaceName: ns }, query: { component } } });
      return (data?.items ?? []).flatMap((b) => {
        const name = b.metadata?.name;
        const environment = (b as { spec?: { environment?: string } }).spec?.environment;
        return name && environment ? [{ name, environment }] : [];
      });
    },
  });
  // Links in OpenChoreo YAML, and the version/server status item
  registerDocumentLinks(context);
  const updateLanguageStatus = registerLanguageStatus(context, () => {
    const info = authProvider.getContextInfo();
    return {
      version: vscode.workspace.getConfiguration('openchoreo').get<string>('schemaVersion', 'auto') === 'auto'
        ? serverInfo.getVersion()?.raw
        : vscode.workspace.getConfiguration('openchoreo').get<string>('schemaVersion'),
      setting: vscode.workspace.getConfiguration('openchoreo').get<string>('schemaVersion', 'auto'),
      backend: languageServer?.backend(),
      context: info?.contextName,
      namespace: info?.namespace,
    };
  });
  context.subscriptions.push(serverInfo.onDidChange(updateLanguageStatus), authProvider.onDidChangeSession(updateLanguageStatus));
  languageStatusUpdate = updateLanguageStatus;

  // Troubleshoot and fix-it hand-offs from the tree and the editor to chat
  registerChatHandoffs(context, (arg) => resolveNode(arg, sidebarProvider));
  registerOtherAgentsGuide(context);

  // Periodic token pre-refresh — ensures tokens stay fresh for MCP and API calls.
  // getToken() checks expiry and refreshes if needed, writing back to occ config.
  // The config file watcher detects the change and fires onDidChangeSession,
  // which re-registers MCP with the fresh token.
  const tokenRefreshInterval = setInterval(async () => {
    try {
      await authProvider.getToken();
    } catch {
      // Non-fatal
    }
  }, 4 * 60 * 1000); // Every 4 minutes (tokens expire with 60s buffer)
  context.subscriptions.push({ dispose: () => clearInterval(tokenRefreshInterval) });

  // Auto-refresh resource trees (useful for live workflow run status updates)
  const config = vscode.workspace.getConfiguration('openchoreo');
  if (config.get<boolean>('autoRefresh', false)) {
    const interval = (config.get<number>('autoRefreshInterval', 30)) * 1000;
    const autoRefreshTimer = setInterval(() => {
      resourceExplorer.refresh();
    }, interval);
    context.subscriptions.push({ dispose: () => clearInterval(autoRefreshTimer) });
  }

  // First-run nudge to download the occ CLI if it isn't present anywhere on
  // PATH. One-shot per profile (the NotConnectedView keeps a persistent
  // "Download for me" button so a dismissed prompt isn't a dead end).
  const CLI_PROMPT_KEY = 'cliDownloadPromptShown';
  void (async () => {
    if (context.globalState.get<boolean>(CLI_PROMPT_KEY)) return;
    const info = await occCliDetector.get();
    if (info.installed) return;
    await context.globalState.update(CLI_PROMPT_KEY, true);

    const DOWNLOAD = 'Download (~14 MB)';
    const MANUAL = 'Install Manually';
    const choice = await vscode.window.showInformationMessage(
      'OpenChoreo CLI (occ) is not installed. Download it now to log in to your cluster?',
      DOWNLOAD,
      MANUAL,
    );
    if (choice === DOWNLOAD) {
      void vscode.commands.executeCommand('openchoreo.downloadCli');
    } else if (choice === MANUAL) {
      void vscode.env.openExternal(
        vscode.Uri.parse('https://openchoreo.dev/docs/developer-guide/cli-installation/'),
      );
    }
  })();

  // Watch for occ config changes
  authProvider.startWatching();
}

export async function deactivate(): Promise<void> {
  await languageServer?.dispose();
  languageServer = undefined;
}

function createLanguageClient(binary: string, onClosed: () => void, onDiagnostics: () => void): ManagedLanguageClient {
  let process: ChildProcess | undefined;
  const definitionDebug = vscode.workspace.getConfiguration('openchoreo').get<boolean>('definitionDebug', false);
  log.info(`Language server executable: ${binary}`);
  // The Language Client invokes this factory. Keep the child handle so failed
  // protocol shutdown cannot leave a server behind during restart.
  const serverOptions: ServerOptions = async () => {
    process = spawn(binary, ['lsp', '--stdio', ...(definitionDebug ? ['--log-level', 'debug'] : [])], { stdio: 'pipe', windowsHide: true });
    return process;
  };
  const validation = new LanguageServerValidation((method, params) => client.isRunning() ? client.sendNotification(method, params) : Promise.reject(new Error('Language server stopped.')));
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.yaml');
  const clientOptions: LanguageClientOptions = {
    initializationOptions: { clusterReferenceFeeds: true },
    documentSelector: [
      { scheme: 'file', language: 'yaml' },
      { scheme: 'untitled', language: 'yaml' },
      { scheme: FS_SCHEME },
    ],
    synchronize: { fileEvents: watcher },
    middleware: {
      provideDefinition: async (document, position, token, next) => {
        if (definitionDebug) log.debug(`definition request ${document.uri.toString()} scheme=${document.uri.scheme} position=${position.line}:${position.character}`);
        const result = await next(document, position, token);
        if (definitionDebug) log.debug(`definition result ${JSON.stringify(result)}`);
        return result;
      },
      handleDiagnostics: (uri, diagnostics, next) => {
        const consumed = validation.accept(uri.toString(), diagnostics.map(d => ({
          message: d.message, severity: d.severity + 1,
          range: { start: { line: d.range.start.line, character: d.range.start.character } },
        })));
        if (!consumed) { next(uri, diagnostics); onDiagnostics(); }
      },
    },
    errorHandler: {
      error: () => ({ action: ErrorAction.Shutdown }),
      closed: () => { validation.dispose(); onClosed(); return { action: CloseAction.DoNotRestart }; },
    },
  };
  const client = new LanguageClient('openchoreoLanguageServer', 'OpenChoreo Language Server', serverOptions, clientOptions);
  return {
    hasReferenceCompletions: async (uri, position) => {
      if (!client.isRunning()) return false;
      const result = await client.sendRequest<{items?: Array<{data?: {openchoreoResourceReference?: boolean}}>} | Array<{data?: {openchoreoResourceReference?: boolean}}> | null>('textDocument/completion', {
        textDocument: {uri}, position, context: {triggerKind: 1},
      });
      const items = Array.isArray(result) ? result : result?.items;
      return !!items?.some(item => item.data?.openchoreoResourceReference === true);
    },
    hasCELCompletions: async (uri, position) => {
      if (!client.isRunning()) return false;
      const result = await client.sendRequest<{ items?: Array<{ data?: { openchoreoCelMember?: boolean } }> } | Array<{ data?: { openchoreoCelMember?: boolean } }> | null>('textDocument/completion', {
        textDocument: { uri }, position, context: { triggerKind: 2, triggerCharacter: '.' },
      });
      const items = Array.isArray(result) ? result : result?.items;
      return !!items?.some(item => item.data?.openchoreoCelMember === true);
    },
    executeCommand: async (command, args) => {
      if (!client.isRunning()) throw new Error('The Language Server stopped. Restart it and retry validation.');
      if (!client.initializeResult?.capabilities.executeCommandProvider?.commands.includes(command)) {
        throw new Error('This occ does not support the requested rendering validation. Upgrade occ and restart the Language Server.');
      }
      const scoped = args.some(value => !!value && typeof value === 'object' && 'projectName' in value);
      const capabilities = client.initializeResult?.capabilities.experimental as { projectRenderingValidation?: boolean } | undefined;
      if (scoped && !capabilities?.projectRenderingValidation) {
        throw new Error('This occ cannot limit validation to the current project. Upgrade occ and restart the Language Server.');
      }
      return client.sendRequest('workspace/executeCommand', { command, arguments: args });
    },
    hasDefinition: async (uri, position) => {
      if (!client.isRunning()) return false;
      const result = await client.sendRequest<unknown>('textDocument/definition', { textDocument: { uri }, position });
      return Array.isArray(result) ? result.length > 0 : !!result && typeof result === 'object' && 'uri' in result;
    },
    validate: (text) => validation.validate(text),
    start: async () => {
      await client.start();
      const capabilities = client.initializeResult?.capabilities.experimental as { celMemberCompletion?: boolean } | undefined;
      if (!capabilities?.celMemberCompletion) {
        log.info('The running occ does not advertise CEL member completion. Verify openchoreo.cliPath and restart the Language Server.');
        void vscode.window.showWarningMessage('The running occ does not advertise CEL member suggestions. Set openchoreo.cliPath to the rebuilt occ, then run OpenChoreo: Restart Language Server.');
      }
    },
    stop: async () => {
      try { await client.stop(); }
      catch { log.debug('Graceful LSP shutdown failed; terminating its child process.'); }
      finally { await terminateServerProcess(process); }
    },
    dispose: async () => {
      try { await client.dispose(); }
      finally { validation.dispose(); watcher.dispose(); await terminateServerProcess(process); }
    },
    isRunning: () => client.isRunning(),
    sendNotification: (method, params) => client.sendNotification(method, params),
  };
}
