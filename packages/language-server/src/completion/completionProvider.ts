// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import {
  CompletionItem,
  CompletionItemKind,
  Position,
  InsertTextFormat,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { parseDocument, isMap, isScalar, isPair, isSeq, YAMLMap, Scalar, Node } from 'yaml';
import type { JsonSchema } from '../schemas/schemaLoader';
import { OPENCHOREO_CRD_KINDS, type CrdKind } from '../validation/crdDetector';
import { getCelCompletions } from './cel';

/** Common OpenChoreo labels offered as key completions inside metadata.labels. */
const COMMON_LABELS = [
  'openchoreo.dev/project',
  'openchoreo.dev/component',
  'openchoreo.dev/environment',
  'app.kubernetes.io/name',
  'app.kubernetes.io/part-of',
  'app.kubernetes.io/managed-by',
];

/** Common OpenChoreo annotations offered as key completions inside metadata.annotations. */
const COMMON_ANNOTATIONS = [
  'openchoreo.dev/description',
];

/** CRD scaffold templates offered when the document is empty. */
const SCAFFOLD_KINDS = [
  'Project', 'Component', 'ComponentType', 'Trait', 'Environment',
  'DataPlane', 'Workflow', 'Workload', 'DeploymentPipeline', 'SecretReference',
];

/**
 * Provide completion items based on the current cursor position
 * and the CRD's JSON Schema.
 */
/** Cached resource schemas from the extension (ComponentType/Trait openAPIV3Schema). */
export type ResourceSchemaCache = Record<string, Record<string, { parameters?: unknown; environmentConfigs?: unknown }>>;

/** Live data and the whole file, for completions that look beyond the schema. */
export interface CompletionData {
  resourceNames?: Record<string, string[]>;
  resourceSchemas?: ResourceSchemaCache;
  /** The whole file, when `document` is one of its YAML documents. */
  file?: TextDocument;
}

export function getCompletionItems(
  document: TextDocument,
  position: Position,
  schema: JsonSchema | null,
  resourceNames: Record<string, string[]> = {},
  crdKind?: string,
  resourceSchemas: ResourceSchemaCache = {},
  data: CompletionData = {},
): CompletionItem[] {
  void data;
  const text = document.getText();
  const lines = text.split('\n');
  const currentLine = lines[position.line] ?? '';

  // Inside a ${...} CEL expression (which may span lines).
  const cel = getCelCompletions(document, document.offsetAt(position), crdKind);
  if (cel) return cel;

  // Empty document → offer CRD scaffold completions
  if (text.trim() === '' || (lines.length <= 2 && text.trim().length < 5)) {
    return getScaffoldCompletions();
  }

  // If no schema matched (not a recognized CRD yet), offer apiVersion/kind bootstrap
  if (!schema) {
    return getBootstrapCompletions(text, currentLine, position);
  }

  const firstNonSpace = currentLine.search(/\S/);
  const indent = firstNonSpace < 0 ? position.character : firstNonSpace;

  const yamlPath = resolveYamlPath(lines, position.line, indent);

  // Collect existing sibling keys at the cursor's indentation level
  const existingKeys = getExistingKeys(lines, position.line, indent);

  // Special: inside metadata.labels or metadata.annotations → offer common keys
  if (yamlPath.length >= 2) {
    const parent = yamlPath.slice(-1)[0];
    const grandparent = yamlPath.slice(-2)[0];
    if (grandparent === 'metadata' && (parent === 'labels' || parent === 'annotations')) {
      const colonIndex = currentLine.indexOf(':');
      if (colonIndex < 0 || position.character <= colonIndex) {
        return getLabelAnnotationKeyCompletions(parent);
      }
    }
  }

  const contextSchema = resolveSchemaAtPath(schema, yamlPath);

  // Check if we're completing a value (after ":") or a key
  const colonIndex = currentLine.indexOf(':');
  if (colonIndex >= 0 && position.character > colonIndex && contextSchema) {
    const keyMatch = currentLine.match(/^\s*(?:-\s+)?(\w[\w.-]*):/);
    if (keyMatch) {
      const fieldName = keyMatch[1];

      // Special: kind field at root level → offer all CRD kinds
      if (fieldName === 'kind' && yamlPath.length === 0) {
        return getKindCompletions();
      }

      // Special: apiVersion field → offer known API versions
      if (fieldName === 'apiVersion' && yamlPath.length === 0) {
        return [
          {
            label: 'openchoreo.dev/v1alpha1',
            kind: CompletionItemKind.Value,
            detail: 'OpenChoreo API version',
          },
        ];
      }

      // Special: ReleaseBinding releaseName → component-scoped release names
      if (crdKind === 'ReleaseBinding' && fieldName === 'releaseName') {
        try {
          const doc = parseDocument(text, { keepSourceTokens: false });
          if (doc.contents && isMap(doc.contents)) {
            const compName = extractFieldValue(doc.contents, ['spec', 'owner', 'componentName']);
            if (compName) {
              const releaseNames = resourceNames[`ComponentRelease:${compName}`] ?? [];
              return releaseNames.map((name: string) => ({
                label: name,
                kind: CompletionItemKind.Reference,
                detail: `ComponentRelease (${compName})`,
              }));
            }
          }
        } catch { /* non-fatal */ }
      }

      // Look up field in context schema properties, or in array items properties
      const props = contextSchema.properties ??
        (contextSchema.type === 'array' && contextSchema.items?.properties
          ? contextSchema.items.properties : undefined);
      if (props) {
        const fieldSchema = props[fieldName];
        if (fieldSchema) {
          return getValueCompletions(fieldSchema, resourceNames);
        }
      }
    }
    return [];
  }

  // Cross-document completions: Component spec.parameters, spec.traits[].parameters,
  // ReleaseBinding componentTypeEnvironmentConfigs, etc.
  // Try these even when contextSchema is null (schema path unresolved for dynamic fields)
  if (crdKind) {
    const crossDocItems = getCrossDocumentCompletions(
      text, yamlPath, crdKind, resourceSchemas, existingKeys, document.offsetAt(position),
    );
    // Note: crossDocItems may be empty if path doesn't match or schema not found
    if (crossDocItems.length > 0) {
      return crossDocItems;
    }
  }

  // Key completion — if context is an array, offer properties from items schema
  if (!contextSchema) return [];
  const keySchema = (contextSchema.type === 'array' && contextSchema.items?.properties)
    ? contextSchema.items
    : contextSchema;
  return getPropertyCompletions(keySchema, existingKeys, yamlPath.length === 0);
}

/**
 * Bootstrap completions for files that don't yet have a recognized CRD.
 * Offers apiVersion and kind to get started.
 */
function getBootstrapCompletions(
  text: string,
  currentLine: string,
  position: Position,
): CompletionItem[] {
  const items: CompletionItem[] = [];
  const colonIndex = currentLine.indexOf(':');

  // If we're after a colon on a kind: line, offer CRD kinds
  if (colonIndex >= 0 && position.character > colonIndex) {
    const keyMatch = currentLine.match(/^\s*kind\s*:/);
    if (keyMatch) {
      return getKindCompletions();
    }
    const apiMatch = currentLine.match(/^\s*apiVersion\s*:/);
    if (apiMatch) {
      return [
        {
          label: 'openchoreo.dev/v1alpha1',
          kind: CompletionItemKind.Value,
          detail: 'OpenChoreo API version',
        },
      ];
    }
    return [];
  }

  // Key completions: offer apiVersion and kind if not present
  if (!text.includes('apiVersion:')) {
    items.push({
      label: 'apiVersion',
      kind: CompletionItemKind.Property,
      detail: 'string',
      insertTextFormat: InsertTextFormat.Snippet,
      insertText: 'apiVersion: openchoreo.dev/v1alpha1',
    });
  }
  if (!text.includes('kind:')) {
    items.push({
      label: 'kind',
      kind: CompletionItemKind.Property,
      detail: 'string',
      insertTextFormat: InsertTextFormat.Snippet,
      insertText: `kind: \${1|${OPENCHOREO_CRD_KINDS.join(',')}|}`,
    });
  }

  return items;
}

/**
 * Offer all OpenChoreo CRD kinds as value completions.
 */
function getKindCompletions(): CompletionItem[] {
  return OPENCHOREO_CRD_KINDS.map((kind) => ({
    label: kind,
    kind: CompletionItemKind.EnumMember,
    detail: 'OpenChoreo CRD',
  }));
}

/**
 * Scaffold completions for empty documents — full CRD templates.
 */
function getScaffoldCompletions(): CompletionItem[] {
  return SCAFFOLD_KINDS.map((kind) => ({
    label: `oc-${kind.toLowerCase()}`,
    kind: CompletionItemKind.Snippet,
    detail: `OpenChoreo ${kind} scaffold`,
    documentation: `Scaffold a new ${kind} resource`,
    insertTextFormat: InsertTextFormat.Snippet,
    insertText: [
      `apiVersion: openchoreo.dev/v1alpha1`,
      `kind: ${kind}`,
      `metadata:`,
      `  name: \${1:my-${kind.toLowerCase()}}`,
      `  namespace: \${2:default}`,
      `spec:`,
      `  $0`,
    ].join('\n'),
    sortText: '0', // Show at top
  }));
}

/**
 * Common label/annotation key completions.
 */
function getLabelAnnotationKeyCompletions(
  section: string,
): CompletionItem[] {
  const keys = section === 'labels' ? COMMON_LABELS : COMMON_ANNOTATIONS;
  return keys.map((key) => ({
    label: key,
    kind: CompletionItemKind.Property,
    detail: section === 'labels' ? 'Common label' : 'Common annotation',
    insertTextFormat: InsertTextFormat.Snippet,
    insertText: `${key}: $0`,
  }));
}

function getPropertyCompletions(
  schema: JsonSchema,
  existingKeys: Set<string> = new Set(),
  isRoot = false,
): CompletionItem[] {
  if (!schema.properties) {
    return [];
  }

  const items: CompletionItem[] = [];

  for (const [key, propSchema] of Object.entries(schema.properties)) {
    // Skip the root's standard k8s fields — they're handled separately
    if (isRoot && ['apiVersion', 'kind', 'metadata', 'status'].includes(key)) {
      continue;
    }

    // Skip properties already defined at this level
    if (existingKeys.has(key)) {
      continue;
    }

    const item: CompletionItem = {
      label: key,
      kind: CompletionItemKind.Property,
      detail: formatSchemaType(propSchema),
      documentation: propSchema.description,
      insertTextFormat: InsertTextFormat.Snippet,
    };

    // Generate smart insert text based on type
    // The editor indents a snippet's later lines like the cursor's line.
    if (propSchema.type === 'object' && propSchema.properties) {
      item.insertText = `${key}:\n  $0`;
    } else if (propSchema.type === 'array') {
      item.insertText = `${key}:\n  - $0`;
    } else if (propSchema.type === 'boolean') {
      item.insertText = `${key}: \${1|true,false|}`;
    } else if (propSchema.enum) {
      const enumValues = propSchema.enum.join(',');
      item.insertText = `${key}: \${1|${enumValues}|}`;
    } else {
      item.insertText = `${key}: $0`;
    }

    items.push(item);
  }

  return items;
}

function getValueCompletions(
  schema: JsonSchema,
  resourceNames: Record<string, string[]> = {},
): CompletionItem[] {
  const items: CompletionItem[] = [];

  // Dynamic resource name completions — supports "Kind1+Kind2" merged refs
  const refKind = schema['x-openchoreo-ref'];
  if (refKind) {
    const kinds = refKind.split('+');
    for (const kind of kinds) {
      const names = resourceNames[kind] ?? [];
      for (const name of names) {
        items.push({
          label: name,
          kind: CompletionItemKind.Reference,
          detail: kind,
        });
      }
    }
  }

  // Const value
  if (schema.const !== undefined) {
    items.push({
      label: String(schema.const),
      kind: CompletionItemKind.Value,
      detail: 'Required value',
    });
  }

  if (schema.enum) {
    for (const value of schema.enum) {
      items.push({
        label: String(value),
        kind: CompletionItemKind.EnumMember,
        detail: 'Enum value',
      });
    }
  }

  if (schema.type === 'boolean') {
    items.push(
      { label: 'true', kind: CompletionItemKind.Value },
      { label: 'false', kind: CompletionItemKind.Value },
    );
  }

  if (schema.default !== undefined && !items.some(i => i.label === String(schema.default))) {
    items.push({
      label: String(schema.default),
      kind: CompletionItemKind.Value,
      detail: 'Default value',
    });
  }

  return items;
}

/**
 * Resolve the YAML key path at a given line by tracking indentation.
 */
function resolveYamlPath(lines: string[], targetLine: number, cursorIndent?: number): string[] {
  const path: string[] = [];
  const indentStack: number[] = [];

  for (let i = 0; i <= targetLine; i++) {
    const line = lines[i];
    if (!line || line.trim() === '' || line.trim().startsWith('#')) {
      continue;
    }

    // Match both regular keys and array item keys (- key:); an item's key
    // sits right of its dash, level with the item's other keys.
    const keyMatch = line.match(/^(\s*(?:-\s+)?)(\w[\w.-]*):/);

    if (!keyMatch) {
      continue;
    }

    const indent = keyMatch[1].length;
    const key = keyMatch[2];

    // Pop path entries for equal or lesser indentation
    while (indentStack.length > 0 && indent <= indentStack[indentStack.length - 1]) {
      indentStack.pop();
      path.pop();
    }

    if (i < targetLine) {
      path.push(key);
      indentStack.push(indent);
    }
  }

  // On empty/whitespace lines, the cursor indent determines the context level.
  // Pop path entries whose indent >= cursor indent (cursor is at same level or shallower).
  if (cursorIndent !== undefined) {
    while (indentStack.length > 0 && cursorIndent <= indentStack[indentStack.length - 1]) {
      indentStack.pop();
      path.pop();
    }
  }

  return path;
}

/**
 * Collect existing YAML keys at the same indentation level as the cursor.
 * Scans above and below the cursor line for sibling key definitions.
 */
function getExistingKeys(lines: string[], targetLine: number, targetIndent: number): Set<string> {
  const keys = new Set<string>();

  // Scan upward from cursor
  for (let i = targetLine - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line.trim() === '' || line.trim().startsWith('#')) continue;
    // The first key of an array item (`- key:`) is level with the item's other keys.
    const item = line.match(/^(\s*-\s+)(\w[\w.-]*):/);
    if (item && item[1].length === targetIndent) {
      keys.add(item[2]);
      break; // the item starts here
    }
    const lineIndent = line.search(/\S/);
    if (lineIndent < targetIndent) break; // reached parent level
    if (lineIndent === targetIndent) {
      const keyMatch = line.match(/^\s*(?:-\s+)?(\w[\w.-]*):/);
      if (keyMatch) keys.add(keyMatch[1]);
    }
  }

  // Scan downward from cursor
  for (let i = targetLine + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.trim() === '' || line.trim().startsWith('#')) continue;
    const lineIndent = line.search(/\S/);
    if (lineIndent < targetIndent) break; // reached parent level
    if (lineIndent === targetIndent) {
      const keyMatch = line.match(/^\s*(?:-\s+)?(\w[\w.-]*):/);
      if (keyMatch) keys.add(keyMatch[1]);
    }
  }

  return keys;
}

/**
 * Walk a JSON Schema following a YAML path to find the contextual schema.
 */
function resolveSchemaAtPath(
  schema: JsonSchema,
  path: string[],
): JsonSchema | undefined {
  let current: JsonSchema = schema;

  for (const key of path) {
    if (current.properties && current.properties[key]) {
      current = current.properties[key];
    } else if (current.type === 'array' && current.items?.properties) {
      // Walk into array items schema
      current = current.items;
      // Try to find the key in items properties
      if (current.properties && current.properties[key]) {
        current = current.properties[key];
      }
    } else {
      return undefined;
    }
  }

  return current;
}

/**
 * Cross-document completions: offer properties from referenced resource's openAPIV3Schema.
 * E.g., Component spec.parameters.* → from ComponentType's parameters schema.
 */
function getCrossDocumentCompletions(
  documentText: string,
  yamlPath: string[],
  crdKind: string,
  resourceSchemas: ResourceSchemaCache,
  existingKeys: Set<string> = new Set(),
  offset?: number,
): CompletionItem[] {
  try {
    const doc = parseDocument(documentText, { keepSourceTokens: false });
    if (!doc.contents || !isMap(doc.contents)) return [];
    const contents = doc.contents;

    const pathStr = yamlPath.join('.');

    // spec.parameters[.nested...] → the referenced type's parameters schema:
    // Component → spec.componentType, Project → spec.type (ProjectType, 1.3+),
    // Resource → spec.type (ResourceType).
    const typeRef = PARAMETER_TYPE_REFS[crdKind];
    if (typeRef && (pathStr === 'spec.parameters' || pathStr.startsWith('spec.parameters.'))) {
      const ref = extractFieldValue(contents, ['spec', typeRef.field, 'name']);
      // A Component names its type as `<workloadType>/<name>`, e.g. deployment/service.
      const typeName = crdKind === 'Component' && ref?.includes('/') ? ref.slice(ref.indexOf('/') + 1) : ref;
      const typeKind = extractFieldValue(contents, ['spec', typeRef.field, 'kind']);
      const subPath = yamlPath.slice(2); // remove 'spec', 'parameters' → remaining nested path
      if (typeName) {
        return getSchemaPropertyCompletions(typeName, 'parameters', resourceSchemas, existingKeys, subPath,
          typeKind ? [typeKind] : typeRef.kinds);
      }
    }

    // Component: spec.workflow.parameters[.nested...] → lookup workflow → parameters schema
    if (crdKind === 'Component' && (pathStr === 'spec.workflow.parameters' || pathStr.startsWith('spec.workflow.parameters.'))) {
      const wfName = extractFieldValue(doc.contents, ['spec', 'workflow', 'name']);
      const subPath = yamlPath.slice(3); // remove 'spec', 'workflow', 'parameters'
      if (wfName) {
        return getSchemaPropertyCompletions(wfName, 'parameters', resourceSchemas, existingKeys, subPath,
          ['Workflow', 'ClusterWorkflow']);
      }
      // Fallback: offer merged parameters from all known workflows
      return getAllSchemaPropertyCompletions('parameters', resourceSchemas,
        ['Workflow', 'ClusterWorkflow'], existingKeys);
    }

    // ReleaseBinding: spec.componentTypeEnvironmentConfigs[.nested...] → ComponentType environmentConfigs
    if (crdKind === 'ReleaseBinding' && (pathStr === 'spec.componentTypeEnvironmentConfigs' || pathStr.startsWith('spec.componentTypeEnvironmentConfigs.'))) {
      return getAllSchemaPropertyCompletions('environmentConfigs', resourceSchemas, undefined, existingKeys);
    }

    // ReleaseBinding: spec.traitEnvironmentConfigs → offer trait instance names as keys
    // (would need component resolution — skip for now)

    // Component: spec.traits[].parameters[.nested...] → lookup trait name → parameters schema
    if (crdKind === 'Component' && yamlPath.length >= 3 &&
        yamlPath[0] === 'spec' && yamlPath[1] === 'traits') {
      const paramsIdx = yamlPath.indexOf('parameters');
      if (paramsIdx >= 2) {
        // The trait entry under the cursor decides the schema; fall back to a
        // merged set when it can't be resolved (e.g. name not typed yet).
        const trait = offset !== undefined ? traitEntryAt(contents, offset) : undefined;
        if (trait?.name) {
          const items = getSchemaPropertyCompletions(trait.name, 'parameters', resourceSchemas,
            existingKeys, yamlPath.slice(paramsIdx + 1), trait.kind ? [trait.kind] : ['Trait', 'ClusterTrait']);
          if (items.length > 0) return items;
        }
        return getAllSchemaPropertyCompletions('parameters', resourceSchemas,
          ['Trait', 'ClusterTrait'], existingKeys);
      }
    }
  } catch {
    // Non-fatal
  }
  return [];
}

/** Which spec field names the type whose parameters a kind's spec.parameters fills in. */
const PARAMETER_TYPE_REFS: Record<string, { field: string; kinds: string[] }> = {
  Component: { field: 'componentType', kinds: ['ComponentType', 'ClusterComponentType'] },
  Project: { field: 'type', kinds: ['ProjectType', 'ClusterProjectType'] },
  Resource: { field: 'type', kinds: ['ResourceType', 'ClusterResourceType'] },
};

/**
 * The spec.traits[] entry the cursor is in: the last entry starting before
 * `offset` (the caller already knows the cursor is under spec.traits, and a
 * half-typed line can sit past the node's parsed end).
 */
function traitEntryAt(root: YAMLMap, offset: number): { name?: string; kind?: string } | undefined {
  const spec = root.get('spec');
  const traits = isMap(spec) ? spec.get('traits') : undefined;
  if (!isSeq(traits)) return undefined;
  let entry: YAMLMap | undefined;
  for (const item of traits.items) {
    if (isMap(item) && item.range && item.range[0] <= offset) entry = item;
  }
  if (!entry) return undefined;
  const name = entry.get('name');
  const kind = entry.get('kind');
  return {
    name: typeof name === 'string' ? name : undefined,
    kind: typeof kind === 'string' ? kind : undefined,
  };
}

/** Extract a scalar field value by walking a YAML path. */
function extractFieldValue(node: YAMLMap, fieldPath: string[]): string | undefined {
  let current: unknown = node;
  for (const key of fieldPath) {
    if (!isMap(current as Node)) return undefined;
    const map = current as YAMLMap;
    const pair = map.items.find(
      (item) => isPair(item) && isScalar(item.key) && String(item.key.value) === key,
    );
    if (!pair || !isPair(pair)) return undefined;
    current = pair.value;
  }
  if (isScalar(current as Node)) {
    return String((current as Scalar).value);
  }
  return undefined;
}

/** Get completions from a specific resource's schema. */
function getSchemaPropertyCompletions(
  resourceName: string,
  section: 'parameters' | 'environmentConfigs',
  resourceSchemas: ResourceSchemaCache,
  existingKeys: Set<string> = new Set(),
  subPath: string[] = [],
  kinds?: string[],
): CompletionItem[] {
  for (const [kind, kindSchemas] of Object.entries(resourceSchemas)) {
    if (kinds && !kinds.includes(kind)) continue;
    const schemaData = kindSchemas[resourceName];
    if (schemaData?.[section]) {
      let schema = schemaData[section] as Record<string, unknown>;
      if (subPath.length > 0) {
        const nested = resolveSchemaSubPath(schema, subPath);
        if (!nested) return [];
        schema = nested;
      }
      return openAPIV3SchemaToCompletions(schema, existingKeys);
    }
  }
  return [];
}

/** Get merged completions from all resources' schemas (used when specific resource unknown). */
function getAllSchemaPropertyCompletions(
  section: 'parameters' | 'environmentConfigs',
  resourceSchemas: ResourceSchemaCache,
  kindFilter?: string[],
  existingKeys: Set<string> = new Set(),
): CompletionItem[] {
  const seen = new Set<string>();
  const items: CompletionItem[] = [];

  for (const [kind, kindSchemas] of Object.entries(resourceSchemas)) {
    if (kindFilter && !kindFilter.includes(kind)) continue;
    for (const schemaData of Object.values(kindSchemas)) {
      if (schemaData[section]) {
        for (const item of openAPIV3SchemaToCompletions(schemaData[section] as Record<string, unknown>, existingKeys)) {
          if (!seen.has(item.label)) {
            seen.add(item.label);
            items.push(item);
          }
        }
      }
    }
  }
  return items;
}

/**
 * Walk into a schema following a sub-path through nested properties.
 * Resolves $ref at each level. Returns the schema at the target depth, or undefined.
 */
function resolveSchemaSubPath(
  schema: Record<string, unknown>,
  subPath: string[],
): Record<string, unknown> | undefined {
  const defs = (schema.$defs ?? schema.definitions ?? {}) as Record<string, Record<string, unknown>>;
  let current = schema;

  for (const segment of subPath) {
    const props = current.properties as Record<string, Record<string, unknown>> | undefined;
    if (!props?.[segment]) return undefined;

    let next = props[segment];
    // Resolve $ref
    const ref = next.$ref as string | undefined;
    if (ref) {
      const match = ref.match(/^#\/\$defs\/(\w+)$/) ?? ref.match(/^#\/definitions\/(\w+)$/);
      if (match && defs[match[1]]) {
        next = defs[match[1]];
      }
    }
    current = next;
  }

  return current;
}

/** Convert an openAPIV3Schema to completion items for its properties. */
function openAPIV3SchemaToCompletions(
  schema: Record<string, unknown>,
  existingKeys: Set<string> = new Set(),
): CompletionItem[] {
  const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
  if (!props) return [];

  const defs = (schema.$defs ?? schema.definitions ?? {}) as Record<string, Record<string, unknown>>;
  const items: CompletionItem[] = [];

  for (const [name, propSchema] of Object.entries(props)) {
    if (existingKeys.has(name)) continue;
    // Resolve $ref
    let resolved = propSchema;
    const ref = propSchema.$ref as string | undefined;
    if (ref) {
      const match = ref.match(/^#\/\$defs\/(\w+)$/) ?? ref.match(/^#\/definitions\/(\w+)$/);
      if (match && defs[match[1]]) {
        resolved = defs[match[1]];
      }
    }

    const type = resolved.type as string | undefined;
    const defaultVal = resolved.default;
    const enumVals = resolved.enum as string[] | undefined;

    let detail = type ?? 'any';
    if (defaultVal !== undefined) detail += ` (default: ${typeof defaultVal === 'object' ? JSON.stringify(defaultVal) : defaultVal})`;

    const item: CompletionItem = {
      label: name,
      kind: CompletionItemKind.Property,
      detail,
      documentation: enumVals ? `Enum: ${enumVals.join(', ')}` : undefined,
      insertTextFormat: InsertTextFormat.Snippet,
    };

    if (type === 'object') {
      item.insertText = `${name}:\n  $0`;
    } else if (enumVals) {
      item.insertText = `${name}: \${1|${enumVals.join(',')}|}`;
    } else if (type === 'boolean') {
      item.insertText = `${name}: \${1|true,false|}`;
    } else if (defaultVal !== undefined && typeof defaultVal !== 'object') {
      item.insertText = `${name}: ${defaultVal}`;
    } else {
      item.insertText = `${name}: $0`;
    }

    items.push(item);
  }

  return items;
}

function formatSchemaType(schema: JsonSchema): string {
  if (schema.enum) {
    return `enum: ${schema.enum.join(' | ')}`;
  }
  if (schema.type === 'array' && schema.items) {
    return `${formatSchemaType(schema.items)}[]`;
  }
  return schema.type ?? 'any';
}
