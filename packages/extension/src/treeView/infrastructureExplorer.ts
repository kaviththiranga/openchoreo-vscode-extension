// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { kindSpecForNode, servedByServer } from '../kinds/registry';
import { fetchKindNodes } from './kindList';
import * as vscode from 'vscode';
import { OccConfigAuthProvider } from '../auth/authProvider';
import type { ApiClientManager } from '../api/apiClient';
import type { CapabilityService } from '../services/capabilityService';
import type { ResourceNodeData, ResourceNodeType } from './types';
import { workflowRunPhase } from './runPhase';
import { markGitOps, toTreeItem } from './shared';

type Client = NonNullable<
  Awaited<ReturnType<ApiClientManager['getClient']>>
>;

export class InfrastructureExplorerProvider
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
  ) {
    authProvider.onDidChangeSession(() => this.refresh());
  }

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

    const contextInfo = this.authProvider.getContextInfo();
    const ns = contextInfo?.namespace;

    const nodes: ResourceNodeData[] = [];

    // Namespace-scoped categories (only if namespace is selected)
    if (ns) {
      nodes.push(
        ...this.buildNamespaceInfraCategories(ns),
      );
    } else {
      nodes.push({
        label: 'No namespace selected. Click $(globe) to select one.',
        type: 'no-connection',
        contextValue: 'no-connection',
        childrenMode: 'none',
      });
    }

    return nodes;
  }

  /** Build the namespace-scoped infrastructure categories for a given namespace. */
  private buildNamespaceInfraCategories(ns: string): ResourceNodeData[] {
    return [
      {
        label: 'Environments',
        type: 'infra-category',
        icon: 'environment',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'environments',
      },
      {
        label: 'Data Planes',
        type: 'infra-category',
        icon: 'data-plane',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'data-planes',
      },
      {
        label: 'Workflow Planes',
        type: 'infra-category',
        icon: 'workflow-plane',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'workflow-planes',
      },
      {
        label: 'Observability Planes',
        type: 'infra-category',
        icon: 'observability-plane',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'observability-planes',
      },
      {
        label: 'Component Types',
        type: 'infra-category',
        icon: 'component-type',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'component-types',
      },
      {
        label: 'Resource Types',
        type: 'infra-category',
        icon: 'resource-type',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'resource-types',
      },
      {
        label: 'Project Types',
        type: 'infra-category',
        icon: 'project-type',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'project-types',
      },
      ...(servedByServer('EndpointType') ? [{
        label: 'Endpoint Types',
        type: 'infra-category' as const,
        icon: 'endpoint-type',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy' as const,
        lazyChildrenKey: 'endpoint-types',
      }] : []),
      {
        label: 'Workflows',
        type: 'infra-category',
        icon: 'workflow',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'workflows',
      },
      {
        label: 'Traits',
        type: 'infra-category',
        icon: 'trait',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'traits',
      },
      {
        label: 'Secret References',
        type: 'infra-category',
        icon: 'secret-reference',
        contextValue: 'infra-category_creatable',
        namespace: ns,
        childrenMode: 'lazy',
        lazyChildrenKey: 'secret-references',
      },
      {
        label: 'RBAC',
        type: 'infra-category',
        icon: 'namespace-role',
        contextValue: 'infra-category',
        namespace: ns,
        childrenMode: 'preloaded',
        children: [
          {
            label: 'Roles',
            type: 'infra-category',
            icon: 'namespace-role',
            contextValue: 'infra-category_creatable',
            namespace: ns,
            childrenMode: 'lazy',
            lazyChildrenKey: 'namespace-roles',
          },
          {
            label: 'Role Bindings',
            type: 'infra-category',
            icon: 'namespace-role-binding',
            contextValue: 'infra-category_creatable',
            namespace: ns,
            childrenMode: 'lazy',
            lazyChildrenKey: 'namespace-role-bindings',
          },
        ],
      },
    ];
  }

  private resolveContextValue(type: ResourceNodeType): string {
    let value: string = type;
    if (kindSpecForNode(type)?.update) {
      value += '_editable';
    }
    if (this.capabilityService.canDelete(type)) {
      value += '_deletable';
    }
    return value;
  }

  private async fetchLazyChildren(
    element: ResourceNodeData,
  ): Promise<ResourceNodeData[]> {
    try {
      // Ensure RBAC capabilities are loaded before building nodes
      await this.capabilityService.ensureLoaded(element.namespace);

      switch (element.lazyChildrenKey) {
        // Namespace-scoped
        case 'environments':
          return this.fetchEnvironments(element.namespace!);
        case 'data-planes':
          return this.fetchDataPlanes(element.namespace!);
        case 'workflow-planes':
          return this.fetchWorkflowPlanes(element.namespace!);
        case 'observability-planes':
          return this.fetchObservabilityPlanes(element.namespace!);
        case 'component-types':
          return this.fetchComponentTypes(element.namespace!);
        case 'resource-types':
          return this.fetchResourceTypes(element.namespace!);
        case 'project-types':
          return fetchKindNodes(await this.requireClient(), 'ProjectType', {
            namespace: element.namespace!,
            contextValueFor: (t) => this.resolveContextValue(t),
          });
        case 'endpoint-types':
          return fetchKindNodes(await this.requireClient(), 'EndpointType', {
            namespace: element.namespace!,
            contextValueFor: (t) => this.resolveContextValue(t),
          });
        case 'workflows':
          return this.fetchWorkflows(element.namespace!);
        case 'workflow-runs-by-workflow':
          return this.fetchWorkflowRunsByWorkflow(element.namespace!, element.resourceName!);
        case 'workflow-run-steps':
          return this.fetchWorkflowRunSteps(element.namespace!, element.resourceName!);
        case 'traits':
          return this.fetchTraits(element.namespace!);
        case 'secret-references':
          return this.fetchSecretReferences(element.namespace!);
        case 'namespace-roles':
          return this.fetchNamespaceRoles(element.namespace!);
        case 'namespace-role-bindings':
          return this.fetchNamespaceRoleBindings(element.namespace!);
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

  // --- Namespace-scoped endpoints ---

  private async fetchEnvironments(ns: string): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/environments',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        { label: 'No environments', type: 'empty', contextValue: 'empty', childrenMode: 'none' },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'environment' as const,
        contextValue: isDeleting ? 'environment' : this.resolveContextValue('environment'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchDataPlanes(ns: string): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/dataplanes',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        { label: 'No data planes', type: 'empty', contextValue: 'empty', childrenMode: 'none' },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'data-plane' as const,
        contextValue: isDeleting ? 'data-plane' : this.resolveContextValue('data-plane'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchWorkflowPlanes(ns: string): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/workflowplanes',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        { label: 'No workflow planes', type: 'empty', contextValue: 'empty', childrenMode: 'none' },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'workflow-plane' as const,
        contextValue: isDeleting ? 'workflow-plane' : this.resolveContextValue('workflow-plane'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchObservabilityPlanes(
    ns: string,
  ): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/observabilityplanes',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        {
          label: 'No observability planes',
          type: 'empty',
          contextValue: 'empty',
          childrenMode: 'none',
        },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'observability-plane' as const,
        contextValue: isDeleting ? 'observability-plane' : this.resolveContextValue('observability-plane'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchComponentTypes(ns: string): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/componenttypes',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        {
          label: 'No component types',
          type: 'empty',
          contextValue: 'empty',
          childrenMode: 'none',
        },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'component-type' as const,
        contextValue: isDeleting ? 'component-type' : this.resolveContextValue('component-type'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchResourceTypes(ns: string): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/resourcetypes',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        {
          label: 'No resource types',
          type: 'empty',
          contextValue: 'empty',
          childrenMode: 'none',
        },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'resource-type' as const,
        contextValue: isDeleting ? 'resource-type' : this.resolveContextValue('resource-type'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchWorkflows(ns: string): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/workflows',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        { label: 'No workflows', type: 'empty', contextValue: 'empty', childrenMode: 'none' },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'workflow' as const,
        contextValue: isDeleting ? 'workflow' : this.resolveContextValue('workflow'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'lazy' as const,
        lazyChildrenKey: 'workflow-runs-by-workflow',
      }, item.metadata);
    });
  }

  /** Fetch workflow runs that reference a specific workflow by name. */
  private async fetchWorkflowRunsByWorkflow(
    ns: string,
    workflowName: string,
  ): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/workflowruns',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) return [];

    const allRuns = (data as { items?: Array<{ metadata?: { name?: string; deletionTimestamp?: string }; spec?: { workflow?: { name?: string } }; status?: { phase?: string } }> })?.items ?? [];
    const runs = allRuns.filter(r => r.spec?.workflow?.name === workflowName);

    if (runs.length === 0) {
      return [{ label: 'No workflow runs', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
    }

    return runs.map((item) => {
      const isDeleting = !!item.metadata?.deletionTimestamp;
      const phase = workflowRunPhase(item.status);
      return {
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'workflow-run' as const,
        contextValue: 'workflow-run',
        description: isDeleting ? (phase ? `(deleting) ${phase}` : '(deleting)') : phase,
        statusPhase: phase,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'lazy' as const,
        lazyChildrenKey: 'workflow-run-steps',
      };
    });
  }

  /** Fetch workflow run steps (replicates resourceExplorer logic). */
  private async fetchWorkflowRunSteps(
    ns: string,
    runName: string,
  ): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/workflowruns/{runName}/status' as never,
      { params: { path: { namespaceName: ns, runName } } } as never,
    );

    if (error) return [];

    const status = data as { steps?: Array<{ name: string; phase: string; startedAt?: string; finishedAt?: string }> } | null;
    if (!status?.steps?.length) {
      return [{ label: 'No steps available', type: 'empty', contextValue: 'empty', childrenMode: 'none' }];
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
        namespace: ns,
        resourceName: runName,
        extra: { taskName: step.name },
        childrenMode: 'none' as const,
      };
    });
  }

  private async fetchTraits(ns: string): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/traits',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        { label: 'No traits', type: 'empty', contextValue: 'empty', childrenMode: 'none' },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'trait' as const,
        contextValue: isDeleting ? 'trait' : this.resolveContextValue('trait'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchSecretReferences(
    ns: string,
  ): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/secretreferences',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        {
          label: 'No secret references',
          type: 'empty',
          contextValue: 'empty',
          childrenMode: 'none',
        },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'secret-reference' as const,
        contextValue: isDeleting ? 'secret-reference' : this.resolveContextValue('secret-reference'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchNamespaceRoles(ns: string): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/authzroles',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        {
          label: 'No namespace roles',
          type: 'empty',
          contextValue: 'empty',
          childrenMode: 'none',
        },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'namespace-role' as const,
        contextValue: isDeleting ? 'namespace-role' : this.resolveContextValue('namespace-role'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  private async fetchNamespaceRoleBindings(
    ns: string,
  ): Promise<ResourceNodeData[]> {
    const client = await this.requireClient();
    const { data, error } = await client.GET(
      '/api/v1/namespaces/{namespaceName}/authzrolebindings',
      { params: { path: { namespaceName: ns } } },
    );

    if (error) {
      return [];
    }

    const items = data?.items ?? [];
    if (items.length === 0) {
      return [
        {
          label: 'No namespace role bindings',
          type: 'empty',
          contextValue: 'empty',
          childrenMode: 'none',
        },
      ];
    }

    return items.map((item) => {
      const isDeleting = !!(item as { metadata?: { deletionTimestamp?: string } }).metadata?.deletionTimestamp;
      return markGitOps({
        label: (item.metadata?.name as string) ?? 'unknown',
        type: 'namespace-role-binding' as const,
        contextValue: isDeleting ? 'namespace-role-binding' : this.resolveContextValue('namespace-role-binding'),
        description: isDeleting ? '(deleting)' : undefined,
        namespace: ns,
        resourceName: item.metadata?.name as string,
        childrenMode: 'none' as const,
      }, item.metadata);
    });
  }

  // --- Helpers ---

  private async requireClient(): Promise<Client> {
    const client = await this.apiClientManager.getClient();
    if (!client) {
      throw new Error('Not authenticated');
    }
    return client;
  }
}
