// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import { stringify } from 'yaml';

/**
 * Strips noisy Kubernetes metadata fields from a resource object,
 * leaving only the fields relevant for editing.
 */
export function cleanCrdForEditing(
  crd: Record<string, unknown>,
): Record<string, unknown> {
  const { apiVersion, kind, metadata, ...rest } = crd;
  const cleaned: Record<string, unknown> = {};

  // Ensure CRD envelope fields come first
  if (apiVersion !== undefined) cleaned.apiVersion = apiVersion;
  if (kind !== undefined) cleaned.kind = kind;

  if (metadata && typeof metadata === 'object') {
    const meta = { ...(metadata as Record<string, unknown>) };

    // Remove noisy k8s metadata fields
    delete meta.managedFields;

    // Clean annotations
    if (meta.annotations && typeof meta.annotations === 'object') {
      const annotations = {
        ...(meta.annotations as Record<string, unknown>),
      };
      delete annotations['kubectl.kubernetes.io/last-applied-configuration'];
      // Remove annotations object entirely if empty
      if (Object.keys(annotations).length === 0) {
        delete meta.annotations;
      } else {
        meta.annotations = annotations;
      }
    }

    cleaned.metadata = meta;
  }

  Object.assign(cleaned, rest);

  return cleaned;
}

/** Metadata the server sets; a change sent back never needs it. */
const SERVER_METADATA = [
  'uid',
  'resourceVersion',
  'generation',
  'creationTimestamp',
  'deletionTimestamp',
  'deletionGracePeriodSeconds',
  'selfLink',
];

/**
 * A resource as a change to review and save: what cleanCrdForEditing keeps,
 * without status or server-set metadata.
 */
export function cleanCrdForWriting(crd: Record<string, unknown>): Record<string, unknown> {
  const { status: _status, ...cleaned } = cleanCrdForEditing(crd);
  if (cleaned.metadata && typeof cleaned.metadata === 'object') {
    const meta = { ...(cleaned.metadata as Record<string, unknown>) };
    for (const key of SERVER_METADATA) delete meta[key];
    cleaned.metadata = meta;
  }
  return cleaned;
}

/**
 * Converts a resource JSON object to a clean YAML string for editing.
 */
export function crdToYaml(crd: Record<string, unknown>): string {
  const cleaned = cleanCrdForEditing(crd);
  return stringify(cleaned, { lineWidth: 0 });
}

/**
 * Map of CRD kind names to scaffold YAML templates for the "Create New Resource" command.
 * The `{{namespace}}` placeholder is replaced with the current occ namespace at runtime.
 */
export const CRD_KIND_TO_SCAFFOLD: Record<string, string> = {
  Project: `apiVersion: openchoreo.dev/v1alpha1
kind: Project
metadata:
  name: my-project
  namespace: "{{namespace}}"
spec:
  deploymentPipelineRef:
    name: standard-pipeline
`,

  Component: `apiVersion: openchoreo.dev/v1alpha1
kind: Component
metadata:
  name: my-component
  namespace: "{{namespace}}"
spec:
  owner:
    projectName: "{{project}}"

  # <workloadType>/<name> of a ComponentType or ClusterComponentType
  componentType:
    kind: ClusterComponentType
    name: deployment/service

  workflow:
    kind: ClusterWorkflow
    name: dockerfile-builder
    parameters:
      repository:
        url: https://github.com/my-org/my-repo
        revision:
          branch: main
        appPath: .
      docker:
        context: .
        filePath: ./Dockerfile

  autoDeploy: true
`,

  ComponentType: `apiVersion: openchoreo.dev/v1alpha1
kind: ComponentType
metadata:
  name: my-component-type
  namespace: "{{namespace}}"
spec:
  workloadType: deployment

  allowedWorkflows:
    - kind: ClusterWorkflow
      name: dockerfile-builder

  parameters:
    openAPIV3Schema:
      type: object
      properties:
        replicas:
          type: integer
          default: 1

  resources:
    - id: deployment
      template:
        apiVersion: apps/v1
        kind: Deployment
        metadata:
          name: "\${metadata.name}"
        spec:
          replicas: "\${parameters.replicas}"
          selector:
            matchLabels:
              app: "\${metadata.name}"
          template:
            metadata:
              labels:
                app: "\${metadata.name}"
            spec:
              containers:
                - name: main
                  image: "\${workload.container.image}"
`,

  Trait: `apiVersion: openchoreo.dev/v1alpha1
kind: Trait
metadata:
  name: my-trait
  namespace: "{{namespace}}"
spec:
  parameters:
    openAPIV3Schema:
      type: object
      properties:
        enabled:
          type: boolean
          default: true

  creates:
    - template:
        apiVersion: v1
        kind: ConfigMap
        metadata:
          name: "\${metadata.name}-my-trait"
        data:
          config: "\${parameters.enabled}"
`,

  Environment: `apiVersion: openchoreo.dev/v1alpha1
kind: Environment
metadata:
  name: development
  namespace: "{{namespace}}"
spec:
  dataPlaneRef:
    kind: DataPlane
    name: default
  isProduction: false
`,

  DataPlane: `apiVersion: openchoreo.dev/v1alpha1
kind: DataPlane
metadata:
  name: default
  namespace: "{{namespace}}"
spec:
  planeID: prod-cluster
`,

  Workflow: `apiVersion: openchoreo.dev/v1alpha1
kind: Workflow
metadata:
  name: my-workflow
  namespace: "{{namespace}}"
spec:
  workflowPlaneRef:
    kind: WorkflowPlane
    name: default

  parameters:
    openAPIV3Schema:
      type: object
      properties:
        dockerfile:
          type: string
          default: Dockerfile

  runTemplate:
    apiVersion: argoproj.io/v1alpha1
    kind: Workflow
    metadata:
      generateName: my-workflow-
    spec:
      entrypoint: main
      templates:
        - name: main
          container:
            image: alpine:latest
            command: ["echo", "hello"]
`,

  Workload: `apiVersion: openchoreo.dev/v1alpha1
kind: Workload
metadata:
  name: my-workload
  namespace: "{{namespace}}"
spec:
  owner:
    projectName: "{{project}}"
    componentName: my-component

  container:
    image: "registry/app:latest"
    env:
      - key: PORT
        value: "8080"

  endpoints:
    http:
      type: HTTP
      port: 8080
`,

  DeploymentPipeline: `apiVersion: openchoreo.dev/v1alpha1
kind: DeploymentPipeline
metadata:
  name: standard-pipeline
  namespace: "{{namespace}}"
spec:
  promotionPaths:
    - sourceEnvironmentRef:
        name: development
      targetEnvironmentRefs:
        - name: production
`,

  WorkflowPlane: `apiVersion: openchoreo.dev/v1alpha1
kind: WorkflowPlane
metadata:
  name: default
  namespace: "{{namespace}}"
spec:
  planeID: ci-cluster
`,

  SecretReference: `apiVersion: openchoreo.dev/v1alpha1
kind: SecretReference
metadata:
  name: my-secret
  namespace: "{{namespace}}"
spec:
  template:
    type: Opaque
  data:
    - secretKey: my-key
      remoteRef:
        key: external-secret-key
  refreshInterval: 1h
`,

  ObservabilityPlane: `apiVersion: openchoreo.dev/v1alpha1
kind: ObservabilityPlane
metadata:
  name: default
  namespace: "{{namespace}}"
spec:
  planeID: shared-obs
  observerURL: http://observer.observability-plane.svc:8080
`,

  AuthzRole: `apiVersion: openchoreo.dev/v1alpha1
kind: AuthzRole
metadata:
  name: my-role
  namespace: "{{namespace}}"
spec:
  actions:
    - "project:view"
    - "component:view"
  description: My custom role
`,

  AuthzRoleBinding: `apiVersion: openchoreo.dev/v1alpha1
kind: AuthzRoleBinding
metadata:
  name: my-role-binding
  namespace: "{{namespace}}"
spec:
  entitlement:
    claim: groups
    value: my-team
  roleMappings:
    - roleRef:
        kind: AuthzRole
        name: my-role
  effect: allow
`,

  // Cluster-scoped scaffolds (no namespace)
  ProjectType: `apiVersion: openchoreo.dev/v1alpha1
kind: ProjectType
metadata:
  name: my-project-type
  namespace: "{{namespace}}"
spec:
  # Per-environment settings a ProjectReleaseBinding can fill in.
  environmentConfigs:
    openAPIV3Schema:
      type: object
      properties:
        namespaceLabels:
          type: object
          additionalProperties:
            type: string
          default: {}
  # Resources materialized in each environment's cell namespace.
  resources:
    - id: cell-namespace
      template:
        apiVersion: v1
        kind: Namespace
        metadata:
          name: \${metadata.namespace}
          labels: \${oc_merge(metadata.labels, environmentConfigs.namespaceLabels)}
`,

  ClusterProjectType: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterProjectType
metadata:
  name: my-cluster-project-type
spec:
  # Per-environment settings a ProjectReleaseBinding can fill in.
  environmentConfigs:
    openAPIV3Schema:
      type: object
      properties:
        namespaceLabels:
          type: object
          additionalProperties:
            type: string
          default: {}
  # Resources materialized in each environment's cell namespace.
  resources:
    - id: cell-namespace
      template:
        apiVersion: v1
        kind: Namespace
        metadata:
          name: \${metadata.namespace}
          labels: \${oc_merge(metadata.labels, environmentConfigs.namespaceLabels)}
`,

  ClusterComponentType: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterComponentType
metadata:
  name: my-cluster-component-type
spec:
  workloadType: deployment

  allowedWorkflows:
    - kind: ClusterWorkflow
      name: dockerfile-builder

  parameters:
    openAPIV3Schema:
      type: object
      properties:
        replicas:
          type: integer
          default: 1

  resources:
    - id: deployment
      template:
        apiVersion: apps/v1
        kind: Deployment
        metadata:
          name: "\${metadata.name}"
        spec:
          replicas: "\${parameters.replicas}"
          selector:
            matchLabels:
              app: "\${metadata.name}"
          template:
            metadata:
              labels:
                app: "\${metadata.name}"
            spec:
              containers:
                - name: main
                  image: "\${workload.container.image}"
`,

  ClusterWorkflow: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterWorkflow
metadata:
  name: my-cluster-workflow
spec:
  workflowPlaneRef:
    kind: ClusterWorkflowPlane
    name: default

  parameters:
    openAPIV3Schema:
      type: object
      properties:
        dockerfile:
          type: string
          default: Dockerfile

  runTemplate:
    apiVersion: argoproj.io/v1alpha1
    kind: Workflow
    metadata:
      generateName: my-workflow-
    spec:
      entrypoint: main
      templates:
        - name: main
          container:
            image: alpine:latest
            command: ["echo", "hello"]
`,

  ClusterTrait: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterTrait
metadata:
  name: my-cluster-trait
spec:
  parameters:
    openAPIV3Schema:
      type: object
      properties:
        enabled:
          type: boolean
          default: true

  creates:
    - template:
        apiVersion: v1
        kind: ConfigMap
        metadata:
          name: "\${metadata.name}-my-trait"
        data:
          config: "\${parameters.enabled}"
`,

  ClusterDataPlane: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterDataPlane
metadata:
  name: default
spec:
  planeID: prod-cluster
`,

  ClusterWorkflowPlane: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterWorkflowPlane
metadata:
  name: default
spec:
  planeID: ci-cluster
`,

  ClusterObservabilityPlane: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterObservabilityPlane
metadata:
  name: default
spec:
  planeID: shared-obs
  observerURL: http://observer.observability-plane.svc:8080
`,

  ClusterAuthzRole: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterAuthzRole
metadata:
  name: my-cluster-role
spec:
  actions:
    - "project:view"
    - "component:view"
  description: My cluster role
`,

  ClusterAuthzRoleBinding: `apiVersion: openchoreo.dev/v1alpha1
kind: ClusterAuthzRoleBinding
metadata:
  name: my-cluster-role-binding
spec:
  entitlement:
    claim: groups
    value: my-team
  roleMappings:
    - roleRef:
        kind: ClusterAuthzRole
        name: my-cluster-role
  effect: allow
`,

  // OpenChoreo 1.4+
  ReleaseLine: `apiVersion: openchoreo.dev/v1alpha1
kind: ReleaseLine
metadata:
  name: next
  namespace: "{{namespace}}"
spec:
  owner:
    projectName: "{{project}}"
    componentName: my-component
  # Overrides of the component for this line only, e.g. build another branch:
  workflow:
    parameters:
      repository:
        revision:
          branch: next
`,

  Endpoint: `apiVersion: openchoreo.dev/v1alpha1
kind: Endpoint
metadata:
  name: my-endpoint
  namespace: "{{namespace}}"
spec:
  owner:
    projectName: "{{project}}"
  type:
    kind: ClusterEndpointType
    name: public-http
  visibility:
    - external
  backendRefs:
    - name: main
      component:
        name: my-component
        endpoint: http
      weight: 100
`,

  EndpointReleaseBinding: `apiVersion: openchoreo.dev/v1alpha1
kind: EndpointReleaseBinding
metadata:
  name: my-endpoint-development
  namespace: "{{namespace}}"
spec:
  owner:
    projectName: "{{project}}"
    endpointName: my-endpoint
  environment: development
`,

  EndpointType: `apiVersion: openchoreo.dev/v1alpha1
kind: EndpointType
metadata:
  name: my-endpoint-type
  namespace: "{{namespace}}"
spec:
  parameters:
    openAPIV3Schema:
      type: object
      properties:
        pathPrefix:
          type: string
          default: /
  resources:
    - id: httproute
      includeWhen: \${"external" in visibility}
      template:
        apiVersion: gateway.networking.k8s.io/v1
        kind: HTTPRoute
        metadata:
          name: \${metadata.name}
          namespace: \${metadata.namespace}
          labels: \${metadata.labels}
        spec:
          parentRefs:
            - name: \${gateway.ingress.external.name}
              namespace: \${gateway.ingress.external.namespace}
          rules:
            - matches:
                - path:
                    type: PathPrefix
                    value: \${parameters.pathPrefix}
              backendRefs: |
                \${backends.filter(b, b.serviceName != "")
                  .map(b, {"name": b.serviceName, "port": b.port, "weight": b.weight})}
`,
};

// The cluster-wide EndpointType: the same template without a namespace.
CRD_KIND_TO_SCAFFOLD.ClusterEndpointType = CRD_KIND_TO_SCAFFOLD.EndpointType
  .replace('kind: EndpointType', 'kind: ClusterEndpointType')
  .replace('  namespace: "{{namespace}}"\n', '');

/**
 * Templates that differ by OpenChoreo version, keyed by kind. The newest
 * matching entry wins; kinds without an entry use CRD_KIND_TO_SCAFFOLD.
 */
const VERSIONED_SCAFFOLDS: Record<string, Array<{ since: [number, number]; template: string }>> = {
  // 1.3 made Project.spec.type (a ProjectType reference) required.
  Project: [
    {
      since: [1, 3],
      template: `apiVersion: openchoreo.dev/v1alpha1
kind: Project
metadata:
  name: my-project
  namespace: "{{namespace}}"
spec:
  type:
    kind: ClusterProjectType
    name: default
  deploymentPipelineRef:
    name: standard-pipeline
`,
    },
  ],
};

/** Scaffold for `kind` on a server that `supports(major, minor)` describes. */
export function scaffoldTemplate(
  kind: string,
  supports: (major: number, minor: number) => boolean,
): string | undefined {
  const match = (VERSIONED_SCAFFOLDS[kind] ?? []).find((v) => supports(...v.since));
  return match?.template ?? CRD_KIND_TO_SCAFFOLD[kind];
}

/** A scaffold with its metadata.name set. */
export function withName(scaffold: string, name: string): string {
  return scaffold.replace(/^(metadata:\n(?:[ \t]+.*\n)*?[ \t]+name:[ \t]*).*$/m, `$1${name}`);
}
