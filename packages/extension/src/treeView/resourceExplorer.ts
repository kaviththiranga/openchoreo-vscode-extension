// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { lineOf, listReleaseLines, MAIN_LINE } from '../services/releaseLines';
import { kindSpecForNode, PARENT_SEPARATOR } from '../kinds/registry';
import { fetchKindNodes } from './kindList';
import * as vscode from 'vscode';
import { OccConfigAuthProvider } from '../auth/authProvider';
import type { ApiClientManager } from '../api/apiClient';
import type { CapabilityService } from '../services/capabilityService';
import type { WorkflowRunService } from '../services/workflowRunService';
import type {
  ReleaseBindingService,
  ResourceNode,
} from '../services/releaseBindingService';
import type { ResourceNodeData, ResourceNodeType } from './types';
import { workflowRunPhase } from './runPhase';
import { markGitOps, toTreeItem } from './shared';
import { ownerExtra, ownerFromExtra } from '../gitops/managed';
import { stringify } from 'yaml';

type Client = NonNullable<
  Awaited<ReturnType<ApiClientManager['getClient']>>
>;

export class ResourceExplorerProvider
  implements vscode.TreeDataProvider<ResourceNodeData>
{
  private onDidChangeTreeDataEmitter = new vscode.EventEmitter<
    ResourceNodeData | undefined | void
  >();
  readonly onDidChangeTreeData = this.onDidChangeTreeDataEmitter.event;

  constructor(
    private readonly authProvider: OccConfigAuthProvider,
    private readonly apiClientManager: ApiClientManager,
    private readonly capabilityService: CapabilityService,
    private readonly workflowRunService: WorkflowRunService,
    private readonly releaseBindingService: ReleaseBindingService,
  ) {
    authProvider.onDidChangeSession(() => this.refresh());
  }

  /** Active incidents of a component (OpenChoreo 1.4 observer), for a badge on its row. */
  incidentCount?: (namespace: string, project: string, component: string) => number;

  refresh(): void {
    this.onDidChangeTreeDataEmitter.fire();
  }

  getTreeItem(element: ResourceNodeData): vscode.TreeItem {
    return toTreeItem(element);
  }

  async getChildren(
    element?: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    if (!element) {
      return this.getRootNodes();
    }
    if (element.childrenMode === 'preloaded') {
      return element.children ?? [];
    }
    if (element.childrenMode === 'lazy') {
      return this.fetchLazyChildren(element);
    }
    return [];
  }

  private async getRootNodes(): Promise<ResourceNodeData[]> {
    const session = this.authProvider.getSession();
    if (!session) {
      return [
        {
          label: 'Not connected. Run "occ login" to authenticate.',
          type: 'no-connection',
          contextValue: 'no-connection',
          childrenMode: 'none',
        },
      ];
    }

    const contextInfo = this.authProvider.getContextInfo();
    if (!contextInfo?.namespace) {
      return [
        {
          label: 'No namespace selected. Click $(globe) to select one.',
          type: 'no-connection',
          contextValue: 'no-connection',
          childrenMode: 'none',
        },
      ];
    }

    try {
      const client = await this.apiClientManager.getClient();
      if (!client) {
        return [
          {
            label: 'Session expired. Run "occ login" to re-authenticate.',
            type: 'no-connection',
            contextValue: 'no-connection',
            childrenMode: 'none',
          },
        ];
      }

      const ns = contextInfo.namespace;

      // Ensure RBAC capabilities are loaded for this namespace
      await this.capabilityService.ensureLoaded(ns);

      const { data, error } = await client.GET(
        '/api/v1/namespaces/{namespaceName}/projects',
        { params: { path: { namespaceName: ns } } },
      );

      if (error) {
        throw new Error('Failed to fetch projects');
      }

      const projectItems = data?.items ?? [];
      if (projectItems.length === 0) {
        return [
          {
            label: 'No projects',
            type: 'empty',
            contextValue: 'empty',
            childrenMode: 'none',
          },
        ];
      }

      return projectItems.map((p) => {
        const isDeleting = !!(p as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
        return markGitOps({
          label: (p.metadata?.name as string),
          type: 'project' as const,
          contextValue: isDeleting ? 'project' : this.resolveContextValue('project'),
          description: isDeleting ? '(deleting)' : undefined,
          namespace: ns,
          project: p.metadata?.name as string,
          resourceName: p.metadata?.name as string,
          childrenMode: 'lazy' as const,
          lazyChildrenKey: 'project-children',
        }, p.metadata);
      });
    } catch (error) {
      return [
        {
          label: `Error: ${error instanceof Error ? error.message : 'Failed to fetch resources'}`,
          type: 'no-connection',
          contextValue: 'no-connection',
          childrenMode: 'none',
        },
      ];
    }
  }

  private async fetchLazyChildren(
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    try {
      const client = await this.apiClientManager.getClient();
      if (!client) {
        return [];
      }

      switch (element.lazyChildrenKey) {
        case 'project-children':
          return this.fetchProjectChildren(client, element);
        case 'component-children':
          return this.buildComponentChildren(client, element);
        case 'workflow-runs':
          return this.fetchWorkflowRuns(client, element);
        case 'component-releases':
          return this.fetchComponentReleases(client, element);
        case 'release-bindings':
          return this.fetchReleaseBindings(client, element);
        case 'project-resources':
          return this.fetchProjectResources(client, element);
        case 'resource-children':
          return this.buildResourceChildren(element);
        case 'resource-releases':
          return this.fetchResourceReleases(client, element);
        case 'project-release-bindings':
          return fetchKindNodes(client, 'ProjectReleaseBinding', {
            namespace: element.namespace!,
            query: { project: element.project! },
            contextValueFor: (t) => this.resolveContextValue(t),
            nodeExtras: { project: element.project },
          });
        case 'resource-release-bindings':
          return this.fetchResourceReleaseBindings(client, element);
        case 'project-endpoints':
          return this.fetchEndpoints(client, element);
        case 'endpoint-bindings':
          return this.fetchEndpointBindings(client, element);
        case 'workflow-run-steps':
          return this.fetchWorkflowRunSteps(element);
        case 'k8s-resource-tree':
          return this.fetchK8sResourceTree(element);
        default:
          return [];
      }
    } catch {
      return [
        {
          label: 'Failed to load',
          type: 'empty',
          contextValue: 'empty',
          childrenMode: 'none',
        },
      ];
    }
  }

  /** Types that support creating child resources via inline "+" button. */
  private static readonly CREATABLE_TYPES: ReadonlySet<ResourceNodeType> =
    new Set(['project']);

  private resolveContextValue(type: ResourceNodeType): string {
    let value: string = type;
    if (kindSpecForNode(type)?.update) {
      value += '_editable';
    }
    if (this.capabilityService.canDelete(type)) {
      value += '_deletable';
    }
    if (ResourceExplorerProvider.CREATABLE_TYPES.has(type)) {
      value += '_creatable';
    }
    return value;
  }

  private async fetchProjectChildren(
    client: Client,
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const ns = element.namespace!;
    const proj = element.project!;
    const children: ResourceNodeData[] = [];

    // Fetch deployment pipelines for this project
    const { data: pipelineData } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/deploymentpipelines',
      { params: { path: { namespaceName: ns }, query: { labelSelector: `openchoreo.dev/project=${proj}` } } },
    );

    const pipelines = pipelineData?.items ?? [];
    for (const pipeline of pipelines) {
      const pipelineName = pipeline.metadata?.name as string;
      const isDeleting = !!(pipeline as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      children.push({
        label: pipelineName ?? 'deployment-pipeline',
        type: 'deployment-pipeline',
        contextValue: isDeleting ? 'deployment-pipeline' : this.resolveContextValue('deployment-pipeline'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        project: proj,
        resourceName: pipelineName ?? 'deployment-pipeline',
        childrenMode: 'none',
      });
    }

    // Fetch components for this project
    const { data: componentsData } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/components',
      { params: { path: { namespaceName: ns }, query: { project: proj } } },
    );

    const componentItems = componentsData?.items ?? [];
    for (const comp of componentItems) {
      const compName = comp.metadata?.name as string;
      const isDeleting = !!(comp as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      const hasWorkflow = !!(comp as { spec?: { workflow?: { name?: string } } })?.spec?.workflow?.name;
      let cv = isDeleting ? 'component' : this.resolveContextValue('component');
      if (hasWorkflow) cv += '_buildable';
      const incidents = this.incidentCount?.(ns, proj, compName) ?? 0;
      children.push(markGitOps({
        label: compName,
        type: 'component',
        contextValue: cv,
        description: isDeleting ? '(deleting)' : incidents ? `⚠ ${incidents} active incident${incidents === 1 ? '' : 's'}` : undefined,
        ...(incidents ? { tooltip: 'Right-click → Show Incidents' } : {}),
        namespace: ns,
        project: proj,
        component: compName,
        resourceName: compName,
        childrenMode: 'lazy',
        lazyChildrenKey: 'component-children',
      }, comp.metadata, element.extra));
    }

    // Fetch resources for this project. Silently skip the branch if the
    // cluster's API doesn't yet expose /resources (older controller).
    try {
      const { data: resourcesData, error: resourcesError } = await client.GET(
        '/api/v1/namespaces/{namespaceName}/resources',
        { params: { path: { namespaceName: ns }, query: { project: proj } } },
      );
      if (!resourcesError && resourcesData) {
        const count = resourcesData.items?.length ?? 0;
        children.push({
          label: `Resources (${count})`,
          type: 'resource-category',
          contextValue: 'resource-category',
          namespace: ns,
          project: proj,
          childrenMode: 'lazy',
          lazyChildrenKey: 'project-resources',
        });
      }
    } catch {
      // No /resources endpoint on this control plane — keep the rest of the tree intact.
    }

    // Project release bindings (OpenChoreo 1.3+): the project's per-environment
    // deployment of its ProjectType resources. Skipped on older control planes.
    try {
      const { data: bindingData, error: bindingError } = await client.GET(
        '/api/v1/namespaces/{namespaceName}/projectreleasebindings',
        { params: { path: { namespaceName: ns }, query: { project: proj } } },
      );
      const count = bindingData?.items?.length ?? 0;
      if (!bindingError && count > 0) {
        children.push({
          label: `Project Bindings (${count})`,
          type: 'resource-category',
          contextValue: 'resource-category',
          icon: 'project-release-binding',
          namespace: ns,
          project: proj,
          childrenMode: 'lazy',
          lazyChildrenKey: 'project-release-bindings',
        });
      }
    } catch {
      // No /projectreleasebindings endpoint on this control plane.
    }

    // Endpoints (OpenChoreo 1.4+): the project's routes to its components.
    try {
      const { data: endpointData, error: endpointError } = await client.GET(
        '/api/v1/namespaces/{namespaceName}/endpoints' as never,
        { params: { path: { namespaceName: ns }, query: { project: proj } } } as never,
      ) as { data?: { items?: unknown[] }; error?: unknown };
      const count = endpointData?.items?.length ?? 0;
      if (!endpointError && count > 0) {
        children.push({
          label: `Endpoints (${count})`,
          type: 'resource-category',
          contextValue: 'resource-category',
          icon: 'endpoint',
          namespace: ns,
          project: proj,
          childrenMode: 'lazy',
          lazyChildrenKey: 'project-endpoints',
        });
      }
    } catch {
      // No /endpoints on this control plane.
    }

    if (children.length === 0) {
      return [
        {
          label: 'No resources',
          type: 'empty',
          contextValue: 'empty',
          childrenMode: 'none',
        },
      ];
    }

    return children;
  }

  private async buildComponentChildren(
    client: Client,
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const base = {
      namespace: element.namespace,
      project: element.project,
      component: element.component,
    };
    const ns = element.namespace!;
    const compName = element.component!;

    // Fetch component to check if it has a CI workflow
    const { data: compData } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/components/{componentName}',
      { params: { path: { namespaceName: ns, componentName: compName } } },
    );
    const compSpec = (compData as { spec?: { workflow?: { name?: string }; componentType?: { name?: string } } } | undefined)?.spec;
    const hasWorkflow = !!compSpec?.workflow?.name;
    // `<workloadType>/<name>`; cronjob components can be run on demand from their bindings.
    const workloadType = compSpec?.componentType?.name?.split('/')[0];

    // Fetch workload for this component
    const { data: workloadData } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/workloads',
      { params: { path: { namespaceName: ns }, query: { component: compName } } },
    );
    const workloads = workloadData?.items ?? [];
    const workload = workloads[0];

    const children: ResourceNodeData[] = [];

    // 1. Workload — direct child (first, most important)
    if (workload) {
      const wlName = (workload.metadata?.name as string) ?? 'unknown';
      const isDeleting = !!(workload as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      children.push(markGitOps({
        label: 'Workload',
        type: 'workload',
        contextValue: isDeleting ? 'workload' : this.resolveContextValue('workload'),
        description: isDeleting ? `${wlName} (deleting)` : wlName,
        ...base,
        resourceName: wlName,
        childrenMode: 'none',
      }, workload.metadata, element.extra));
    } else {
      children.push({
        label: 'Workload',
        type: 'workload',
        contextValue: 'workload_placeholder',
        description: hasWorkflow ? '(pending build)' : '(not created)',
        ...base,
        childrenMode: 'none',
      });
    }

    // 2. Workflow Runs (only if component has a CI workflow)
    if (hasWorkflow) {
      children.push({
        label: 'Workflow Runs',
        type: 'component-category',
        icon: 'workflow-run',
        contextValue: 'component-category',
        ...base,
        childrenMode: 'lazy',
        lazyChildrenKey: 'workflow-runs',
      });
    }

    // 3. Releases
    children.push({
      label: 'Releases',
      type: 'component-category',
      icon: 'component-release',
      contextValue: 'component-category',
      ...base,
      childrenMode: 'lazy',
      lazyChildrenKey: 'component-releases',
    });

    // 4. Release Bindings
    children.push({
      label: 'Release Bindings',
      icon: 'release-binding',
      type: 'component-category',
      contextValue: 'component-category',
      ...base,
      extra: { ...ownerExtra(ownerFromExtra(element.extra)), ...(workloadType ? { workloadType } : {}) },
      childrenMode: 'lazy',
      lazyChildrenKey: 'release-bindings',
    });

    return children;
  }

  private async fetchWorkflowRuns(
    client: Client,
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/workflowruns',
      {
        params: {
          path: { namespaceName: element.namespace! },
          query: {
            labelSelector: `openchoreo.dev/project=${element.project!},openchoreo.dev/component=${element.component!}`,
          },
        },
      },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [{ label: 'No workflow runs', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      const phase = workflowRunPhase((item as { status?: Parameters<typeof workflowRunPhase>[0] }).status);
      return {
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'workflow-run' as const,
        contextValue: 'workflow-run',
        description: isDeleting ? (phase ? `(deleting) ${phase}` : '(deleting)') : phase,
        statusPhase: phase,
        namespace: element.namespace,
        project: element.project,
        component: element.component,
        resourceName: item.metadata?.name as string,
        childrenMode: 'lazy' as const,
        lazyChildrenKey: 'workflow-run-steps',
      };
    });
  }

  private async fetchComponentReleases(
    client: Client,
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/componentreleases',
      {
        params: {
          path: { namespaceName: element.namespace! },
          query: {
            component: element.component!,
          },
        },
      },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [{ label: 'No releases', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      const line = lineOf(item);
      return {
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'component-release' as const,
        contextValue: 'component-release',
        // Releases of a release line (OpenChoreo 1.4) show it; deploying one targets that line.
        description: isDeleting ? '(deleting)' : line !== MAIN_LINE ? line : undefined,
        namespace: element.namespace,
        project: element.project,
        component: element.component,
        resourceName: item.metadata?.name as string,
        ...(line !== MAIN_LINE ? { extra: { releaseLine: line } } : {}),
        childrenMode: 'none' as const,
      };
    });
  }

  private async fetchReleaseBindings(
    client: Client,
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const ns = element.namespace!;
    const project = element.project!;
    const component = element.component!;

    // Fetch bindings, project, and pipeline in parallel
    const releaseLines = listReleaseLines(client, ns, component);
    const [bindingsRes, projectRes] = await Promise.all([
      client.GET('/api/v1/namespaces/{namespaceName}/releasebindings', {
        params: { path: { namespaceName: ns }, query: { component } },
      }),
      client.GET('/api/v1/namespaces/{namespaceName}/projects/{projectName}', {
        params: { path: { namespaceName: ns, projectName: project } },
      }),
    ]);

    const bindings = bindingsRes.data?.items ?? [];
    // Run Now (a CronJob's job on demand) applies only to scheduled tasks.
    const bindingContext = (isDeleting: boolean, suffix = '') =>
      isDeleting
        ? 'release-binding'
        : `${this.resolveContextValue('release-binding')}${suffix}${element.extra?.workloadType === 'cronjob' ? '_scheduled' : ''}`;
    const metaByName = new Map(bindings.map((b) => [b.metadata?.name as string, b.metadata]));
    const mark = (n: ResourceNodeData) =>
      n.type === 'release-binding' || n.type === 'release-binding-placeholder'
        ? markGitOps(n, n.resourceName ? metaByName.get(n.resourceName) : undefined, element.extra)
        : n;
    const pipelineName = (projectRes.data as { spec?: { deploymentPipelineRef?: { name?: string } } })
      ?.spec?.deploymentPipelineRef?.name;

    // Get pipeline environments in topological order
    let envOrder: string[] = [];
    let promotionTargets: Record<string, string[]> = {};
    if (pipelineName) {
      const pipelineRes = await client.GET(
        '/api/v1/namespaces/{namespaceName}/deploymentpipelines/{deploymentPipelineName}',
        { params: { path: { namespaceName: ns, deploymentPipelineName: pipelineName } } },
      );
      const paths = (pipelineRes.data as { spec?: { promotionPaths?: Array<{ sourceEnvironmentRef: { name: string }; targetEnvironmentRefs: Array<{ name: string }> }> } })
        ?.spec?.promotionPaths ?? [];

      // Build adjacency list and compute topological order
      const targets = new Set<string>();
      for (const p of paths) {
        const tNames = p.targetEnvironmentRefs.map(t => t.name);
        promotionTargets[p.sourceEnvironmentRef.name] = tNames;
        for (const t of tNames) targets.add(t);
      }
      // Kahn's algorithm
      const sources = new Set(paths.map(p => p.sourceEnvironmentRef.name));
      const allEnvs = new Set([...sources, ...targets]);
      const inDegree: Record<string, number> = {};
      for (const e of allEnvs) inDegree[e] = 0;
      for (const p of paths) {
        for (const t of p.targetEnvironmentRefs) inDegree[t.name] = (inDegree[t.name] ?? 0) + 1;
      }
      const queue = [...allEnvs].filter(e => inDegree[e] === 0);
      while (queue.length > 0) {
        const env = queue.shift()!;
        envOrder.push(env);
        for (const t of (promotionTargets[env] ?? [])) {
          inDegree[t]--;
          if (inDegree[t] === 0) queue.push(t);
        }
      }
    }

    const lines = await releaseLines;
    const allLines = [...new Set([...(lines ?? [MAIN_LINE]), ...bindings.map(lineOf)])];
    const build = (own: typeof bindings, line?: string) =>
      this.bindingNodes(own, envOrder, promotionTargets, element, bindingContext, line).map(mark);
    if (allLines.length <= 1) return build(bindings);

    // Release lines (OpenChoreo 1.4): each line deploys on its own, one binding per environment.
    return allLines.map((line) => {
      const own = bindings.filter((b) => lineOf(b) === line);
      const deployed = own.map((b) => (b as { spec?: { environment?: string } }).spec?.environment).filter(Boolean);
      const isMain = line === MAIN_LINE;
      return {
        label: line,
        type: isMain ? 'component-category' as const : 'release-line' as const,
        icon: 'release-line',
        contextValue: isMain ? 'component-category' : this.resolveContextValue('release-line'),
        description: deployed.length ? deployed.join(', ') : '(not deployed)',
        tooltip: isMain ? 'The main line: the component\'s own configuration.' : `Release line ${line}`,
        namespace: ns,
        project,
        component,
        ...(isMain ? {} : { resourceName: `${component}${PARENT_SEPARATOR}${line}` }),
        extra: { ...element.extra, releaseLine: line },
        childrenMode: 'preloaded' as const,
        children: build(own, line),
      };
    });
  }

  /** Bindings of one line, merged with the pipeline's environments in promotion order. */
  private bindingNodes(
    bindings: Array<{ metadata?: Record<string, unknown>; spec?: unknown }>,
    envOrder: string[],
    promotionTargets: Record<string, string[]>,
    element: ResourceNodeData,
    bindingContext: (isDeleting: boolean, suffix?: string) => string,
    line?: string,
  ): ResourceNodeData[] {
    const ns = element.namespace!;
    const project = element.project!;
    const component = element.component!;
    const lineExtra: Record<string, string> = line && line !== MAIN_LINE ? { releaseLine: line } : {};

    // Build a map of environment → binding
    const bindingByEnv: Record<string, typeof bindings[0]> = {};
    for (const b of bindings) {
      const env = (b as { spec?: { environment?: string } }).spec?.environment;
      if (env) bindingByEnv[env] = b;
    }

    // If no pipeline, fall back to showing only existing bindings
    if (envOrder.length === 0) {
      if (bindings.length === 0) {
        return [{ label: line ? 'Not deployed' : 'No release bindings', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
      }
      return bindings.map((item) => {
        const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
        return {
          label: (item.metadata?.name as string) ?? 'unknown',
          type: 'release-binding' as const,
          contextValue: bindingContext(isDeleting),
          description: isDeleting ? '(deleting)' : undefined,
          namespace: ns,
          project,
          component,
          resourceName: item.metadata?.name as string,
          extra: lineExtra,
          childrenMode: 'lazy' as const,
          lazyChildrenKey: 'k8s-resource-tree',
        };
      });
    }

    // Merge pipeline environments with bindings
    const nodes: ResourceNodeData[] = [];
    for (const env of envOrder) {
      const binding = bindingByEnv[env];
      if (binding) {
        const isDeleting = !!(binding as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
        const releaseName = (binding as { spec?: { releaseName?: string } }).spec?.releaseName;
        const targets = promotionTargets[env] ?? [];
        nodes.push({
          label: env,
          type: 'release-binding',
          contextValue: bindingContext(isDeleting, '_promotable'),
          description: isDeleting ? '(deleting)' : releaseName ?? undefined,
          namespace: ns,
          project,
          component,
          resourceName: (binding.metadata?.name as string) ?? 'unknown',
          extra: {
            ...lineExtra,
            environment: env,
            releaseName: releaseName ?? '',
            ...(targets.length > 0 ? { promotionTargets: targets.join(',') } : {}),
          },
          childrenMode: 'lazy' as const,
          lazyChildrenKey: 'k8s-resource-tree',
        });
      } else {
        // Inactive environment — no binding yet
        nodes.push({
          label: env,
          type: 'release-binding-placeholder',
          contextValue: 'release-binding-placeholder_deployable',
          description: '(not deployed)',
          namespace: ns,
          project,
          component,
          extra: { ...lineExtra, environment: env },
          childrenMode: 'none',
        });
      }
    }

    // Add any bindings for environments not in the pipeline (edge case)
    for (const b of bindings) {
      const env = (b as { spec?: { environment?: string } }).spec?.environment;
      if (env && !envOrder.includes(env)) {
        const isDeleting = !!(b as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
        nodes.push({
          label: (b.metadata?.name as string) ?? 'unknown',
          type: 'release-binding',
          contextValue: bindingContext(isDeleting),
          description: isDeleting ? '(deleting)' : undefined,
          namespace: ns,
          project,
          component,
          resourceName: (b.metadata?.name as string) ?? 'unknown',
          childrenMode: 'lazy' as const,
          lazyChildrenKey: 'k8s-resource-tree',
        });
      }
    }

    return nodes;
  }

  private async fetchEndpoints(client: Client, element: ResourceNodeData): Promise<ResourceNodeData[]> {
    const ns = element.namespace!;
    const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/endpoints' as never, {
      params: { path: { namespaceName: ns }, query: { project: element.project! } },
    } as never) as { data?: { items?: EndpointItem[] } };
    const items = data?.items ?? [];
    if (items.length === 0) return [{ label: 'No endpoints', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
    return items.map((item) => {
      const name = item.metadata?.name ?? 'unknown';
      const isDeleting = !!item.metadata?.deletionTimestamp;
      return markGitOps({
        label: name,
        type: 'endpoint' as const,
        contextValue: isDeleting ? 'endpoint' : this.resolveContextValue('endpoint'),
        description: isDeleting ? '(deleting)' : endpointSummary(item),
        tooltip: item.spec?.type?.name ? `${item.spec.type.kind ?? 'EndpointType'} ${item.spec.type.name}` : undefined,
        namespace: ns,
        project: element.project,
        resourceName: name,
        childrenMode: 'lazy' as const,
        lazyChildrenKey: 'endpoint-bindings',
      }, item.metadata, element.extra);
    });
  }

  private async fetchEndpointBindings(client: Client, element: ResourceNodeData): Promise<ResourceNodeData[]> {
    const ns = element.namespace!;
    const { data } = await client.GET('/api/v1/namespaces/{namespaceName}/endpointreleasebindings' as never, {
      params: { path: { namespaceName: ns }, query: { endpoint: element.resourceName! } },
    } as never) as { data?: { items?: EndpointBindingItem[] } };
    const items = data?.items ?? [];
    if (items.length === 0) return [{ label: 'Not deployed', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
    return items.map((item) => {
      const name = item.metadata?.name ?? 'unknown';
      const url = endpointUrl(item.status?.urls);
      return markGitOps({
        label: item.spec?.environment ?? name,
        type: 'endpoint-release-binding' as const,
        contextValue: item.metadata?.deletionTimestamp ? 'endpoint-release-binding' : this.resolveContextValue('endpoint-release-binding'),
        description: url ?? item.spec?.endpointRelease,
        tooltip: url ? `${url}\n${item.spec?.endpointRelease ?? ''}` : undefined,
        namespace: ns,
        project: element.project,
        resourceName: name,
        ...(url ? { extra: { url } } : {}),
        childrenMode: 'none' as const,
      }, item.metadata, element.extra);
    });
  }

  private async fetchProjectResources(
    client: Client,
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const ns = element.namespace!;
    const proj = element.project!;

    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/resources',
      { params: { path: { namespaceName: ns }, query: { project: proj } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [{ label: 'No resources', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
    }

    return items.map((item) => {
      const name = (item.metadata?.name as string) ?? 'unknown';
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      const typeRef = (item as { spec?: { type?: { name?: string } } }).spec?.type?.name;
      return {
        label: name,
        type: 'resource' as const,
        contextValue: isDeleting ? 'resource' : this.resolveContextValue('resource'),
        description: isDeleting ? (typeRef ? `${typeRef} (deleting)` : '(deleting)') : typeRef,
        namespace: ns,
        project: proj,
        resourceName: name,
        childrenMode: 'lazy' as const,
        lazyChildrenKey: 'resource-children',
      };
    });
  }

  private buildResourceChildren(
    element: ResourceNodeData,
  ): ResourceNodeData[] {
    const base = {
      namespace: element.namespace,
      project: element.project,
      resourceName: element.resourceName,
    };
    return [
      {
        label: 'Releases',
        type: 'resource-category',
        icon: 'resource-release',
        contextValue: 'resource-category',
        ...base,
        childrenMode: 'lazy',
        lazyChildrenKey: 'resource-releases',
      },
      {
        label: 'Release Bindings',
        type: 'resource-category',
        icon: 'resource-release-binding',
        contextValue: 'resource-category',
        ...base,
        childrenMode: 'lazy',
        lazyChildrenKey: 'resource-release-bindings',
      },
    ];
  }

  private async fetchResourceReleases(
    client: Client,
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/resourcereleases',
      {
        params: {
          path: { namespaceName: element.namespace! },
          query: { resource: element.resourceName! },
        },
      },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [{ label: 'No releases', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return {
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'resource-release' as const,
        contextValue: 'resource-release',
        description: isDeleting ? '(deleting)' : undefined,
        namespace: element.namespace,
        project: element.project,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      };
    });
  }

  private async fetchResourceReleaseBindings(
    client: Client,
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/resourcereleasebindings',
      {
        params: {
          path: { namespaceName: element.namespace! },
          query: { resource: element.resourceName! },
        },
      },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [{ label: 'No release bindings', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      const env = (item as { spec?: { environment?: string } }).spec?.environment;
      return {
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'resource-release-binding' as const,
        contextValue: this.resolveContextValue('resource-release-binding'),
        description: isDeleting ? (env ? `${env} (deleting)` : '(deleting)') : env,
        namespace: element.namespace,
        project: element.project,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      };
    });
  }

  private async fetchWorkflowRunSteps(
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const status = await this.workflowRunService.getStatus(
      element.namespace!,
      element.resourceName!,
    );

    if (!status?.steps?.length) {
      return [
        { label: 'No steps available', type: 'empty', contextValue: 'empty', childrenMode: 'none' },
      ];
    }

    return status.steps.map((step) => {
      let desc = step.phase;
      if (step.startedAt && step.finishedAt) {
        const dur = new Date(step.finishedAt).getTime() - new Date(step.startedAt).getTime();
        const secs = Math.round(dur / 1000);
        desc = secs >= 60 ? `${step.phase} (${Math.floor(secs / 60)}m${secs % 60}s)` : `${step.phase} (${secs}s)`;
      }
      return {
        label: step.name,
        type: 'workflow-run-step' as const,
        contextValue: 'workflow-run-step',
        description: desc,
        statusPhase: step.phase,
        namespace: element.namespace,
        project: element.project,
        component: element.component,
        resourceName: element.resourceName,
        extra: { taskName: step.name },
        childrenMode: 'none' as const,
      };
    });
  }

  private async fetchK8sResourceTree(
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    const tree = await this.releaseBindingService.getK8sResourceTree(
      element.namespace!,
      element.resourceName!,
    );

    if (!tree?.renderedReleases?.length) {
      return [
        { label: 'No deployed resources', type: 'empty', contextValue: 'empty', childrenMode: 'none' },
      ];
    }

    const results: ResourceNodeData[] = [];
    for (const release of tree.renderedReleases) {
      const k8sNodes = this.buildK8sTree(
        release.nodes,
        element.resourceName!,
        element.namespace!,
      );
      if (tree.renderedReleases.length === 1) {
        // Single release — flatten (no grouping node)
        results.push(...k8sNodes);
      } else {
        results.push({
          label: `${release.name} (${release.targetPlane})`,
          type: 'k8s-rendered-release',
          contextValue: 'k8s-rendered-release',
          namespace: element.namespace,
          childrenMode: 'preloaded',
          children: k8sNodes,
        });
      }
    }

    return results.length > 0
      ? results
      : [{ label: 'No deployed resources', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
  }

  private buildK8sTree(
    nodes: ResourceNode[],
    rbName: string,
    ns: string,
  ): ResourceNodeData[] {
    const byUid = new Map<string, ResourceNode>();
    for (const n of nodes) byUid.set(n.uid, n);

    const childMap = new Map<string, ResourceNode[]>();
    const rootNodes: ResourceNode[] = [];

    for (const n of nodes) {
      const parentInTree = n.parentRefs?.find((pr) => byUid.has(pr.uid));
      if (parentInTree) {
        const children = childMap.get(parentInTree.uid) ?? [];
        children.push(n);
        childMap.set(parentInTree.uid, children);
      } else {
        rootNodes.push(n);
      }
    }

    const toNodeData = (n: ResourceNode): ResourceNodeData => {
      const children = childMap.get(n.uid) ?? [];
      const isPod = n.kind === 'Pod';
      const healthDesc = n.health?.status;
      return {
        label: n.kind,
        type: isPod ? 'k8s-pod' : 'k8s-resource',
        contextValue: isPod ? 'k8s-pod' : 'k8s-resource',
        description: healthDesc ? `${n.name}  ${healthDesc}` : n.name,
        healthStatus: n.health?.status,
        namespace: ns,
        resourceName: n.name,
        extra: {
          group: n.group ?? '',
          version: n.version,
          kind: n.kind,
          releaseBindingName: rbName,
          objectYaml: stringify(n.object),
        },
        childrenMode: children.length > 0 ? 'preloaded' : 'none',
        children: children.map(toNodeData),
      };
    };

    return rootNodes.map(toNodeData);
  }
}

type EndpointItem = {
  metadata?: { name?: string; deletionTimestamp?: string; labels?: Record<string, string>; annotations?: Record<string, string> };
  spec?: { type?: { kind?: string; name?: string }; visibility?: string[]; backendRefs?: Array<{ name?: string; weight?: number }> };
};
type EndpointUrl = { scheme?: string; host?: string; port?: number; path?: string };
type EndpointUrls = Partial<Record<'external' | 'internal' | 'namespace' | 'project', EndpointUrl>>;
type EndpointBindingItem = {
  metadata?: { name?: string; deletionTimestamp?: string; labels?: Record<string, string>; annotations?: Record<string, string> };
  spec?: { environment?: string; endpointRelease?: string };
  status?: { urls?: EndpointUrls };
};

/** "external · stable 90%, canary 10%": an endpoint's visibility and its traffic split. */
export function endpointSummary(item: EndpointItem): string | undefined {
  const backends = item.spec?.backendRefs ?? [];
  const split = backends.length > 1 ? backends.map((b) => `${b.name} ${b.weight ?? 0}%`).join(', ') : undefined;
  return [item.spec?.visibility?.join(', '), split].filter(Boolean).join(' · ') || undefined;
}

/** The most public URL a binding resolved: external, else internal, namespace, project. */
export function endpointUrl(urls: EndpointUrls | undefined): string | undefined {
  const url = urls?.external ?? urls?.internal ?? urls?.namespace ?? urls?.project;
  if (!url?.host) return undefined;
  const scheme = url.scheme ?? 'http';
  const port = url.port && !((scheme === 'http' && url.port === 80) || (scheme === 'https' && url.port === 443)) ? `:${url.port}` : '';
  return `${scheme}://${url.host}${port}${url.path && url.path !== '/' ? url.path : ''}`;
}
