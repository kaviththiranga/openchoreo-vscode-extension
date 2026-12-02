# OpenChoreo for VS Code

Community-maintained by Kavith Lokuhewage, an OpenChoreo contributor. Learn about OpenChoreo at <https://openchoreo.dev>.

IDE-native tooling for the [OpenChoreo](https://openchoreo.dev) developer platform — resource management, CRD editing with intelligent completions, and AI: OpenChoreo MCP servers registered from your login, the official OpenChoreo agent skills, custom agents and chat tools for Copilot, and one-click troubleshooting and fixes (see [Copilot Chat Integration](#copilot-chat-integration)).

![The OpenChoreo sidebar: a project, its components and the environments each one runs in](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/gifs/explorer-tour.gif)

**[▶ Every feature in six minutes](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/openchoreo-for-vs-code-tour.mp4)** · [The 90-second highlights](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/openchoreo-for-vs-code-reel.mp4) · [Each feature in a short video](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/README.md)

## Prerequisites

- **VSCode** 1.85+ (1.99+ recommended for MCP/Copilot features)
- **occ CLI** logged in — the extension reads authentication from the occ CLI config. If `occ` isn't installed, the extension offers to download a verified copy (v1.3.3) on first run (macOS and Linux; on Windows, install it manually)
- **OpenChoreo 1.3** recommended. Core features work against 1.1 and 1.2; features marked *1.3+* need a 1.3 control plane, and 1.4 milestones are supported with their release lines and endpoints (see [OpenChoreo version support](#openchoreo-version-support))

### Getting Started

1. Install the [occ CLI](https://openchoreo.dev/docs/getting-started/install-cli)
2. Log in to your OpenChoreo cluster:
   ```bash
   occ login
   ```
3. Install this extension
4. The OpenChoreo icon appears in the activity bar — click to open

The extension automatically detects your occ CLI session and connects to the configured control plane.

New to it? **Help > Welcome > Get Started with OpenChoreo** walks you from installing occ and logging in to your first component, deploys and AI agents.

## Authentication & Security

The extension integrates directly with the **occ CLI** for authentication — it does not implement its own login flow or store tokens separately.

### How It Works

1. **Login** — handled entirely by the occ CLI (`occ login`). The CLI performs a PKCE/browser-based OAuth flow and writes tokens to `~/.openchoreo/config`
2. **Token reading** — the extension reads JWT access tokens and refresh tokens directly from the occ CLI config file. No separate token storage.
3. **Token refresh** — when the access token expires (checked via the JWT `exp` claim with a 60-second buffer), the extension automatically refreshes it:
   - Fetches OAuth metadata from `{controlPlaneUrl}/.well-known/oauth-protected-resource` (RFC 9728)
   - Discovers the token endpoint via `{authServer}/.well-known/openid-configuration` (RFC 8414)
   - Exchanges the refresh token for a new access token
   - **Writes the new tokens back to `~/.openchoreo/config`** — keeping CLI and extension in sync
4. **Periodic refresh** — a background timer checks token freshness every 4 minutes to ensure tokens stay valid for MCP and API calls
5. **Config file watching** — the extension polls `~/.openchoreo/config` every 5 seconds for changes. When the CLI updates tokens (e.g., after `occ login`), the extension auto-detects the change

### OpenChoreo Account

The occ login also shows as an **OpenChoreo** account in VS Code's Accounts menu (sign out there), and other extensions can ask for it with `vscode.authentication.getSession('openchoreo', [])`. The occ config stays the source of truth. When you log in again after logging out, the language server starts again by itself.

### Shared Token State

The extension and occ CLI share the same config file (`~/.openchoreo/config`). This means:

- Both always agree on the current token, namespace, and context
- Switching namespace in the extension updates the CLI config (and vice versa)
- Token refreshes by either the extension or CLI are visible to both
- The config file uses `0600` permissions (owner read-write only)

### MCP Authentication

Every OpenChoreo MCP server the extension registers receives the current Bearer token via HTTP headers. The token is refreshed automatically via the periodic refresh timer and session change events — ensuring MCP requests always use a valid token.

For clusters installed with **authentication disabled**, the extension registers the servers without an `Authorization` header and adds `?filterByAuthz=false` to control-plane URLs so the platform's per-user tool filter doesn't hide the catalog. The OpenChoreo control plane still enforces its own authorization independently.

### Enabling the MCP Servers in Copilot Chat

VS Code does **not** auto-start newly-registered MCP servers — this is a security feature of the MCP API, not something the extension can override. After the OpenChoreo extension activates:

1. Open the Command Palette → **MCP: List Servers**.
2. Find **openchoreo-cp** (and **openchoreo-obs**, **openchoreo-sre**, **openchoreo-pe** if registered) in the list.
3. Click **Start** (you only need to do this once per machine).
4. Open Copilot Chat → tools picker — the OpenChoreo tools are now available.

If the servers don't appear in the list at all, check that you are logged in via `occ login` and that the OpenChoreo Output panel shows a line like `MCP servers providing: openchoreo-cp=<url>`.

### Security Notes

- Tokens are stored in **plain text** in the occ CLI config file (same model as kubectl/kubeconfig)
- The extension does not implement its own OAuth flow — it delegates to the occ CLI
- No tokens are stored in VSCode settings, extension storage, or keychain
- All API communication uses the control plane URL from the occ CLI config

## Features

### Sidebar Explorer

A unified webview sidebar replaces the traditional tree views, providing a richer experience:

**Context Header** — shows the current context and namespace as clickable chips with custom icons. Click to switch context or select a namespace.

**Projects** — Projects, Components, Deployment Pipelines, Workflow Runs, Releases, Release Bindings, Workloads, Resources (with their releases and bindings) and, on 1.3+, Project Bindings (each project's per-environment deployment of its project type)

**Namespace Resources** — Environments, Data Planes, Workflow Planes, Observability Planes, Component Types, Resource Types, Project Types (1.3+), Workflows, Traits, Secret References, RBAC Roles & Bindings

**Cluster Resources** — Cluster-scoped variants of infrastructure resources (including Cluster Resource Types and Cluster Project Types) and Cluster RBAC. Kinds the connected control plane doesn't serve yet show a "Requires OpenChoreo 1.3+" hint instead of an empty list

Each section has a title bar with **create (+)**, **refresh**, and **collapse all** buttons.

![A component deployed to development, staging and production, under its project](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/explorer-tour.png)

▶ [Tour the sidebar](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/explorer-tour.mp4) · [Switch namespaces](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/switch-namespace.mp4)

**Selection & Keyboard Navigation** — click to select and activate a node. Use arrow keys to navigate (Up/Down to move, Left/Right to collapse/expand, Enter to open, Space to toggle). Selection persists across view switches.

**Indent Guides** — vertical guide lines appear on hover at each depth level, with the selected node's guide rendered at full opacity for clarity.

**Progress Indicators** — section-level loading shows a native-style horizontal progress bar under the section header.

**Custom Icons** — resource types use Backstage Material UI icons via a custom WOFF2 icon font (`openchoreo-icons`), ensuring consistent visuals between the VS Code extension and the Backstage portal. Icons inherit the theme foreground color automatically.

Resources with a `deletionTimestamp` (being deleted) are shown with a `(deleting)` label and opened as read-only.

### Resource Editing

Click any resource in the tree to open it as a YAML file. The extension uses a virtual filesystem (`openchoreo://`) that maps directly to the OpenChoreo API:

- **Open** — fetches the resource via GET and displays as clean YAML
- **Edit** — make changes in the editor, file becomes dirty (dot in tab)
- **Save (Cmd+S)** — pushes changes to the cluster via PUT with optimistic concurrency
- **Last write wins** — the OpenChoreo API applies a save to the resource as it is now (no optimistic concurrency), so reopen a resource that someone else may have changed since you opened it
- **Read-only resources** — Workflow Runs, Component Releases and Project Releases open as read-only (run history and immutable snapshots)

![A live Component opened from the sidebar, edited and saved back to the cluster](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/edit-and-save.png)

▶ [Edit and save](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/edit-and-save.mp4) · [Delete safely](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/delete-resource.mp4)

### Resource Creation

Click the **+** button on a tree category or project to create a new resource from a scaffold template:

- The scaffold opens as a dirty virtual file pre-filled with namespace and project context
- Edit the template, then **Cmd+S** to create the resource on the cluster (uses POST)
- After successful creation, the tab reopens pointing to the actual resource

![A new component created from the scaffold appears in the sidebar](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/create-resource.png)

▶ [Create a component](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/create-resource.mp4)

Available scaffolds: Project, Component, ComponentType, ProjectType, Trait, Environment, DataPlane, WorkflowPlane, ObservabilityPlane, Workflow, Workload, DeploymentPipeline, SecretReference, AuthzRole, AuthzRoleBinding, ClusterComponentType, ClusterProjectType, ClusterWorkflow, ClusterTrait, ClusterDataPlane, ClusterWorkflowPlane, ClusterObservabilityPlane, ClusterAuthzRole, ClusterAuthzRoleBinding

The Project scaffold includes the `spec.type` project type reference that OpenChoreo 1.3 requires (`ClusterProjectType` `default`), and leaves it out for older control planes.

### Scaffold from Your Source Code

**OpenChoreo: Scaffold Component from this Project** inspects the open folder (Node, Go, JVM, Python, Dockerfile), proposes a Component and Workload, previews both as `component.yaml` and `workload.yaml`, and writes them to `.openchoreo/component.yaml` and `.openchoreo/workload.yaml` (and offers to commit them). The Component references a `ClusterComponentType` such as `deployment/service` and builds with a `ClusterWorkflow`, with the repository URL, branch and app path taken from the folder's git remote.

![Scaffold Component from this Project: the detected Flask service previewed as component.yaml and workload.yaml](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/scaffold-from-source.png)

▶ [From source to manifests](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/scaffold-from-source.mp4)

**Drop and paste**:

- Drop a source folder (or a file in it) from the Explorer into a YAML editor (hold Shift while dropping): Component and Workload documents for it, from the same detection
- Paste a `docker run …` command, or a Kubernetes Deployment, StatefulSet, Job or Pod, as an OpenChoreo **Workload** (**Paste As…** → *Paste as OpenChoreo Workload*): image, environment variables, ports as endpoints, command and arguments

![A docker run command pasted as an OpenChoreo Workload](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/paste-as-workload.png)

▶ [Paste as Workload](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/paste-as-workload.mp4)

### Create Namespace

The namespace selector includes a **"Create New Namespace..."** option at the bottom. Enter a name, and it creates the namespace via the API and switches to it automatically.

### Create Context

The context switcher includes a **"Create New Context..."** option. Enter a context name and control plane URL, then authenticate via `occ login` in a terminal that opens automatically.

### Workflow Run Observability

Expand any Workflow Run in the tree to see its step-by-step execution status:

- **Colored status icons** — green check (Succeeded), red X (Failed), spinning sync (Running), clock (Pending), skip (Skipped), warning (Error)
- **Step timing** — each step shows its phase and duration (e.g., `Succeeded (2m30s)`)
- **View Logs** — right-click a Workflow Run → "View Logs" to stream all logs into an Output channel. Logs auto-refresh every 3 seconds while the channel is open
- **View Events** — right-click a Workflow Run → "View Events" to see all Kubernetes events with auto-refresh
- **View Step Logs** — right-click an individual step → "View Step Logs" to stream logs for that specific step only
- **View Step Events** — right-click an individual step → "View Step Events" to see events for that step only
- **Empty state feedback** — if no logs/events are available yet, a message is shown immediately (e.g., "No logs available yet") instead of a blank channel
- **Auto-stop** — streaming stops automatically after ~30s of no new data or ~9s of consecutive fetch errors

Enable `openchoreo.autoRefresh` in settings to automatically poll running workflow run status.

![A running build: each step with its status and duration, and its logs streaming into the Output panel](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/gifs/build-logs.gif)

▶ [Trigger a build](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/trigger-build.mp4) · [Live build logs](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/build-logs.mp4) · [Find the failing step](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/failed-build.mp4)

### Deployed Resource Tree

Expand any Release Binding in the tree to see the Kubernetes resources deployed by that release:

- **Hierarchical view** — shows the full resource hierarchy (e.g., Deployment → ReplicaSet → Pod)
- **Health indicators** — colored icons for Healthy (green), Degraded (yellow), Progressing (blue), Missing (red)
- **View Definition** — click any K8s resource to view its full YAML definition (read-only)
- **Pod Logs** — right-click a Pod → "View Pod Logs" to stream container output with auto-refresh
- **Resource Events** — right-click any deployed resource → "View Events" to see Kubernetes events with auto-refresh

![The Kubernetes resources behind the production environment, all healthy](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/deployed-resources.png)

- **Show Rendered Resources** — right-click an environment to open what its binding rendered, as on the data plane (no status or server-set fields)
- **Compare Rendered Resources With…** — diff what two environments of a component rendered, e.g. staging and production

▶ [See what's running](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/deployed-resources.mp4) · [Run a scheduled task now](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/run-now.mp4)

### Inner Loop (OpenChoreo 1.3+)

Work against a real environment without leaving the editor:

- **Run Locally Against Environment** — right-click a `workload.yaml` (or a `.openchoreo` folder) in the Explorer, or run it from the Command Palette. Pick an environment, then either open a shell whose environment variables point at local tunnels to that environment's real dependencies (run your app from it), or keep the tunnels open and print the resolved variables to copy into a debugger launch configuration. Uses `occ remote`; dependency secrets stay in the session and are never printed unless you ask
- **Debug Against Environment** — right-click a `workload.yaml` (or pick it from the linked component's actions), choose an environment and one of your launch configurations: the extension opens `occ remote` tunnels in the background and starts the debugger with the resolved dependency variables in its `env`. Offer to save it so F5 does the same; any launch configuration can opt in with:

  ```jsonc
  "openchoreo": {
    "environment": "development",
    "workload": "${workspaceFolder}/workload.yaml",
    // optional: "namespace", "secrets": false (leave Secret/ConfigMap values unresolved),
    // "local": { "other-component": "127.0.0.1:9091" } for a dependency you also run locally
  }
  ```

  Tunnel bindings override the configuration's own `env` for the same names. Values reach only the debugged process; nothing is printed or written to disk. Tunnels close when the debug session ends (keep them with `openchoreo.localDev.keepTunnelsOpen`); open tunnels show in the status bar
- **Open Shell** — right-click a Component or one of its deployed environments → an interactive shell in a running pod (`occ component exec`)
- **View Runtime Logs** — right-click a Component or one of its environments → choose a window (15 minutes to 24 hours) and an optional text filter; logs are read from the environment's observability plane and shown in an Output channel with pod and level. Works wherever the environment's data plane has an observability plane with an observer
- **Follow Runtime Logs** — the same logs, live: the last five minutes first, then new lines as they arrive (the observer is asked for newer lines every few seconds; each line is written once). Also **Follow live** in View Runtime Logs' window picker. Stop from the status bar item or **Stop Following Runtime Logs**
- **Open Locally (Port Forward)** — right-click a component or one of its environments: the extension finds the Service its binding rendered on the data plane, runs `kubectl port-forward` to it, and opens the port through VS Code (so it also works in Remote and Codespaces). Stop from the status bar. Needs kubectl access to the data plane (`openchoreo.dataPlane.kubeContext` picks the context)
- **Run Now** — right-click a deployed environment of a scheduled-task (cronjob) component to start a one-off Job from its schedule

![Debug Against Environment: the debugger stops in local code with the environment's dependency URLs in its environment](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/gifs/debug-against-env.gif)

▶ [Debug against an environment](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/debug-against-env.mp4) · [Run locally](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/run-locally.mp4) · [Open a shell](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/open-shell.mp4) · [Runtime logs](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/runtime-logs.mp4)

### Terminal

- **Resource links**: `kind/name` in terminal output (`componentrelease/api-20261201-1`, `releasebinding.openchoreo.dev/api-dev configured`) opens the resource; a workflow run offers its logs
- **Commands you run count too**: after an `occ` or `kubectl` command that changes OpenChoreo resources, the sidebar refreshes. `occ apply -f`/`kubectl apply -f` of ReleaseBindings or WorkflowRuns, `occ component deploy` and `occ component workflow run` are followed like actions from the editor, with the same notifications. Needs terminal shell integration (VS Code 1.93+); turn off with `openchoreo.terminal.followCommands`

### Tasks

**Terminal → Run Task… → openchoreo** lists occ as tasks: **generate releases** and **promote to `<environment>`** in the GitOps repository (file-system mode; errors show in the Problems panel on the component's file), **build** and **deploy** for linked components, and **apply current file**. Use them in `tasks.json` too:

```json
{ "type": "openchoreo", "action": "promote", "environment": "staging", "project": "shop" }
```

### Links into VS Code

`vscode://KavithLokuhewage.openchoreo-unofficial/<action>?…` links open things in the editor, from the portal, a chat message or a teammate:

| Link | Opens |
|---|---|
| `/open?kind=Component&name=api&namespace=default` | the resource's YAML |
| `/logs?namespace=default&name=<run>` | a workflow run's logs |
| `/runtime-logs?namespace=default&project=shop&component=api` | the component's runtime logs, live |
| `/clone?namespace=default&project=shop&component=api` | Clone Source |

**Copy Link** (right-click in the sidebar) makes one, for the editor you use (`vscode://`, `cursor://`, …).

### Linked Components

Open the source of a component and the extension finds which OpenChoreo components it builds: it matches the folder's git remotes and its path in the repository against each component's repository URL and app path. The workflow marks those parameters with `x-openchoreo-component-parameter-repository-*` schema keys, the same ones auto-build and the Backstage portal use, so it works whatever the workflow calls them.

A status bar item with a link icon and the component name appears (the component the active file belongs to comes first). Click it to open the Component YAML, build the commit you're on, view runtime logs, open a shell, run its workload locally, or open the repository. Components without a build workflow (external CI or prebuilt images) have no repository to match.

![The status bar names the component the open repository builds, with its actions](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/linked-component.png)

▶ [Linked component](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/linked-component.mp4) · [Build this commit](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/build-this-commit.mp4) · [Build after a push](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/follow-after-push.mp4) · [Clone source](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/clone-source.mp4)

- **Clone Source** — right-click a Component with a build workflow to clone its repository at the branch it builds from; the clone opens with the app folder revealed
- **Build This Commit** — builds the commit checked out in a linked folder by setting the workflow's commit parameter (offers to push it first if the remote doesn't have it)
- **Follow the build after a push** — push a linked component's branch and, if the component has auto-build, the status bar follows the build started for that commit; failures offer the logs and **Troubleshoot with Copilot**. Without auto-build you're offered a build of the pushed commit. Turn off with `openchoreo.builds.followAfterPush`

### GitOps

If you manage OpenChoreo resources from a Git repository synced by Flux, Argo CD or a CI job, open that repository in the window:

- **Compare with Cluster** — right-click an OpenChoreo YAML file (or use the editor title button in a GitOps repository) to diff it with what the cluster runs. The cluster side leaves out status and server-set metadata and follows the file's key order, so only real differences show. The resource at the cursor is compared in multi-document files
- **Compare with Repository** — right-click a resource in the sidebar to diff it with the file that declares it
- **GitOps-managed resources** — resources that carry Flux (`kustomize.toolkit.fluxcd.io/*`, `helm.toolkit.fluxcd.io/*`) or Argo CD (`argocd.argoproj.io/*`) markers get a merge badge in the sidebar. Saving, applying, promoting, deploying or deleting one through the API asks first, because the next sync reverts the change. **Change in Repository** makes the change in the GitOps repository instead: it edits the document that declares the resource, keeping its comments and layout, or creates a file next to related resources, and saves it for you to review and commit (a file with unsaved edits of yours is left unsaved). The sidebar copy then shows the cluster again, which changes once the repository syncs
- Set `openchoreo.gitops.mode` to `all` when manifests are applied without such markers (by CI, for example), and turn off `openchoreo.gitops.allowDirectChanges` to allow changes only through the repository

![Compare with Cluster: only the real difference shows, without status or server defaults](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/compare-with-cluster.png)

▶ [Compare with Cluster](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/compare-with-cluster.mp4) · [Compare with Repository](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/compare-with-repository.mp4)

![A Flux-managed Component carries a merge badge; saving it asks first, and Change in Repository edits the declaring file instead](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/gifs/gitops-guard.gif)

▶ [Saves that respect GitOps](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/gitops-guard.mp4)

- **OpenChoreo GitOps view** (in the Explorer) — every resource the repository declares, by namespace and kind, marked as matching the cluster, differing, or not on the cluster yet, plus resources of the same kinds that exist only on the cluster. **Check Sync with Cluster** re-checks; the inline button compares one resource
- **Argo CD** in the GitOps view — the Argo CD Applications that deploy OpenChoreo resources, each with its sync status, health and revision (the tooltip adds the source, the last sync and a failed sync's message), and under each the OpenChoreo resources it manages with Argo CD's status for them. Repository entries that Argo CD sees out of sync say so. **Sync** asks Argo CD to sync an Application; **Open in Argo CD** opens it in the Argo CD UI. Applications are read with `kubectl` from the current context (`openchoreo.gitops.argocd.kubeContext` picks another), or through the Argo CD API when `openchoreo.gitops.argocd.server` is set (token: **OpenChoreo: Set Argo CD Token**, kept in VS Code's secret storage). Refreshes every 30 seconds while the view is open; turn it off with `openchoreo.gitops.argocd.enabled`

![The GitOps view with an Argo CD Application, synced and healthy, and the OpenChoreo resources it deploys](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/argocd-status.png)

▶ [Argo CD in the GitOps view](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/argocd-status.mp4)

- **Drift in the Explorer** — repository files whose resources differ from the cluster (`≠`), aren't on it yet (`+`), or that Argo CD sees out of sync (`A`) are marked in the file tree. Checks run in the background after login and when you edit (`openchoreo.gitops.explorerDecorations`)
- **Gutter diff against the cluster** — a second quick diff next to git's: the editor gutter shows what a GitOps file changes compared with the live resources, as you type. The Source Control view gets an **OpenChoreo Cluster** entry listing the files that differ (click one to compare). Turn off with `openchoreo.gitops.clusterQuickDiff`
- **Explain this Drift** — on a differing resource in the GitOps view, or in a Compare with Cluster diff: chat gets the repository-to-cluster diff and the resource's owner (Flux, Argo CD), and explains why they differ, which side to keep and how to reconcile
- **Generate Releases in Repository…** and **Promote in Repository…** — run `occ componentrelease generate` / `occ releasebinding generate` in file-system mode for all components, a project or one component, write the ComponentReleases or ReleaseBindings into the repository, then **Commit on a New Branch** and **Push and Open Pull Request** (through the GitHub Pull Requests extension when installed, else the host's compare page). Promotion takes each component's release from the previous environment in the pipeline, as the OpenChoreo bulk-promote workflow does
- **Go to Definition** on references — a Component's `componentType`, `traits` and `workflow`, `owner.projectName`/`componentName`, a binding's `environment` and `releaseName`, a Project's `deploymentPipelineRef` and type, pipeline environments, and plane references jump to the file that declares the target, or open it from the cluster. Reference validation also accepts resources declared in the repository that aren't synced yet

![The OpenChoreo GitOps view: each declared resource matches, differs, or is not on the cluster yet, plus cluster-only resources](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/gitops-sync-view.png)

▶ [Sync view](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/gitops-sync-view.mp4) · [Go to Definition](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/go-to-definition.mp4)

![Promote in Repository wrote the staging ReleaseBinding with occ and committed it on a new branch, ready for a pull request](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/gitops-promote.png)

▶ [Generate releases in Git](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/gitops-generate-releases.mp4) · [Promote with a pull request](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/gitops-promote.mp4)

A workspace folder counts as a GitOps repository when it declares OpenChoreo resources other than an app's own `workload.yaml` and `.openchoreo/` files.

### Release Lines (OpenChoreo 1.4)

A release line is a named series of releases of one component, next to its implicit `main` line (for example a `next` line built from another branch).

- When a component has more than `main`, its **Release Bindings** group by line, each with the pipeline's environments in order
- **Promote**, **Deploy Release…**, **Roll Back…** and **Deploy to Environment…** stay within the line: they pick from the line's releases and update the line's binding
- Releases show their line, and **New Release Line…** on a component opens a ReleaseLine scaffold for it

### Endpoints (OpenChoreo 1.4)

- **Endpoints** under a project list its Endpoints with their visibility and traffic split (e.g. `external · stable 90%, canary 10%`)
- Expand one to see the environments it is deployed to with the URL it resolved there; **Open URL** opens it
- **Endpoint Types** and **Cluster Endpoint Types** appear in the infrastructure views, with scaffolds
- In YAML, endpoint types get their own CEL context: `backends`, `visibility`, `gateway` and the endpoint's `metadata`, completed and checked

![Completing a backend's fields inside an EndpointType template](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/openchoreo-14-yaml.png)

▶ [OpenChoreo 1.4 YAML](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/openchoreo-14-yaml.mp4)

### Observability (OpenChoreo 1.4)

From the observability plane's observer, with your login. Right-click a component, an environment or a project:

- **Show Metrics** — CPU and memory against requests and limits, requests and errors, p50/p90/p99 latency and network, for 15 minutes to 7 days; refreshes every minute
- **Show Traces** — recent traces with duration and errors; pick one for its span waterfall (hover a span for its attributes). Trace IDs in log output (`trace_id=…`, `traceparent: 00-…`) are links to the trace
- **Show Runtime Topology** — who calls whom in the project, from real traffic, with request counts, error rates and p90 latency
- **Show Incidents** — incidents with their status; **Ask the SRE Agent** hands one to chat with what the `openchoreo-sre` and `openchoreo-obs` tools need, or follow its logs and metrics. Components with active incidents get a badge in the sidebar, and a new incident shows a message (`openchoreo.notifications.incidents`)
- **Show Cost** — CPU and memory cost per component and environment, efficiency, and right-sizing from the FinOps adapter. On a `cpu:` or `memory:` request or limit in a ReleaseBinding, a **Quick Fix** sets the recommended value and says what it saves
- **Show Delivery Insights (DORA)** — deployment frequency, lead time, change failure rate and time to restore, with their classification and trend
- **Who Changed This?** — the audit trail of a resource: who changed it, when, how, and whether it worked (sidebar, or the editor title of a live resource)
- **CodeLens** above ReleaseBindings: CPU and memory of the last 15 minutes and the cost per day (`openchoreo.codeLens.observability`)
- **Deploy health** — five minutes after a followed deployment is ready, its error rate and p90 latency are compared with the half hour before, and you're told if it got worse (`openchoreo.notifications.deploymentHealth`)

The observer is found per environment (or set `openchoreo.mcp.observerUrl`). Before 1.4 these commands are hidden.

![Metrics of payment in development: CPU and memory against requests and limits](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/metrics-panel.png)

![Cost of payment in development with a right-sizing suggestion](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/cost-panel.png)

![Delivery insights for the online-boutique project: deployment frequency, lead time, change failure rate, time to restore](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/dora-panel.png)

▶ [Metrics](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/metrics-panel.mp4) · [Cost](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/cost-panel.mp4) · [Delivery insights](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/dora-panel.mp4) · [Who Changed This?](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/who-changed-this.mp4)

### Generate Release

Right-click a Component → "Generate Release" to create an immutable release snapshot from the current component state (ComponentType + Traits + Workload configuration). Optionally provide a release name or let the server auto-generate one.

▶ [Generate a release](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/generate-release.mp4)

### Compare Releases and Roll Back

- **Compare Releases…** — right-click a release, or a deployed environment, to diff it with another release or with what another environment runs, before you promote
- **Roll Back…** — right-click a deployed environment and pick an earlier release; the release binding opens for review like Promote (and goes through the GitOps guard)

![Compare Releases: what staging adds over production, before you promote](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/compare-releases.png)

▶ [Compare releases](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/compare-releases.mp4) · [Roll back](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/roll-back.mp4)

### Trigger Build

Right-click a Component to trigger its configured workflow:

- **Trigger Build** — immediately creates a Workflow Run using the component's configured workflow and parameters. No picker needed.
- **Trigger Build with Parameters** — opens a pre-filled WorkflowRun YAML editor with the component's workflow configuration. Edit parameters, then Cmd+S to create the run.

### Build and Deployment Notifications

Work you start from the editor is followed to the end, so you can keep coding:

- **Builds** — after **Trigger Build** (or saving a WorkflowRun), the status bar shows the run and its phase. When it ends, a message says so: **View Logs** on success; **View Logs** and **Troubleshoot with Copilot** on failure. Click the status bar item for the logs at any time
- **Deployments** — after you save a ReleaseBinding (Promote, Deploy, Roll Back, or an edit), the status bar follows it until its `Ready` condition is true for your change, then offers **Follow Logs** and **Show Resources**. If it gets stuck on something that needs a fix (rendering failed, a resource that won't apply, a missing release line, …), the message says why, with **Open Binding** and **Troubleshoot with Copilot**
- Turn them off with `openchoreo.notifications.builds` and `openchoreo.notifications.deployments`

### Run Generic Workflows

Workflows and ClusterWorkflows in Namespace/Cluster Resources can be triggered directly:

- **Run Workflow** — right-click any Workflow or ClusterWorkflow → opens a WorkflowRun YAML editor pre-filled with that workflow reference. Fill in parameters and Cmd+S to create.
- Namespace-scoped workflows show their runs as expandable children (with step status and timing).

### Deployment Pipeline

The Release Bindings section under each component shows the full deployment pipeline:

- **Pipeline visualization** — all environments from the project's DeploymentPipeline are shown in topological order
- **Active bindings** — environments with deployed releases show the release name, are expandable to show K8s resources, and have a "Promote" action
- **Inactive environments** — environments without a deployment show as "(not deployed)" with a "Deploy Release…" action
- **Promote** — right-click an active binding to promote its release to the next environment(s) in the pipeline. Opens a ReleaseBinding YAML with the release pre-filled for the target environment.
- **Deploy to Environment** — right-click a ComponentRelease to deploy it to a chosen environment from the pipeline
- **Deploy Release** — right-click an inactive environment to pick a release and create a new ReleaseBinding

![Promote: staging now runs the release promoted from development](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/promote.png)

▶ [Deploy a release](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/deploy-release.mp4) · [Promote](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/promote.mp4)

### Intelligent Completions

The built-in language server provides context-aware completions across multiple dimensions. Type schemas come from the cluster; for types whose schema uses `$ref`/`$defs`, the server's resolved copy is used (OpenChoreo 1.4):

![Writing a Component: schema keys, then component types and traits offered from the live cluster](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/gifs/smart-completions.gif)

▶ [Cluster-aware completions](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/smart-completions.mp4) · [Parameters from the cluster schema](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/parameter-completions.mp4) · [CEL completions](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/cel-completions.mp4) · [Scaffold snippets](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/bootstrap-snippets.mp4)

#### Keys and values from the schemas

- **Keys** from the CRD schema at the cursor, through nested objects, list items (`- ` starts a new item, also from the list's own level), maps such as a Workload's `endpoints.<name>` and `$ref` / `allOf` / `anyOf` / `oneOf`. Required keys come first and say so; keys already present in the same mapping (above or below the cursor, within the same list item) are left out
- **Snippets** by type: objects open a block, lists start an item, booleans and enums offer a choice, defaults are filled in, fields that take CEL (`forEach`, `includeWhen`, …) insert `${}`, and a `{kind, name}` reference fills in both
- **Values**: enum and const values, booleans, defaults, and the enum values of scalar list items (`visibility: [- project]`)
- **Labels and annotations**: common keys such as `openchoreo.dev/display-name` and `openchoreo.dev/project`
- Typed text is replaced as a whole, so values with `/` or `.` (`deployment/service`) and quoted values complete cleanly

#### Resource names from the cluster and the file

Fields that reference other resources (`x-openchoreo-ref` in the schemas, listed in [`schemas/refs.json`](../../schemas/refs.json)) offer names from the cluster, plus resources declared in other documents of the same file. A `kind` next to the name narrows the list to that kind.

| Field | Offers |
|---|---|
| `metadata.namespace` | Namespaces |
| `spec.componentType.name` | ComponentTypes + ClusterComponentTypes, as `<workloadType>/<name>` |
| `spec.type.name` (Project, Resource) | ProjectTypes / ResourceTypes and their cluster kinds |
| `spec.workflow.name` (Component, WorkflowRun) | Workflows + ClusterWorkflows |
| `spec.traits[].name`, `allowedTraits`, `allowedWorkflows` | Traits / Workflows and their cluster kinds |
| `spec.owner.projectName`, `spec.environment`, pipeline environments | Projects, Environments |
| `*Ref.name` (data, workflow, observability planes, pipelines) | The referenced kind |
| `roleRef.name` (role bindings) | AuthzRoles + ClusterAuthzRoles |
| `secretKeyRef.name` (Workload, ReleaseBinding overrides), Workflow `externalRefs[].name` | SecretReferences |

Some lists depend on another field:

| Field | Offers |
|---|---|
| ReleaseBinding `spec.releaseName` | Releases of the binding's component |
| ProjectReleaseBinding `projectRelease`, ResourceReleaseBinding `resourceRelease` | Releases of the project / resource |
| `spec.owner.componentName`, `owner.resourceName`, role binding `scope.component` | Components / resources of the owner's project |
| Workload `dependencies.endpoints[].name` | Endpoints of the dependency's component |
| `secretKeyRef.key` | Keys of the named SecretReference |
| Role `spec.actions`, binding condition `actions` | Authorization actions, with `*` and `<resource>:*` |
| Workflow parameters marked `x-openchoreo-component-parameter-repository-secret-ref` | SecretReferences |

#### Sections whose schema comes from another resource

| Where | Completes from |
|---|---|
| Component `spec.parameters` | Its ComponentType's `parameters` schema |
| Component `spec.workflow.parameters`, WorkflowRun `spec.workflow.parameters` | The Workflow's `parameters` schema |
| `spec.traits[].parameters` (Component, and traits embedded in a ComponentType) | The parameters of that entry's trait; embedded traits also their `environmentConfigs` |
| Project / Resource `spec.parameters` | Their ProjectType / ResourceType |
| ReleaseBinding `componentTypeEnvironmentConfigs` | The environment configs of the component's type |
| ReleaseBinding `traitEnvironmentConfigs` | The component's trait instances, then each trait's environment configs |
| ProjectReleaseBinding `environmentConfigs`, ResourceReleaseBinding `resourceTypeEnvironmentConfigs` | The project's / resource's type |
| `spec.parameters.openAPIV3Schema` (and `environmentConfigs`) of types, traits and workflows | JSON Schema keywords and OpenChoreo's `x-openchoreo-*` markers |

Keys, nested objects, list items, `$ref`s, enum values, booleans and defaults all complete, and the item's documentation says where the schema came from. Schemas come from the cluster, or from a type declared in the same file. Without the component's details (a binding whose component isn't on the cluster yet), the environment configs of every type are offered.

#### CEL expression completions

Inside `${...}` (which may span lines in block scalars), completions follow the template's context, generated from OpenChoreo v1.3.3's own types:

- **Variables by kind**: ComponentTypes get `metadata`, `parameters`, `environmentConfigs`, `workload`, `configurations`, `dependencies`, `dataplane`, `environment` and `gateway`; Traits add `trait`; ResourceTypes and ProjectTypes get their own `metadata` and no workload; Workflows get `metadata`, `parameters`, `workflowplane` and `externalRefs`
- **Where the expression is**: a `forEach` item's `var` (each element, or `{key, value}` for maps); `resource` in post-render validations and trait patch targets; `applied` in ResourceType `outputs` and `readyWhen`
- **Members by type**: every field with its type and documentation, through nested objects, map values (`workload.endpoints['http'].`), list elements and the results of methods (`metadata.name.split("-")[0].`)
- **Helper macros** on their variables, with result types: `configurations.toConfigFileList()`, `toVolumes()`, `toContainerEnvFrom()`, …, `dependencies.toContainerEnvs()`, `workload.toServicePorts()`, `workload.toEndpointResources("http")`
- **Lambda variables**: `x` in `list.map(x, x.…)`, `filter`, `exists`, `all`, `sortBy`, and both variables of two-variable forms (`exists(i, v, …)`, `transformList`, `transformMap`)
- **`parameters` / `environmentConfigs`** from the document's own `openAPIV3Schema`, including nested objects, `$ref`s and list items
- **Keys in `['…']`**: `externalRefs['<id>']` from `spec.externalRefs`, `applied['<id>']` from `spec.resources`, platform labels in `metadata.labels['…']`, schema fields in `parameters['…']`
- **Functions**: `oc_omit()`, `oc_merge()`, `oc_generate_name()`, `oc_dns_label()`, `oc_hash()`, the standard functions (`has`, `size`, `int`, `string`, …), and the cel-go extensions OpenChoreo loads (`math.*`, `base64.*`, `lists.range`, `sets.*`, `optional.*`)
- **Methods for the receiver's type**: list methods on lists, string methods on strings, map methods on maps, optional methods (`orValue`, `hasValue`, …) on optionals and `.?` selections

#### New documents

- **Empty documents** (also after `---`): an `oc-<kind>` scaffold for every kind you write by hand, with the required spec fields and a namespace for namespaced kinds
- **New files**: `apiVersion` and `kind` keys; **`kind:`** offers every OpenChoreo kind and **`apiVersion:`** `openchoreo.dev/v1alpha1`

### Schema Validation

Real-time diagnostics as you type, against JSON Schemas generated from the OpenChoreo v1.3.3 CRDs for all 37 kinds (kinds added in 1.4, such as Endpoint and ReleaseLine, have no schema yet). Multi-document files are checked document by document:

![A ReleaseBinding with a misspelled field, an invalid value and a component that does not exist, flagged as you type](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/gifs/live-validation.gif)

▶ [Validation as you type](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/live-validation.mp4)

- **Type checking** — detects mismatches (string where integer expected, etc.)
- **Required fields** — errors for missing required properties
- **Unknown properties** — warnings for fields the CRD doesn't define. The API server silently drops such fields, so this catches typos like `enviroment:` before they vanish; free-form fields (parameters, templates) are left open
- **Const validation** — errors when a field doesn't match its required value
- **Enum validation** — errors for values not in the allowed set
- **String constraints** — warnings for `minLength`, `maxLength`, `pattern` violations
- **Number constraints** — warnings for `minimum`/`maximum` violations
- **Array validation** — validates items against the items schema, checks `minItems`/`maxItems`

### CEL Expression Highlighting and Checks

`${...}` expressions in OpenChoreo YAML are coloured as code: variables, fields, functions, methods, strings and numbers. Inside them:

- **Unclosed or empty expressions**: an error for a missing `}`, a warning for `${}`
- **Unknown names**, checked against the variables and types the template renders with (the same model as completions, from OpenChoreo v1.3.3): unknown variables, fields of OpenChoreo's types (`metadata.componentNme`), parameters missing from the template's own `openAPIV3Schema`, unknown helpers (`configurations.toVolume()`) and functions. `forEach` and lambda variables are known, and `trait`, `resource` and `applied` only where they exist. Each warning names the closest match, with a Quick Fix. Open maps (`metadata.labels`, schemas with `additionalProperties`) are not checked
- **Role binding conditions** (`roleMappings[].conditions[].expression`): a warning for a `resource.*` attribute the condition's actions don't support

![A misspelled CEL variable with its Quick Fix](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/quick-fix.png)

▶ [CEL checks, Quick Fix and hover](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/editor-assists.mp4)

### Cross-Resource Reference Validation

Fields referencing other resources show **warnings** if the referenced resource doesn't exist in the current namespace, naming the closest existing name. A `kind` next to the name narrows the check to that kind; names given as `${…}` are not checked. A reference is only checked when every kind it may point to could be listed, so missing permissions (e.g. no access to cluster-scoped resources) never produce false warnings.

### Quick Fixes

Press `Ctrl+.` (`Cmd+.`) on an OpenChoreo problem:

- **Change to …**: the closest valid name for an unknown property, an invalid enum value, a missing reference or an unknown CEL name
- **Remove** an unknown property, or **Add** a missing required one at the right indentation
- **Create `<Kind>` '…'**: opens a new resource of the referenced kind with that name, ready to save

### Hover Documentation

- **Keys**: type, whether required, description, constraints, default, allowed values and what a reference points to, also in list items, maps and sections whose schema comes from another resource (with where it came from, e.g. *From ClusterComponentType service*)
- **Reference values**: the kind, whether it exists, and for types their parameters with defaults
- **Enum values**: the other allowed values
- **CEL**: variables, fields, helpers and functions with their types and documentation
- **Kubernetes fields** inside templates, from the Kubernetes and CRD schemas

### Portal Form Preview

**Preview Portal Form** (editor title button, or right-click a type in the sidebar) opens, beside a ComponentType, Trait, Workflow, ResourceType, ProjectType or EndpointType, the form developers fill in the portal from its `openAPIV3Schema`:

- A tab per schema section (`parameters`, `environmentConfigs`, …), fields labelled the way the portal labels them (`imagePullPolicy` → *Image Pull Policy*), with required marks, descriptions, defaults and dropdowns for enums
- `$defs` references, `x-openchoreo-section` groups (tabs with `x-openchoreo-form-layout: tabs`), and portal hints (`ui:widget`, `ui:help`, `ui:placeholder`, `ui:order`; custom fields such as `RepoUrlPicker` are named on the field)
- Try it: add list items and map entries, see the values the form would send as YAML, and which fields fail the schema's checks (required, `minimum`/`maximum`, `pattern`, length)
- It follows the file as you edit: a new property shows up at once, and what you typed into the form stays. In a multi-document file it previews the document at the cursor

![A ComponentType beside its portal form: port, image pull policy and tags filled in, with the values the form would send](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/portal-form-preview.png)

▶ [Preview the portal form](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/portal-form-preview.mp4)

### Go to Definition

- In CEL: a lambda variable to where it's declared, a `forEach` variable to its `var`, `parameters.x` and `environmentConfigs.x` to the property in the template's schema, `externalRefs['id']` and `applied['id']` to the entry with that id
- `$ref: "#/$defs/X"` to the `$defs` entry
- A Component's parameters to the schema of its type, trait or workflow when it's in the same file
- References between resources (to the file that declares them, or the resource on the cluster), as described under [GitOps](#gitops)

### Rename and Find All References

Press `F2` on a parameter, in the template's `openAPIV3Schema` or in a `${parameters.x}`, to rename it everywhere: its declaration, every CEL use in the template, and the values that resources in the same file set for it (a Component's `spec.parameters` for its ComponentType, `traits[].parameters` for a Trait, `spec.workflow.parameters` for a Workflow). Names CEL can't read as a field are refused. **Find All References** (`Shift+F12`) lists the same places. `environmentConfigs` work the same way within the template.

![The port parameter renamed to httpPort, in the schema and in the template's CEL](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/rename-parameter.png)

### Signature Help

Inside `${…}`, the arguments of the function being called show as you type, with the current one highlighted: CEL functions and methods (picked by the receiver's type), `oc_*` functions, OpenChoreo helpers and `math.*`.

![The arguments of oc_generate_name while typing its second argument](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/signature-help.png)

### Inlay Hints for Defaults

After a section whose schema comes from another resource, such as a Component's `parameters` (from its ComponentType), traits' parameters or a binding's environment configs, the defaults of the keys you left out show in grey: `parameters: port: 8080`. Turn them off with `editor.inlayHints.enabled`.

![The ComponentType's default port shown after the Component's parameters](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/inlay-hints.png)

▶ [Inlay hints, signature help and rename](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/editor-refactors.mp4)

### CodeLens

Above resources in YAML files (with a session):

- **Component**: the environments it is deployed to, each ready (✓) or not (✗), release lines included; its latest build with how long ago, linking to its logs; **Open in Portal**
- **ReleaseBinding**: ready, or why not, linking to the live binding; **Logs**
- **Endpoint** (1.4): its URL in each environment

Turn them off with `openchoreo.codeLens`. The portal is the control plane URL without `api.` unless `openchoreo.portalUrl` says otherwise.

### Who Uses What (Call Hierarchy)

**Show Call Hierarchy** (Shift+Alt+H) on a resource or a reference: **incoming** lists what uses it (the Components built from a ComponentType, the bindings and releases of a Component, the Projects on a pipeline), **outgoing** what it uses (a Component's type, traits, workflow and project; a binding's environment and release). Items open the repository file that declares them, else the cluster's copy.

### Links and Status in YAML

- `kind:` links to the kind's API reference on openchoreo.dev; container images link to their registry page (Docker Hub, GitHub, Quay, Google); SSH and scheme-less git URLs to the repository
- The **`{}` status item** for YAML files shows which OpenChoreo version files are checked against, which language server checks them and the session; click it to pick the schema version

### Search (Go to Symbol in Workspace)

**Ctrl+T** / **Cmd+T** finds OpenChoreo resources by name: projects, components, environments, types, traits, workflows, bindings on the cluster (current namespace and cluster-scoped), and every resource the workspace's GitOps repository declares.

![Ctrl+T finds the autoscaler traits a repository declares](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/symbol-search.png)

### Visual Editors

**Open Visual Editor** (editor title button, or **Open With…**):

- **DeploymentPipeline** — the promotion graph; add and remove promotion paths, written to the YAML (comments kept)
- **Component** — the parameters as its component type's form (the type from the repository, else the cluster); a change writes only the keys you changed, keeping comments

![The pipeline editor after adding development → qa](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/pipeline-editor.png)

▶ [Pipeline editor](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/pipeline-editor.mp4) · [Component editor](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/component-editor.mp4)

### Runbooks

`.ocnb` notebooks for on-call steps and onboarding guides that run (**OpenChoreo: New Runbook**). Markdown cells explain; **Shell Script** cells run `occ` commands with your login (only occ, one command per line, no pipes); **OpenChoreo API** cells call the API (`GET /api/v1/namespaces/${namespace}/components`, with an optional JSON or YAML body; anything but GET asks first). `${namespace}` and `${project}` come from the occ context. Outputs aren't saved unless `openchoreo.runbooks.saveOutputs` is on.

![A runbook cell ran occ version](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/runbook.png)

### Kubernetes Resources in Templates

Inside `template:` (ComponentTypes, Traits' `creates`, ResourceTypes, ProjectTypes) and Workflows' `runTemplate`, completions and hovers follow the Kubernetes schema of the template's `apiVersion` and `kind`, and offer the known kinds before one is set: Deployment, StatefulSet, DaemonSet, Job, CronJob, Service, ConfigMap, Secret, ServiceAccount, Namespace, PersistentVolumeClaim, HorizontalPodAutoscaler, PodDisruptionBudget, NetworkPolicy, Ingress, and the CRDs OpenChoreo installs: ExternalSecret and Password (External Secrets), HTTPRoute and GRPCRoute (Gateway API), and Argo Workflow. A resource's `status` is never offered.

### Document Symbols

The Outline view (Cmd+Shift+O) shows the hierarchical structure of OpenChoreo YAML files:

- Maps shown as objects with children
- Arrays show item count and named items (by `name`, `id`, or `instanceName`); templates show the kind they render
- Parameters in a schema show their type and default (`replicas — integer = 1`), nested ones under their parent
- Scalar values show their value as detail text
- Enables breadcrumb navigation in the editor
- Multi-document files list one entry per document (e.g. `Component api`, `Workload api`)

![Breadcrumbs deep inside a ComponentType, next to its outline](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/hover-and-outline.png)

▶ [Hover docs and outline](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/hover-and-outline.mp4)

### Common Labels & Annotations

Inside `metadata.labels:` and `metadata.annotations:`, the extension suggests common OpenChoreo keys:

**Labels**: `openchoreo.dev/project`, `openchoreo.dev/component`, `openchoreo.dev/environment`, `app.kubernetes.io/name`, `app.kubernetes.io/part-of`, `app.kubernetes.io/managed-by`

**Annotations**: `openchoreo.dev/description`

### Copilot Chat Integration

On VSCode 1.99+ with GitHub Copilot, the extension registers the OpenChoreo MCP servers, named like the servers in the [OpenChoreo skills](https://github.com/openchoreo/skills):

![The OpenChoreo MCP servers, registered from the occ login, with 72 tools discovered](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/mcp-servers.png)

▶ [MCP servers, zero config](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/mcp-servers.mp4) · [Skills and agents](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/ai-customizations.mp4) · [Use with other agents](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/other-agents.mp4)

| Server | Tools | Registered |
|---|---|---|
| `openchoreo-cp` | Developer toolsets: namespaces, projects, components, workloads, resources, deployments, builds, endpoints (1.4+) | Always |
| `openchoreo-pe` | Platform-engineer toolset: environments, pipelines, component types, traits, workflows, planes, authorization | When `openchoreo.mcp.platformEngineerTools` is on |
| `openchoreo-obs` | Observer: logs, metrics, traces, alerts, incidents | When an environment in the current namespace has an observability plane, or the platform advertises one |
| `openchoreo-sre` | SRE agent: root-cause reports and analysis | When the observability plane has an SRE agent |

The control plane offers more than 128 tools when every toolset is on, and chat requests are limited to 128, so the developer and platform-engineer toolsets are separate servers. Choose the control-plane toolsets with `openchoreo.mcp.toolsets`. If your role cannot read observability planes, set `openchoreo.mcp.observerUrl` / `openchoreo.mcp.sreAgentUrl`, or turn the observability servers off with `openchoreo.mcp.observability`.

**Skills, agents and instructions**: the extension ships the official [OpenChoreo agent skills](https://github.com/openchoreo/skills) (developer, platform engineer, their GitOps variants, setup, and migration), mirrored at a pinned commit on every build. It also adds:

- the **OpenChoreo Developer** custom agent, which uses `openchoreo-cp`, `openchoreo-obs` and `openchoreo-sre`;
- the **OpenChoreo Platform Engineer** agent, which uses `openchoreo-pe` and `openchoreo-obs` (shown when `openchoreo.mcp.platformEngineerTools` is on);
- instructions for working with OpenChoreo resource YAML.

**Chat tools**: the extension also gives agents tools of its own, which you can reference in a prompt with `#`:

| Tool | Reference | What it does |
|---|---|---|
| Validate OpenChoreo YAML | `#openchoreoValidate` | Runs the extension's validation (schemas, misspelled fields, references) on a file, including unsaved edits, or on YAML text |
| Get OpenChoreo Context | `#openchoreoContext` | The occ session (control plane, namespace, project), server version and features, registered MCP servers, and the resource in the active editor |
| Scaffold OpenChoreo Resource | `#openchoreoScaffold` | Starter YAML for a kind, matching the server's version |
| Generate Releases in Repository | `#openchoreoGenerateReleases` | In a GitOps repository, writes ComponentReleases for all components, a project or one component (`occ componentrelease generate`, file-system mode) |
| Promote in Repository | `#openchoreoPromoteInRepository` | In a GitOps repository, writes the ReleaseBindings that promote releases to an environment (`occ releasebinding generate`) |
| Follow OpenChoreo Deployment | `#openchoreoFollowDeployment` | Waits until a component is ready in an environment, or reports why its deployment is stuck |
| Query OpenChoreo Runtime Logs | `#openchoreoLogs` | A component's runtime logs from the observer, with the editor's login |
| Preview OpenChoreo Portal Form | `#openchoreoPreviewForm` | The portal form a type's schema produces, as text an agent can check |

The two GitOps tools ask before they run, write files only (nothing is committed, pushed or applied), and report the files, releases left unchanged, and errors. The OpenChoreo agents use them in GitOps repositories instead of changing the cluster through MCP.

Find them in **Chat: Open Customizations**. If you install the OpenChoreo agent plugin yourself, turn off `openchoreo.ai.bundledSkills` to avoid duplicate skills. The occ binary the extension manages is added to the integrated terminal's `PATH` (`openchoreo.addCliToTerminalPath`), so commands that agents and skills run find it.

**Cursor**: the extension registers the same servers through Cursor's MCP API. Cursor has been reported to drop the `Authorization` header for extension-registered servers, so on clusters with authentication these servers may fail to connect until Cursor fixes it; clusters with authentication disabled work.

**Other agents**: **OpenChoreo: Use with Other AI Agents…** shows your MCP server URLs with ready-to-run commands for Claude Code, and how to install the OpenChoreo skills into other agents.

**MCP Server Auto-Registration**:
- URLs derived from your occ CLI control plane configuration and the namespace's observability planes (not hardcoded)
- Authentication token passed automatically from your session
- Re-registers when you switch context or namespace, or change an `openchoreo.mcp.*` setting

**Add to Chat** — right-click any resource in the tree to add it as context to Copilot Chat:

- **Add to Chat** — populates the chat input with a resource reference (e.g., `Regarding OpenChoreo Component "api-service" in Project "my-project" in Namespace "dev": `). Type your question after the colon and press Enter.
- **Add YAML to Chat** — fetches the full resource YAML and populates the chat input with the content. Type your question and press Enter.

Both actions open Copilot Chat without auto-submitting, so you can compose your question before sending. **Add YAML to Chat** attaches the live resource as a file rather than pasting it into the prompt.

**Troubleshoot with Copilot** — right-click a failed workflow run or a deployment (release binding) to ask the agent why it failed or isn't healthy; the prompt names the resource so the agent can read its status, events and logs through the OpenChoreo MCP servers.

**Fix with Copilot** — OpenChoreo validation problems in the editor offer a *Fix with Copilot* quick fix (`Ctrl+.` / `Cmd+.`), which sends the file and the problems to chat.

**Summarize with Copilot** — after **View Runtime Logs**, summarize the lines with your chat model (Copilot or a model you added); the summary is appended to the log output.

These hand-offs are hidden when chat is turned off (`chat.disableAIFeatures`).

![Troubleshoot with Copilot on a failed build: the question is ready to send](https://raw.githubusercontent.com/kaviththiranga/openchoreo-vscode-extension/main/docs/media/screens/troubleshoot-build.png)

▶ [Live YAML to chat](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/chat-add-yaml.mp4) · [Troubleshoot a failed build](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/troubleshoot-build.mp4) · [Fix with Copilot](https://github.com/kaviththiranga/openchoreo-vscode-extension/blob/main/docs/media/videos/fix-with-copilot.mp4)

### Status Bar

The status bar shows your current connection status using the custom OpenChoreo icon font:

- Connected: `[OC logo] {context} [namespace icon] {namespace}` — the tooltip adds the control plane URL and the server and `occ` CLI versions
- Not connected: `OC: Not connected`

Click to switch context.

### Debug Logging

View diagnostic information in **Output > OpenChoreo**:

- Token refresh flow (expiry, OIDC discovery, success/failure)
- API client creation
- Resource name/schema push to language server
- Namespace switches

**Report Issue…** (sidebar `…` menu) opens VS Code's issue reporter with the extension, VS Code, occ and control plane versions and the recent log, with tokens and passwords removed. You see everything before it is sent.

## Extension Settings

| Setting | Default | Description |
|---|---|---|
| `openchoreo.configPath` | `""` | Path to occ CLI config file. Defaults to `~/.openchoreo/config` |
| `openchoreo.cliPath` | `""` | Path to the `occ` binary. Overrides the extension-managed download and the `PATH` lookup |
| `openchoreo.autoRefresh` | `false` | Automatically refresh resource tree on changes |
| `openchoreo.autoRefreshInterval` | `30` | Auto-refresh interval in seconds |
| `openchoreo.mcp.toolsets` | developer toolsets | Control-plane toolsets offered by `openchoreo-cp`; an empty list offers all of them |
| `openchoreo.mcp.platformEngineerTools` | `false` | Also register `openchoreo-pe` (platform-engineer toolset) and the Platform Engineer agent |
| `openchoreo.mcp.observability` | `true` | Register the observer (`openchoreo-obs`) and SRE agent (`openchoreo-sre`) MCP servers |
| `openchoreo.mcp.observerUrl` | `""` | Observer base URL; overrides discovery (for roles that can't read observability planes) |
| `openchoreo.mcp.sreAgentUrl` | `""` | SRE agent base URL; overrides discovery |
| `openchoreo.ai.bundledSkills` | `true` | Offer the bundled OpenChoreo agent skills to chat; turn off if you install the OpenChoreo agent plugin yourself |
| `openchoreo.addCliToTerminalPath` | `true` | Put the occ binary the extension uses on the integrated terminal's `PATH` |
| `openchoreo.builds.followAfterPush` | `true` | After pushing a linked component's branch, follow its auto-build in the status bar (or offer a build) |
| `openchoreo.notifications.builds` | `true` | Follow builds you start from the editor in the status bar, with a message when they end |
| `openchoreo.notifications.deployments` | `true` | Follow a ReleaseBinding after you deploy, promote or roll back, with a message when it is ready or stuck |
| `openchoreo.notifications.incidents` | `true` | Badge components with active incidents and announce new ones (1.4 observer) |
| `openchoreo.notifications.deploymentHealth` | `true` | Compare errors and latency five minutes after a deploy with before it (1.4 observer) |
| `openchoreo.codeLens.observability` | `true` | CPU, memory and cost per day above ReleaseBindings (1.4 observer) |
| `openchoreo.terminal.followCommands` | `true` | Refresh and follow builds and deployments after occ/kubectl commands in the terminal |
| `openchoreo.dataPlane.kubeContext` | `""` | kubeconfig context of the data plane for **Open Locally** |
| `openchoreo.runbooks.saveOutputs` | `false` | Save cell outputs in `.ocnb` runbooks |
| `openchoreo.localDev.keepTunnelsOpen` | `false` | Keep a debug session's `occ remote` tunnels open after it ends |
| `openchoreo.gitops.mode` | `detect` | Which resources are GitOps-managed: those with Flux or Argo CD markers (`detect`), every resource (`all`), or none (`off`) |
| `openchoreo.gitops.explorerDecorations` | `true` | Mark drifted GitOps files in the Explorer |
| `openchoreo.gitops.clusterQuickDiff` | `true` | Gutter diff against the cluster and the Source Control list of drifted files |
| `openchoreo.gitops.argocd.enabled` | `true` | Show Argo CD Applications that deploy OpenChoreo resources in the GitOps view |
| `openchoreo.gitops.argocd.server` | `""` | Argo CD server URL; when set, Applications are read through its API (token: **Set Argo CD Token**) instead of `kubectl` |
| `openchoreo.gitops.argocd.kubeContext` | `""` | kubeconfig context for reading Applications with `kubectl`; empty uses the current one |
| `openchoreo.gitops.allowDirectChanges` | `true` | Offer **Continue Anyway** when changing a GitOps-managed resource through the API |
| `openchoreo.languageServer` | `auto` | `occ lsp` when the installed occ has it, else the bundled server (`auto`); always one of them (`occ`, `bundled`) |
| `openchoreo.schemaVersion` | `auto` | Which OpenChoreo version the bundled server checks YAML against: the connected control plane's (`auto`, 1.3 when not connected), `1.3` or `1.4` |
| `openchoreo.codeLens` | `true` | Show deployments, builds, readiness and URLs above resources in YAML files |
| `openchoreo.portalUrl` | `""` | Portal (Backstage) URL for **Open in Portal**; empty uses the control plane URL without `api.` |
| `openchoreo.definitionDebug` | `false` | Log Go to Definition requests and results (occ lsp); restart the language server after changing it |

## Supported Resource Types

### Namespace-Scoped
Project, Component, Environment, DataPlane, WorkflowPlane, ObservabilityPlane, ComponentType, ResourceType, ProjectType (1.3+), Workflow, Trait, Workload, DeploymentPipeline, SecretReference, ReleaseBinding, Resource, ResourceReleaseBinding, ProjectReleaseBinding (1.3+), ObservabilityAlertsNotificationChannel, WorkflowRun (read-only), ComponentRelease (read-only), ResourceRelease, ProjectRelease (read-only, 1.3+), ReleaseLine, Endpoint, EndpointType, EndpointReleaseBinding, EndpointRelease (read-only) (1.4+)

### Cluster-Scoped
ClusterComponentType, ClusterResourceType, ClusterProjectType (1.3+), ClusterWorkflow, ClusterTrait, ClusterDataPlane, ClusterWorkflowPlane, ClusterObservabilityPlane, ClusterEndpointType (1.4+)

### RBAC
AuthzRole, AuthzRoleBinding (in Namespace Resources), ClusterAuthzRole, ClusterAuthzRoleBinding (in Cluster Resources) — full CRUD support including scaffolds, create, edit, and delete (RBAC-gated)

## Commands

| Command | Description |
|---|---|
| `OpenChoreo: Login (via occ CLI)` | Opens a terminal with `occ login` |
| `OpenChoreo: Select Namespace` | Switch namespace or create a new one (syncs to occ config) |
| `OpenChoreo: Switch Context` | Switch occ CLI context or create a new one |
| `OpenChoreo: Create New Resource` | Create from scaffold template (command palette) |
| `OpenChoreo: Delete` | Delete resource (tree context menu) |
| `OpenChoreo: Generate Release` | Create immutable release snapshot from component (tree context menu) |
| `OpenChoreo: Trigger Build` | Trigger the component's configured workflow directly (tree context menu) |
| `OpenChoreo: Trigger Build with Parameters` | Open pre-filled WorkflowRun YAML for the component's workflow (tree context menu) |
| `OpenChoreo: Run Workflow` | Run a generic Workflow/ClusterWorkflow (tree context menu) |
| `OpenChoreo: Promote` | Promote a release binding to the next pipeline environment (tree context menu) |
| `OpenChoreo: Deploy Release…` | Deploy a release to an inactive pipeline environment (tree context menu) |
| `OpenChoreo: Deploy to Environment…` | Deploy a ComponentRelease to a chosen environment (tree context menu) |
| `OpenChoreo: View Logs` | View all workflow run logs (tree context menu) |
| `OpenChoreo: View Events` | View all workflow run Kubernetes events (tree context menu) |
| `OpenChoreo: View Step Logs` | View logs for a specific workflow run step (tree context menu) |
| `OpenChoreo: View Step Events` | View events for a specific workflow run step (tree context menu) |
| `OpenChoreo: View Pod Logs` | View deployed pod logs from release binding (tree context menu) |
| `OpenChoreo: Run Locally Against Environment` | Run a workload locally against an environment's dependencies via `occ remote` (Explorer context menu, Command Palette; 1.3+) |
| `OpenChoreo: Open Shell` | Interactive shell in a component's running pod via `occ component exec` (tree context menu; 1.3+) |
| `OpenChoreo: View Runtime Logs` | Query a component's runtime logs from the observability plane (tree context menu) |
| `OpenChoreo: Follow Runtime Logs` | New runtime log lines as they arrive, until stopped (tree context menu) |
| `OpenChoreo: Stop Following Runtime Logs` | Stop a live log follow (status bar, Command Palette) |
| `OpenChoreo: Run Now (Scheduled Task)` | Start a one-off Job for a scheduled-task component (tree context menu; 1.3+) |
| `OpenChoreo: Scaffold Component from this Project` | Generate Component and Workload manifests from the open source folder |
| `OpenChoreo: Download occ CLI` | Download and verify the pinned `occ` CLI into extension storage |
| `OpenChoreo: View Definition` | View K8s resource YAML definition (tree context menu) |
| `OpenChoreo: Add to Chat` | Add resource reference to Copilot Chat (tree context menu) |
| `OpenChoreo: Add YAML to Chat` | Attach the resource's YAML to Copilot Chat (tree context menu) |
| `OpenChoreo: Troubleshoot with Copilot` | Ask the agent why a failed workflow run or a deployment isn't healthy (tree context menu) |
| `OpenChoreo: Fix with Copilot` | Send OpenChoreo validation problems in the file to chat (quick fix, `Ctrl+.` / `Cmd+.`) |
| `OpenChoreo: Use with Other AI Agents…` | MCP server URLs and setup commands for Claude Code and other agents |
| `OpenChoreo: Compare with Cluster` | Diff an OpenChoreo YAML file with the resource on the cluster (Explorer, editor context menu, editor title in a GitOps repository) |
| `OpenChoreo: Compare with Repository` | Diff a sidebar resource with the GitOps repository file that declares it (tree context menu) |
| `OpenChoreo: Clone Source` | Clone a component's repository at its build branch (tree context menu) |
| `OpenChoreo: Build This Commit` | Build the commit checked out in a linked folder (Command Palette, status bar) |
| `OpenChoreo: Compare Releases…` | Diff two releases of a component, or a release with another environment's (tree context menu) |
| `OpenChoreo: Roll Back…` | Bind an environment to an earlier release (tree context menu) |
| `OpenChoreo: Debug Against Environment` | Start a launch configuration with tunnels to an environment's dependencies (Explorer context menu, Command Palette; 1.3+) |
| `OpenChoreo: Manage Local Tunnels` | Close open `occ remote` tunnels or show their output (status bar) |
| `OpenChoreo: Check Sync with Cluster` | Re-check the GitOps view against the cluster |
| `OpenChoreo: Generate Releases in Repository…` | Generate ComponentReleases into the GitOps repository with occ (file-system mode) |
| `OpenChoreo: Promote in Repository…` | Generate ReleaseBindings for an environment into the GitOps repository with occ |
| `OpenChoreo: Linked Component Actions…` | Actions for the components built from the open folder (status bar) |
| `OpenChoreo: Show Rendered Resources` | Open what an environment's binding rendered on the data plane (tree context menu) |
| `OpenChoreo: Compare Rendered Resources With…` | Diff what two environments of a component rendered (tree context menu) |
| `OpenChoreo: New Release Line…` | Open a ReleaseLine scaffold for a component (tree context menu; 1.4+) |
| `OpenChoreo: Open URL` | Open the URL an endpoint resolved in an environment (tree context menu; 1.4+) |
| `OpenChoreo: Preview Portal Form` | The portal form for a type's `openAPIV3Schema`, beside its YAML (editor title, tree context menu) |
| `Argo CD: Sync` / `Argo CD: Open in Argo CD` | Sync an Application, or open it in the Argo CD UI (GitOps view) |
| `OpenChoreo: Refresh Argo CD Status` | Read the Argo CD Applications again (GitOps view) |
| `OpenChoreo: Set Argo CD Token` | Save an Argo CD API token in VS Code's secret storage |
| `OpenChoreo: Show Metrics` / `Show Traces` / `Show Runtime Topology` / `Show Incidents` / `Show Cost` / `Show Delivery Insights (DORA)` | Observability panels from the 1.4 observer (tree context menu) |
| `OpenChoreo: Open Trace…` | A trace's span waterfall by ID |
| `OpenChoreo: Who Changed This?` | The audit trail of a resource (tree context menu, editor title) |
| `OpenChoreo: Open Locally (Port Forward)` / `Stop Port Forward` | kubectl port-forward to a binding's Service (tree context menu) |
| `OpenChoreo: Copy Link` | A vscode:// link to the resource (tree context menu) |
| `OpenChoreo: Explain this Drift` | Hand the repository-vs-cluster diff to chat (GitOps view, diff editor) |
| `OpenChoreo: Open Visual Editor` | The pipeline graph or Component form editor (editor title) |
| `OpenChoreo: New Runbook` | A new `.ocnb` runbook |
| `OpenChoreo: Select Schema Version` | Check YAML against 1.3 or 1.4 (YAML status item) |
| `OpenChoreo: Report Issue…` | Open VS Code's issue reporter with the versions and the recent log, secrets removed (sidebar menu) |
| `OpenChoreo: Restart Language Server` | Pick the language server again and restart it, e.g. after changing `openchoreo.cliPath` or logging in |
| `OpenChoreo: Run Pre/Post-Render Validation` | Render the current project with occ lsp and report problems (editor title; needs `occ lsp`) |

## Architecture

```
packages/
├── extension/           # Main VSCode extension
│   ├── src/
│   │   ├── auth/        # occ CLI session & token management
│   │   ├── api/         # Typed OpenChoreo API client, server version parsing
│   │   ├── kinds/       # Kind registry: API routes, scope, tree mapping, operations
│   │   ├── cli/         # occ CLI download & resolution
│   │   ├── scaffolder/  # Source-folder detection → Component/Workload YAML
│   │   ├── treeView/    # Data providers (used by webview sidebar)
│   │   ├── webview/     # WebviewViewProvider & message protocol
│   │   ├── filesystem/  # Virtual filesystem (openchoreo://)
│   │   ├── commands/    # Command handlers & namespace selector
│   │   ├── services/    # RBAC, delete, resource, YAML services
│   │   ├── mcp/         # MCP server registration (VS Code and Cursor) and discovery
│   │   ├── ai/          # Chat tools, chat hand-offs, log summaries, other-agents guide
│   │   ├── statusBar/   # Status bar with custom icon font
│   │   └── logging/     # Output channel logger
│   ├── resources/
│   │   ├── openchoreo.svg           # Activity bar icon
│   │   ├── openchoreo-icons.woff2   # Custom icon font (generated)
│   │   ├── openchoreo-icons.json    # Codepoint map (generated)
│   │   ├── icons/                   # Material UI SVG source icons
│   │   └── ai/                      # Custom agents and chat instructions
│   ├── skills/                      # OpenChoreo agent skills, mirrored at build (not in git)
│   └── scripts/
│       ├── generate-schemas.mjs     # Regenerate schemas/ from OpenChoreo CRDs
│       ├── sync-skills.mjs          # Mirror openchoreo/skills at the pinned commit
│       ├── capture-demo.mjs         # Demo screenshots and recordings
│       └── update-icon-font.mjs     # Sync font codepoints to package.json
├── webview-ui/          # Preact-based sidebar webview
│   ├── src/
│   │   ├── components/  # TreeNode, TreeSection, NamespaceHeader, icons
│   │   ├── hooks/       # VS Code API wrapper
│   │   ├── styles/      # CSS with VS Code theme variables
│   │   └── types/       # Protocol & node type mirrors
│   └── build.mjs        # esbuild config
├── language-server/     # LSP server (separate process)
│   └── src/
│       ├── completion/  # YAML + CEL completions
│       ├── validation/  # Schema, CEL, reference validators
│       ├── hover/       # Hover documentation
│       ├── symbols/     # Document symbols (outline)
│       └── schemas/     # Schema loader
└── schemas/             # JSON Schemas generated from the OpenChoreo CRDs (+ refs.json overlay)
```

### Kind Registry

`src/kinds/registry.ts` is the single source of truth for every resource kind the OpenChoreo API serves: collection and item routes (type-checked against the client's route list, so a wrong path fails `tsc`), scope, tree node type, and which operations the tree offers. API calls, delete permissions, editability and the language-server feed all read from it. Supporting a new kind starts with a registry entry.

### Icon Font

Custom icons are generated from SVG source files using [fantasticon](https://github.com/tancredi/fantasticon):

```bash
cd packages/extension
pnpm generate:icons    # Generates WOFF2 font + JSON codepoints + updates package.json
```

To add a new icon: drop an SVG into `resources/icons/`, run `pnpm generate:icons`. The codepoints are auto-synced to both `package.json` (for VS Code `contributes.icons`) and the webview (via JSON import).

## OpenChoreo Version Support

| Control plane | Status |
|---|---|
| 1.3.x | Fully supported — client, `occ`, schemas and scaffolds target 1.3.3 |
| 1.4 milestones (m.1 to m.3) | Supported: release lines and endpoints in the sidebar and the delivery flows; the bundled server checks and completes YAML against the 1.4 schemas and CEL model (from v1.4.0-m.3) when connected to 1.4, or with `openchoreo.schemaVersion: 1.4` |
| 1.1.x, 1.2.x | Core browsing and editing are expected to work (not re-tested for this release); *1.3+* features report that they need 1.3 |

The extension reads the control plane version from `/version` when it connects.

## License

Apache-2.0

## Language servers

The extension runs `occ lsp` from your occ when it has the `lsp` command, and the language server bundled with the extension otherwise.

- **Bundled server** (released occ versions): schema validation, completions, hover and outline for OpenChoreo YAML.
- **occ lsp** adds Go to Definition (F12) on resource references, also to resources that exist only on the cluster, with underlines on references it can resolve; CEL and reference suggestions; and **Run Pre/Post-Render Validation** in the editor title.

Set `openchoreo.languageServer` to `occ` or `bundled` to choose one, and run **OpenChoreo: Restart Language Server** after changing `openchoreo.cliPath` or logging in. Explorer YAML tabs opened before an upgrade should be reopened from the Explorer, and tabs from another occ context must be reopened before reading or saving. If Go to Definition fails, enable `openchoreo.definitionDebug` and restart the language server; the OpenChoreo output then logs each request.
