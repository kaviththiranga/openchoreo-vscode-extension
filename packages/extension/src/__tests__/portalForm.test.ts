// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { formModel, initialValues, portalLabel, renderForm, schemaSections } from '../editor/portalForm';
import { hasSchema, previewHtml, resourceAt } from '../editor/formPreviewPanel';

const schema = {
  type: 'object',
  $defs: {
    Quantity: { type: 'object', default: {}, properties: { cpu: { type: 'string', default: '100m' }, memory: { type: 'string', default: '256Mi' } } },
  },
  required: ['port'],
  properties: {
    port: { type: 'integer', minimum: 1, maximum: 65535, description: 'Container port' },
    imagePullPolicy: { type: 'string', enum: ['Always', 'IfNotPresent'], default: 'IfNotPresent' },
    exposed: { type: 'boolean', default: false },
    resources: { $ref: '#/$defs/Quantity', title: 'Resources', 'x-openchoreo-section': 'advanced' },
    repository: {
      type: 'object',
      properties: {
        url: { type: 'string', 'x-openchoreo-backstage-portal': { 'ui:field': 'RepoUrlPicker' } },
        notes: { type: 'string', 'x-openchoreo-ui': { widget: 'textarea' } },
      },
    },
    tags: { type: 'array', items: { type: 'string' }, default: ['web'] },
    labels: { type: 'object', additionalProperties: { type: 'string' } },
  },
};

describe('portal labels', () => {
  it('match the portal', () => {
    expect(portalLabel('imagePullPolicy')).toBe('Image Pull Policy');
    expect(portalLabel('image_pull_policy')).toBe('Image Pull Policy');
    expect(portalLabel('cpu')).toBe('CPU');
    expect(portalLabel('httpPort')).toBe('HTTP Port');
    expect(portalLabel('maxRetries3')).toBe('Max Retries 3');
    expect(portalLabel('apiUrl')).toBe('API URL');
  });
});

describe('form model', () => {
  const model = formModel(schema);
  const byKey = (k: string) => model.fields.find((f) => f.key === k)!;

  it('turns properties into fields with labels, required marks and widgets', () => {
    expect(model.fields.map((f) => f.key)).toEqual(['port', 'imagePullPolicy', 'exposed', 'resources', 'repository', 'tags', 'labels']);
    expect(byKey('port')).toMatchObject({ label: 'Port', type: 'integer', required: true, minimum: 1, maximum: 65535, description: 'Container port' });
    expect(byKey('imagePullPolicy')).toMatchObject({ widget: 'select', enum: ['Always', 'IfNotPresent'] });
    expect(byKey('exposed').widget).toBe('checkbox');
    expect(byKey('repository').children!.map((c) => [c.key, c.picker ?? c.widget])).toEqual([['url', 'RepoUrlPicker'], ['notes', 'textarea']]);
    expect(byKey('tags').item).toMatchObject({ type: 'string', label: 'Tag' });
    expect(byKey('labels')).toMatchObject({ type: 'map', item: { type: 'string' } });
  });

  it('resolves $defs references, with sibling keys winning', () => {
    expect(byKey('resources')).toMatchObject({ label: 'Resources', type: 'object', section: 'advanced' });
    expect(byKey('resources').children!.map((c) => c.default)).toEqual(['100m', '256Mi']);
    expect(formModel({ type: 'object', properties: { x: { $ref: 'http://x' } } }).warnings[0]).toMatch(/only #\/\$defs/);
  });

  it('starts with every default, nested ones too', () => {
    expect(initialValues(model.fields)).toEqual({ imagePullPolicy: 'IfNotPresent', exposed: false, resources: { cpu: '100m', memory: '256Mi' }, tags: ['web'] });
  });

  it('orders fields by ui:order', () => {
    const ordered = formModel({ type: 'object', 'x-openchoreo-backstage-portal': { 'ui:order': ['b', '*'] }, properties: { a: { type: 'string' }, b: { type: 'string' } } });
    expect(ordered.fields.map((f) => f.key)).toEqual(['b', 'a']);
  });
});

describe('form HTML', () => {
  const html = renderForm(formModel(schema));

  it('renders inputs with defaults and HTML checks', () => {
    expect(html).toMatch(/<input type="number" step="1" id="f\d+-in" value="" required min="1" max="65535">/);
    expect(html).toContain('<option value="&quot;IfNotPresent&quot;" selected>IfNotPresent</option>');
    expect(html).toContain('value="100m"');
    expect(html).toContain('<span class="tag" title="The portal shows its RepoUrlPicker field here">RepoUrlPicker</span>');
    expect(html).toContain('+ Add Tag');
    expect(html).toContain('<textarea');
  });

  it('groups fields into the sections the schema names, as tabs when asked', () => {
    expect(html).toContain('<h3>General</h3>');
    expect(html).toContain('<h3>Advanced</h3>');
    expect(renderForm(formModel({ ...schema, 'x-openchoreo-form-layout': 'tabs' }))).toContain('<button class="tab active" data-tab="0">General</button>');
  });

  it('shows a half-typed empty default as an empty field', () => {
    const model = formModel({ type: 'object', properties: { path: { type: 'string', default: null } } });
    expect(model.fields[0].default).toBeUndefined();
    expect(renderForm(model)).toMatch(/<input type="text" id="f\d+-in" value="" >/);
  });

  it('escapes what the schema says', () => {
    const out = renderForm(formModel({ type: 'object', properties: { x: { type: 'string', description: '<script>alert(1)</script>' } } }));
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;script&gt;');
  });
});

describe('preview page', () => {
  const yaml = `apiVersion: openchoreo.dev/v1alpha1
kind: Trait
metadata:
  name: storage
spec:
  parameters:
    openAPIV3Schema:
      type: object
      properties:
        size: { type: string, default: 1Gi }
---
apiVersion: openchoreo.dev/v1alpha1
kind: ComponentType
metadata:
  name: service
spec:
  parameters:
    openAPIV3Schema:
      type: object
      properties:
        port: { type: integer }
  environmentConfigs:
    openAPIV3Schema:
      type: object
      properties:
        replicas: { type: integer, default: 1 }
`;

  it('picks the document around the cursor and its schema sections', () => {
    expect((resourceAt(yaml) as { kind: string }).kind).toBe('Trait');
    const second = resourceAt(yaml, yaml.indexOf('kind: ComponentType'));
    expect(schemaSections(second).map((s) => s.name)).toEqual(['parameters', 'environmentConfigs']);
    expect(resourceAt('kind: Component\nspec: {}\n')).toBeUndefined();
  });

  it('shows a tab per section under a strict content security policy', () => {
    const page = previewHtml(resourceAt(yaml, yaml.indexOf('kind: ComponentType')), 'abc', 'vscode-resource:');
    expect(page).toContain("script-src 'nonce-abc'");
    expect(page).toContain('<button class="section-tab active" data-section="0">parameters</button>');
    expect(page).toContain('data-name="environmentConfigs"');
    expect(page).toContain('<h2>ComponentType service</h2>');
    expect(previewHtml(undefined, 'n', 'c')).toContain('no openAPIV3Schema to preview');
  });

  it('knows which documents have a form', () => {
    expect(hasSchema(yaml)).toBe(true);
    expect(hasSchema('apiVersion: openchoreo.dev/v1alpha1\nkind: Component\n')).toBe(false);
  });
});
