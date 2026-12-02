// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Links in OpenChoreo YAML that the editor doesn't find on its own: a
 * resource's `kind` to its API reference, container images to their registry
 * page, and SSH or scheme-less git URLs to the repository's web page.
 */
import * as vscode from 'vscode';
import { repositoryWebUrl } from '../workspace/repositoryFields';

const DOCS = 'https://openchoreo.dev/docs/reference/api';
/** API reference pages on openchoreo.dev (docs v1.3.x), by kind. */
const REFERENCE: Record<string, string> = {
  Component: 'application/component', Project: 'application/project', Resource: 'application/resource',
  WorkflowRun: 'application/workflowrun', Workload: 'application/workload',
  AuthzRole: 'platform/authzrole', AuthzRoleBinding: 'platform/authzrolebinding', ClusterAuthzRole: 'platform/clusterauthzrole',
  ClusterAuthzRoleBinding: 'platform/clusterauthzrolebinding', ClusterComponentType: 'platform/clustercomponenttype',
  ClusterDataPlane: 'platform/clusterdataplane', ClusterObservabilityPlane: 'platform/clusterobservabilityplane',
  ClusterProjectType: 'platform/clusterprojecttype', ClusterResourceType: 'platform/clusterresourcetype', ClusterTrait: 'platform/clustertrait',
  ClusterWorkflow: 'platform/clusterworkflow', ClusterWorkflowPlane: 'platform/clusterworkflowplane', ComponentType: 'platform/componenttype',
  DataPlane: 'platform/dataplane', DeploymentPipeline: 'platform/deployment-pipeline', Environment: 'platform/environment',
  ObservabilityAlertRule: 'platform/observabilityalertrule', ObservabilityAlertsNotificationChannel: 'platform/observabilityalertsnotificationchannel',
  ObservabilityPlane: 'platform/observabilityplane', ProjectReleaseBinding: 'platform/projectreleasebinding', ProjectType: 'platform/projecttype',
  ReleaseBinding: 'platform/releasebinding', ResourceReleaseBinding: 'platform/resourcereleasebinding', ResourceType: 'platform/resourcetype',
  SecretReference: 'platform/secretreference', Trait: 'platform/trait', Workflow: 'platform/workflow', WorkflowPlane: 'platform/workflowplane',
  ComponentRelease: 'runtime/componentrelease', ProjectRelease: 'runtime/projectrelease', RenderedRelease: 'runtime/renderedrelease',
  ResourceRelease: 'runtime/resourcerelease',
};

export function referenceUrl(kind: string): string | undefined {
  return REFERENCE[kind] ? `${DOCS}/${REFERENCE[kind]}` : undefined;
}

/** The web page of a container image's repository on a registry we know. */
export function imageUrl(image: string): string | undefined {
  const ref = image.replace(/@sha256:[0-9a-f]+$/, '').replace(/:[^/:]+$/, '');
  if (!ref || /[${}\s]/.test(ref)) return undefined; // Templated or not an image.
  const parts = ref.split('/');
  const hasRegistry = parts.length > 1 && /[.:]|^localhost$/.test(parts[0]);
  const registry = hasRegistry ? parts[0] : 'docker.io';
  const path = (hasRegistry ? parts.slice(1) : parts).join('/');
  if (!path) return undefined;
  if (registry === 'docker.io' || registry === 'registry-1.docker.io') {
    return path.includes('/') ? `https://hub.docker.com/r/${path.replace(/^library\//, '_/')}` : `https://hub.docker.com/_/${path}`;
  }
  if (registry === 'ghcr.io') {
    const [owner, ...rest] = path.split('/');
    return rest.length ? `https://github.com/${owner}/${rest[0]}/pkgs/container/${rest.join('%2F')}` : undefined;
  }
  if (registry === 'quay.io') return `https://quay.io/repository/${path}`;
  if (registry === 'gcr.io' || registry.endsWith('.pkg.dev')) return `https://${registry}/${path}`;
  return undefined;
}

export interface FoundLink {
  line: number;
  start: number;
  end: number;
  target: string;
  tooltip: string;
}

/** Links in the text of an OpenChoreo YAML file. */
export function findLinks(text: string): FoundLink[] {
  if (!/^apiVersion:\s*["']?openchoreo\.dev\//m.test(text)) return [];
  const out: FoundLink[] = [];
  text.split('\n').forEach((lineText, line) => {
    const kind = /^kind:\s*["']?([A-Za-z]+)/.exec(lineText);
    if (kind) {
      const url = referenceUrl(kind[1]);
      const start = lineText.indexOf(kind[1]);
      if (url) out.push({ line, start, end: start + kind[1].length, target: url, tooltip: `${kind[1]} API reference` });
      return;
    }
    const image = /^\s*-?\s*image:\s*["']?([^"'\s#]+)/.exec(lineText);
    if (image) {
      const url = imageUrl(image[1]);
      const start = lineText.indexOf(image[1]);
      if (url) out.push({ line, start, end: start + image[1].length, target: url, tooltip: 'Open the image on its registry' });
      return;
    }
    // git@host:owner/repo(.git) and host/owner/repo values, which the editor doesn't link.
    const git = /(?:^|[\s"'])((?:git@[\w.-]+:|(?:github\.com|gitlab\.com|bitbucket\.org)\/)[\w.-]+\/[\w.-]+?(?:\.git)?)(?=["'\s]|$)/.exec(lineText);
    if (git) {
      const url = repositoryWebUrl(git[1]);
      const start = lineText.indexOf(git[1]);
      if (url) out.push({ line, start, end: start + git[1].length, target: url, tooltip: 'Open the repository' });
    }
  });
  return out;
}

export function registerDocumentLinks(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.languages.registerDocumentLinkProvider({ language: 'yaml' }, {
      provideDocumentLinks(document) {
        return findLinks(document.getText()).map((l) => {
          const link = new vscode.DocumentLink(new vscode.Range(l.line, l.start, l.line, l.end), vscode.Uri.parse(l.target));
          link.tooltip = l.tooltip;
          return link;
        });
      },
    }),
  );
}
