# Changelog

## 0.8.1 — 2026-12-02

- Fix: references were checked against the occ context's namespace even in files for another namespace, so a GitOps repository with several namespaces got false "not found" warnings (an Environment in a pipeline, a pipeline in a Project). Each document is now checked in its own `metadata.namespace`; resources the repository declares for that namespace, and those declared in the same file, count too. The warning names the namespace, and cluster-scoped kinds still get checked everywhere. Completions and hovers follow the same rule
- Fix: the observability menus (Show Metrics, Cost, Traces, …) could stay hidden on OpenChoreo 1.4, because the server version was read before the menus listened for it
- Fix: when the session expired while the window sat idle, the sidebar kept its old tree until you switched views. The session is now checked every minute and when the window gets focus again: an expired session shows **Session expired** with a login button, and a tree left idle for 5 minutes reloads
- Fix: an action that failed because the session expired (opening a resource, deploying, building, …) showed a long error. It now says the session expired, with a **Log In** button; the API rejecting the token (401) does the same
- Fix: a token refresh that failed because the control plane could not be reached (offline, VPN down) showed "Session expired". The sidebar and the status bar now say the control plane is unreachable, with **Retry**, and the extension tries again every minute; only a refused refresh asks for a new login

## 0.8.0 — 2026-12-02

The editor and the platform, closer: observability from the OpenChoreo 1.4 observer, GitOps drift where you work, visual editors, runbooks, and VS Code integrations from links to tasks.

### Observability (OpenChoreo 1.4)

- **Metrics**, **traces** with a span waterfall, the **runtime topology**, **cost** with right-sizing, and **delivery insights (DORA)** panels from the observer
- **Incidents**: sidebar badges, a message when one opens, and **Ask the SRE Agent**
- **Who Changed This?** from the audit trail
- CPU, memory and cost per day in ReleaseBinding **CodeLens**; a right-sizing **Quick Fix** on resource requests and limits
- **Deploy health**: five minutes after a deploy, errors and latency compared with before
- Trace IDs in log output open the trace

### GitOps

- Drift badges in the **Explorer**, a **gutter diff** against the cluster, and an **OpenChoreo Cluster** list of drifted files in Source Control
- **Explain this Drift** hands the repository-to-cluster diff and the owner to chat

### Editing

- **Visual editors**: a DeploymentPipeline promotion graph, and a Component's parameters as its type's form; both edit the YAML in place and keep comments
- **Runbooks**: `.ocnb` notebooks with occ and OpenChoreo API cells
- **Ctrl+T** finds cluster and repository resources by name
- **Show Call Hierarchy**: who uses a type, a component or a pipeline, and what it uses
- **Drop** a source folder to scaffold a Component and Workload; **paste** a `docker run` command or a Deployment as a Workload
- Links from `kind` to the API reference, images to their registry, git URLs to the repository; a YAML **status item** with the schema version and language server
- Completions use the server's resolved schema for types with `$ref`s (1.4)

### VS Code integration

- **vscode:// links** open a resource, a run's logs, runtime logs or Clone Source; **Copy Link** in the sidebar
- **occ tasks** in Run Task and `tasks.json`, with errors in Problems
- **Terminal**: `kind/name` in output are links; occ/kubectl commands refresh the sidebar and deployments started there are followed
- **Open Locally**: `kubectl port-forward` to a binding's Service, opened through VS Code
- **OpenChoreo account** in the Accounts menu; the language server starts again after a new login

### Chat tools

- `#openchoreoFollowDeployment`, `#openchoreoLogs` and `#openchoreoPreviewForm`; the agents use them

## 0.7.0 — 2026-12-01

Follow your work to the end, preview what developers see in the portal, and Argo CD in the GitOps view.

- **Build and deployment notifications**: builds you trigger and ReleaseBindings you save (Promote, Deploy, Roll Back) are followed in the status bar. When they finish you get a message with the next step: **View Logs** after a build; **Follow Logs** and **Show Resources** once a deployment is ready; the reason and **Troubleshoot with Copilot** when it is stuck. Settings `openchoreo.notifications.builds` and `openchoreo.notifications.deployments`
- **Follow Runtime Logs**: runtime logs live, the last five minutes first and then new lines as they arrive, until you stop from the status bar. Also **Follow live** in View Runtime Logs
- **Preview Portal Form**: beside a ComponentType, Trait, Workflow or other type, the form the portal builds from its `openAPIV3Schema`, with the portal's labels, sections and hints. Fill it in to see the values it sends and the checks it makes; it follows your edits and keeps what you typed
- **Argo CD in the GitOps view**: Applications that deploy OpenChoreo resources, with sync, health, revision and each resource's status; **Sync** and **Open in Argo CD**. Read with `kubectl`, or through the Argo CD API when `openchoreo.gitops.argocd.server` is set (**Set Argo CD Token**)
- **Chat tools** `#openchoreoGenerateReleases` and `#openchoreoPromoteInRepository`: agents write ComponentReleases and ReleaseBindings into a GitOps repository with occ, after asking; nothing is committed or applied. The OpenChoreo agents use them in GitOps repositories
- Generate Releases now says when nothing changed since the last release, instead of "nothing generated"

## 0.6.0 — 2026-12-01

For OpenChoreo 1.3.x, and now for 1.4 too: release lines, endpoints and the 1.4 schemas. The editor gets checks, Quick Fixes, rename, signature help, inlay hints and CodeLens.

### OpenChoreo 1.4

- **1.4 schemas and CEL model** (from v1.4.0-m.3) next to the 1.3 ones: the bundled server follows the connected control plane's version, or `openchoreo.schemaVersion` (`auto`, `1.3`, `1.4`). No more "Unknown property" warnings on 1.4 fields when connected to 1.4
- **Release lines**: a component's bindings group by line; Promote, Deploy, Roll Back and Deploy to Environment stay within the line; releases show their line; **New Release Line…** on a component
- **Endpoints** under projects, with their traffic split and the URL of each environment (**Open URL**); **Endpoint Types** and **Cluster Endpoint Types** in the infrastructure views
- Completions for release lines, endpoint types, backends and their workload endpoints, endpoint releases, and the parameters of ReleaseLines and Endpoints; EndpointType templates get their own CEL context (`backends`, `visibility`, `gateway`)

### Editor

- **CEL highlighting**: `${…}` expressions are coloured as code in OpenChoreo YAML
- **CEL checks**: unknown variables, fields, helpers and functions, against the template's types; `forEach` and lambda variables are known. No warnings on the 2,800 expressions in OpenChoreo's samples
- **Quick Fixes**: the closest name for unknown properties, enum values, references and CEL names; remove an unknown property; add a missing required one; create a missing referenced resource
- **Hover** rebuilt on the completion engine: keys in list items, maps and parameters from other resources (with their source), reference values (whether they exist, a type's parameters), CEL names, Kubernetes fields
- **Go to Definition** for CEL lambda and `forEach` variables, `parameters.x`, `externalRefs` / `applied` ids, `$ref`s, and a Component's parameters into a same-file type
- **Kubernetes resources in templates**: completions and hovers for Deployments, Services, ExternalSecrets, HTTPRoutes, Argo Workflows and more, from the template's `apiVersion` and `kind`
- **Role binding conditions**: complete `resource` and the attributes the condition's actions support, and the names they compare against; warn on attributes the actions don't support
- **Rename** (`F2`) a template's parameter with its CEL uses and the values same-file resources set for it; **Find All References**
- **Signature help** for CEL functions, methods, `oc_*` functions and helpers
- **Inlay hints** with the defaults of the parameters and environment configs you left out
- **Outline**: parameters with their types and defaults, templates with the kind they render
- **CodeLens** above Components (environments, latest build, Open in Portal), ReleaseBindings (ready or why not, logs) and Endpoints (URLs). Settings `openchoreo.codeLens`, `openchoreo.portalUrl`
- Much faster checks and completions in files with many YAML documents
- Fix: `forEach` variables were reported as unknown CEL variables

### Delivery and more

- **Show Rendered Resources** of an environment, and **Compare Rendered Resources With…** another environment, as on the data plane
- **Get Started with OpenChoreo** walkthrough
- **Report Issue…** opens VS Code's issue reporter with the versions and the recent log, secrets removed

## 0.5.0 — 2026-12-01

For OpenChoreo 1.3.x, like 0.4.0. Completions in the bundled language server, much deeper.

- **Completions, much deeper** (bundled language server):
  - CEL completions generated from OpenChoreo v1.3.3's template contexts: variables per kind, typed fields, helper macros with result types, lambda and `forEach` variables, `resource` / `applied` / `externalRefs` where they apply, keys in `['…']`, and methods by type
  - Keys and values through list items, maps (`endpoints.<name>`), `$ref`s and `allOf`/`anyOf`/`oneOf`; whole typed values replaced (`deployment/service`), `{kind, name}` references filled in
  - Parameters and environment configs from the referenced type, workflow or trait for Components, WorkflowRuns, embedded traits, Projects, Resources and all three kinds of release binding; JSON Schema keywords in `openAPIV3Schema`
  - Names from the cluster and the same file, scoped where it matters: releases of the binding's component, components of the project, endpoints of a dependency, keys of a SecretReference, authorization actions
  - Scaffolds for every kind you write by hand
- More references are checked and completed: role bindings, WorkflowRun workflows, project and resource release bindings, secret references; a `kind` next to a name narrows the check to that kind, and names given as `${…}` are not checked

## 0.4.0 — 2026-11-28

For OpenChoreo 1.3.x: the API client, the `occ` it downloads (v1.3.3) and the CRD schemas target 1.3.3, and every API route and `occ` command the new features use is in 1.3.3. Also works with 1.4 milestone control planes; YAML using fields new in 1.4 gets "Unknown property" warnings until the 1.4 release.

### New

- **occ language server**: when the installed occ has `occ lsp`, the extension runs it for Go to Definition across local and cluster resources, CEL and reference suggestions, and pre/post-render validation (by @RukshanRanasinghe2000). Otherwise it uses the bundled server as before. New setting `openchoreo.languageServer` (`auto`, `occ`, `bundled`)
- **Linked components**: the status bar shows the components built from the open folder, matched by git remote and app path through the workflow's repository parameter markers, with actions to build, view logs, open a shell, run locally and open the repository
- **Clone Source** on a component, **Build This Commit** for a linked folder, and after a push, the auto-build for the pushed commit followed in the status bar (`openchoreo.builds.followAfterPush`)
- **Compare Releases…** and **Roll Back…** on releases and deployed environments
- **Debug Against Environment**: launch configurations with an `openchoreo` attribute open `occ remote` tunnels in the background and get the dependency bindings in their `env`; open tunnels show in the status bar (`openchoreo.localDev.keepTunnelsOpen`)
- **Compare with Cluster** for OpenChoreo YAML files and **Compare with Repository** for sidebar resources, diffing desired state without status or server-set metadata
- Resources managed by Flux or Argo CD are badged in the sidebar; saving, applying, promoting, deploying or deleting them through the API asks first and offers **Change in Repository**, which edits the GitOps repository instead. New settings `openchoreo.gitops.mode` and `openchoreo.gitops.allowDirectChanges`
- **OpenChoreo GitOps view** with each declared resource's sync state and cluster-only resources; **Generate Releases in Repository…** and **Promote in Repository…** run occ in file-system mode and offer a branch, commit and pull request
- **Go to Definition** for references between OpenChoreo resources (to the repository file, or the resource on the cluster); reference validation accepts resources declared in the repository

### Improved

- Run Locally and Debug Against Environment ask for the environment name when your role can't list environments
- The extension now activates once VS Code has started, so linked components and the GitOps view appear without opening a YAML file first
- **Change in Repository** saves the repository file (unless it already had unsaved edits) and completes the save without a "Failed to save" error; the sidebar copy shows the cluster again
- Commit and push errors from **Promote in Repository** and **Generate Releases** show git's own message
- Component type completions, reference checks and Go to Definition use the `<workloadType>/<name>` form
- Scaffold previews open as `component.yaml` and `workload.yaml`, Save writes them and opens the files, and **Commit** works (it always failed before)
- The sidebar refreshes after saves, Generate Release, **Refresh Resources** and `openchoreo.autoRefresh` (these did nothing before), and refreshing keeps expanded nodes open instead of collapsing the tree
- The bundled language server handles multi-document YAML (validation, completions, hover and CEL per document, one outline entry per document), completes keys inside nested objects and list items (including `kind`), completes ComponentType parameters, shows object defaults properly, lists schema fields before CEL methods, and shows hover docs for keys in list items
- Workflow run logs are shown in time order (1.4 returned them grouped by step, so lines repeated or went missing)
- Pickers opened from the sidebar no longer close when focus returns to it; Promote, Deploy and Roll Back drafts are clean YAML without status and server fields
- **Compare Releases…** puts the older release on the left; **Run Now** shows only on scheduled tasks; sidebar labels keep their space before descriptions
- Chat hand-offs (Add to Chat, Add YAML to Chat, Troubleshoot, Fix and Summarize with Copilot) are hidden when `chat.disableAIFeatures` is on
- The GitOps view rescans when it first shows, so files created right after startup appear, and deleting a folder removes its rows; **Compare with Repository** shows once in the menu
- Workflow runs the extension starts get short names (`<component>-<8 characters>`)
- Removed an unused snippets file from the package
- Run Locally and Open Shell terminals run `occ` by name when its folder is on the terminal `PATH`, and Reveal App Folder and Clone Source show workspace-relative paths, folder names or `~` paths instead of absolute ones

### Fixed

- The GitOps view and **Compare with Cluster** showed differences for zero values the API leaves out, such as `isProduction: false`, and for server defaults like `gateway: {}`
- Components naming their type as `deployment/service` got a "not found" warning from the bundled language server
- Client-credentials logins (service accounts) showed "Session expired" once the token lapsed; the extension now mints a new token like occ does
- With `openchoreo.configPath` set to another `.openchoreo/config`, the occ commands the extension runs now use that login
- On OpenChoreo 1.4, workflow runs showed no status icon or phase (1.4 reports them as conditions), and failed runs had no **Troubleshoot with Copilot**
- Lists stopped at the API's first page of 20 items, so larger namespaces had missing tree items and completions and false "not found" warnings
- The **Create Component** scaffold and **Scaffold Component from this Project** wrote component types and workflows the API rejects; they now reference a `ClusterComponentType` as `<workloadType>/<name>` (e.g. `deployment/service`) and a `ClusterWorkflow`, with the repository taken from the folder's git remote
- Completions for objects and arrays were indented twice
- With an expired stored token, simultaneous requests at startup could each try to refresh it, and one failed refresh left the sidebar and status bar on "Session expired"; refreshes are now shared and retried once

## 0.3.0 — 2026-11-18

AI release; also includes the 0.2.1 rename to **OpenChoreo for VS Code**.

- MCP servers renamed to match the OpenChoreo skills: `openchoreo-cp` (developer toolsets) and opt-in `openchoreo-pe` (platform-engineer toolset), so neither goes over the 128-tool chat limit. Choose toolsets with `openchoreo.mcp.toolsets`; turn on `openchoreo.mcp.platformEngineerTools` for the platform-engineer tools that were previously offered by default
- Register the observer (`openchoreo-obs`) and SRE agent (`openchoreo-sre`) MCP servers, discovered from the namespace's environments or the platform metadata; override with `openchoreo.mcp.observerUrl` / `openchoreo.mcp.sreAgentUrl`
- Ship the official OpenChoreo agent skills (github.com/openchoreo/skills, mirrored at a pinned commit), **OpenChoreo Developer** and **OpenChoreo Platform Engineer** custom agents, and instructions for OpenChoreo resource YAML
- Add the extension-managed occ binary to the integrated terminal's `PATH`
- Chat tools for agents: **Validate OpenChoreo YAML** (`#openchoreoValidate`), **Get OpenChoreo Context** (`#openchoreoContext`) and **Scaffold OpenChoreo Resource** (`#openchoreoScaffold`)
- **Troubleshoot with Copilot** on failed workflow runs and deployments, a **Fix with Copilot** quick fix for OpenChoreo validation problems, and **Summarize with Copilot** for runtime logs; **Add YAML to Chat** now attaches the resource instead of pasting it
- Register the MCP servers in Cursor through its MCP API, and add **OpenChoreo: Use with Other AI Agents…** with setup commands for Claude Code and the skills
- Fix: the occ CLI was reported missing when `occ version` took over 3 seconds (it also asks the server for its version)

## 0.2.1 — 2026-11-17

- Rename to **OpenChoreo for VS Code** with the standard OpenChoreo icon; the extension ID (`KavithLokuhewage.openchoreo-unofficial`) is unchanged, so existing installs keep updating
- Drop the first-run disclaimer popup; the README notes the extension is community-maintained

## 0.2.0 — 2026-11-16

Targets OpenChoreo 1.3 (works with 1.4 milestones).

- Depend on `@openchoreo/openchoreo-client-node` from public npm (^1.3.3) instead of a local checkout, so the extension builds anywhere
- Bump the managed `occ` CLI to v1.3.3; Windows now gets the "install manually" path (OpenChoreo publishes no Windows `occ` asset)
- Read the control plane's version from `/version`; show server and CLI versions in the status bar tooltip
- Language server recognises every OpenChoreo 1.3 kind (plus the 1.4 additions) and drops removed legacy kinds (Organization, Release, API, APIBinding, APIClass, ConfigurationGroup)
- CI workflow (build, lint, test, package) and unit tests for the extension package
- One kind registry (`src/kinds/registry.ts`, generated from the OpenChoreo 1.3.3 API spec) now drives API routes, delete permissions, editability and the language-server feed; routes are type-checked against the client
- Editing and saving ProjectType, ClusterProjectType, ProjectReleaseBinding and alert notification channel YAML now works
- Fix role nodes mapping to non-existent kinds (`NamespaceRole`, `ClusterRole`, …) instead of `AuthzRole` / `ClusterAuthzRole`
- CRD schemas are generated from the OpenChoreo v1.3.3 CRDs (`scripts/generate-schemas.mjs`): all 37 kinds covered (was 17); unknown fields the API server would prune are flagged; zero false warnings across the official v1.3.3 samples
- Completions for Project `spec.parameters` (from its ProjectType) and Resource `spec.parameters` (from its ResourceType); trait parameters now come from the trait under the cursor
- References accept cluster-scoped targets (ClusterComponentType, ClusterDataPlane, …) and are only checked when every target kind could be listed, so missing permissions no longer cause false "not found" warnings
- CEL variable checks apply only to ComponentType/Trait templates
- **Run Locally Against Environment** (`occ remote`, OpenChoreo 1.3+): from a `workload.yaml` or `.openchoreo/` folder, open a shell wired to an environment's real dependencies, or keep tunnels open and print the environment for a debugger
- **Open Shell** (`occ component exec`, 1.3+) and **View Runtime Logs** (observer logs query, last 15 min–24 h with an optional text filter) on components and their environments
- **Run Now** for scheduled-task (cronjob) components from a release binding (1.3+)
- Project Types and Cluster Project Types in the platform trees, Project Bindings under each project, and create templates for both type kinds (1.3)
- New Project scaffolds include the `spec.type` reference that OpenChoreo 1.3 requires
- Fix hover showing nothing for a key that follows a sibling with nested fields (e.g. `deploymentPipelineRef` after `type:`)
- End-to-end tests in a real VS Code instance (`pnpm test:e2e`), run in CI and before every release; tagged releases build, test and publish automatically

## 0.1.1 — 2026-05-18

- Support OpenChoreo clusters with authentication disabled — extension probes the control plane's RFC 9728 metadata and connects without a Bearer token when auth is off
- Auto-download `occ` CLI on first run with consent, into extension global storage, with SHA-256 verification
- Add `openchoreo.downloadCli` command and an `openchoreo.cliPath` setting for custom binary paths
- Show an "auth disabled" badge in the sidebar header and suffix the status bar with an unlock icon on auth-disabled clusters
- Stop reporting "Session expired" in the status bar when no token is required
- Include component context in "Add to Chat" / "Add YAML to Chat" prefixes for resources nested under a component (Workload, WorkflowRun, ReleaseBinding, ComponentRelease)
- Fix MCP tool list being empty on auth-disabled clusters (append `?filterByAuthz=false` and omit the Authorization header)
- Prewarm the security-disabled probe at activation so the MCP server registers on first query
- Prompt the user once to start the MCP server from the command palette (VS Code requires manual start on first registration)

## 0.1.0 — 2026-05-18

Initial unofficial release.

- Sidebar resource explorer: Projects, Namespace Resources, Cluster Resources
- `occ` CLI login flow, context/namespace switching, logout
- Scaffold OpenChoreo manifests from a source project (Node, Go, JVM, Python, Dockerfile)
- "Add to Chat" and "Add YAML to Chat" for any tree node
- Generate release, trigger build, deploy to environment
- MCP server registration for Copilot Chat
- CRD editing with intelligent completions via the bundled language server
