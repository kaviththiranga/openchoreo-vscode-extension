// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * CEL in role binding conditions (`spec.roleMappings[].conditions[].expression`):
 * the `resource.*` attributes the condition's actions support, and the names
 * those attributes compare against. The attribute registry mirrors
 * OpenChoreo v1.3.3 internal/authz/core/condition_registry.go.
 */
import { CompletionItem, CompletionItemKind, Diagnostic, DiagnosticSeverity, InsertTextFormat, TextEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { GLOBALS } from './cel/catalog';
import { analyze, tokenize } from './cel/scan';

/** The attributes conditions can read, and the kinds whose names they hold. */
export const ATTRIBUTES: Record<string, { description: string; kinds: string[] }> = {
  environment: { description: 'Environment associated with the resource', kinds: ['Environment'] },
  componentType: { description: 'ComponentType name referenced by the component', kinds: ['ComponentType', 'ClusterComponentType'] },
  resourceType: { description: 'ResourceType name referenced by the resource', kinds: ['ResourceType', 'ClusterResourceType'] },
  workflow: { description: 'Workflow name referenced by the workflow run', kinds: ['Workflow', 'ClusterWorkflow'] },
};

const env = ['environment'];
/** Which attributes each action supports (actions without any are not listed). */
const REGISTRY: Record<string, string[]> = {
  'component:create': ['componentType'], 'component:update': ['componentType'], 'component:delete': ['componentType'],
  'resource:create': ['resourceType'], 'resource:update': ['resourceType'], 'resource:delete': ['resourceType'],
  'workflowrun:create': ['workflow'], 'workflowrun:update': ['workflow'], 'workflowrun:delete': ['workflow'],
  'releasebinding:create': env, 'releasebinding:view': env, 'releasebinding:update': env, 'releasebinding:delete': env,
  'resourcereleasebinding:create': env, 'resourcereleasebinding:view': env, 'resourcereleasebinding:update': env, 'resourcereleasebinding:delete': env,
  'projectreleasebinding:create': env, 'projectreleasebinding:view': env, 'projectreleasebinding:update': env, 'projectreleasebinding:delete': env,
  'component:exec': env, 'component:connect': env, 'resource:connect': env, 'resource:readSecrets': env,
  'logs:view': env, 'wirelogs:view': env, 'metrics:view': env, 'traces:view': env,
};

export const BINDING_KINDS = ['AuthzRoleBinding', 'ClusterAuthzRoleBinding'];
export const EXPRESSION_PATH = /^spec\.roleMappings\.\[\]\.conditions\.\[\]\.expression$/;

/**
 * The attributes every action of a condition supports. `*` and `<resource>:*`
 * expand over the known actions (the cluster's, else the registry's).
 */
export function conditionAttributes(actions: string[], known: string[] = []): string[] {
  if (!actions.length) return Object.keys(ATTRIBUTES);
  const universe = known.length ? known : Object.keys(REGISTRY);
  let result: Set<string> | undefined;
  for (const pattern of actions) {
    const expanded = pattern === '*' ? universe : pattern.endsWith(':*') ? universe.filter((a) => a.startsWith(pattern.slice(0, -1))) : [pattern];
    if (!expanded.length) return [];
    let per: Set<string> | undefined;
    for (const action of expanded) {
      const attrs = new Set(REGISTRY[action] ?? []);
      per = per ? new Set([...per].filter((a) => attrs.has(a))) : attrs;
    }
    result = result ? new Set([...result].filter((a) => per!.has(a))) : per;
  }
  return [...(result ?? [])];
}

/** Completions for a condition expression; `prefix` is its text up to the cursor, starting at `start`. */
export function conditionCompletions(prefix: string, actions: string[], names: Record<string, string[]>, edit: (from: number, text: string) => TextEdit): CompletionItem[] {
  const attributes = conditionAttributes(actions, names.AuthzAction);
  // Inside a string compared with an attribute: the names it can hold.
  const compared = /resource\.(\w+)\s*(?:==|!=|in\s*\[[^\]]*?)\s*(?:,\s*)?["']([^"']*)$/.exec(prefix);
  if (compared && ATTRIBUTES[compared[1]]) {
    const from = prefix.length - compared[2].length;
    const values = ATTRIBUTES[compared[1]].kinds.flatMap((k) => (names[k] ?? []).map((n) => ({ n: n.includes('/') ? n.slice(n.indexOf('/') + 1) : n, k })));
    return [...new Map(values.map((v) => [v.n, v])).values()].map(({ n, k }) => ({ label: n, kind: CompletionItemKind.Reference, detail: k, textEdit: edit(from, n) }));
  }
  const { target } = analyze(prefix);
  if (!target) return [];
  if (target.mode === 'member') {
    const chain = target.chain;
    if (chain.length !== 1 || chain[0].k !== 'id' || chain[0].name !== 'resource') return [];
    return attributes.map((a) => ({ label: a, kind: CompletionItemKind.Field, detail: 'string', documentation: ATTRIBUTES[a].description, textEdit: edit(target.from, a) }));
  }
  if (target.mode !== 'top') return [];
  return [
    {
      label: 'resource', kind: CompletionItemKind.Variable, detail: 'object',
      documentation: attributes.length ? `Attributes for these actions: ${attributes.map((a) => `\`${a}\``).join(', ')}.` : 'These actions support no attributes.',
      textEdit: edit(target.from, 'resource'), sortText: '0',
    },
    ...GLOBALS.map((fn) => ({ label: fn.name, kind: CompletionItemKind.Function, documentation: fn.doc, insertTextFormat: InsertTextFormat.Snippet, textEdit: edit(target.from, fn.name + fn.args), sortText: `1${fn.name}` })),
    ...['true', 'false', 'null', 'in'].map((kw) => ({ label: kw, kind: CompletionItemKind.Keyword, textEdit: edit(target.from, kw), sortText: `2${kw}` })),
  ];
}

/** Warnings for `resource.<attribute>` the condition's actions do not support. */
export function checkConditions(document: TextDocument, kind: string | undefined, knownActions: string[] = []): Diagnostic[] {
  if (!kind || !BINDING_KINDS.includes(kind)) return [];
  const diagnostics: Diagnostic[] = [];
  let doc: ReturnType<typeof parseDocument>;
  try { doc = parseDocument(document.getText()); } catch { return []; }
  const mappings = doc.getIn(['spec', 'roleMappings'], true);
  if (!isSeq(mappings)) return [];
  for (const mapping of mappings.items) {
    const conditions = isMap(mapping) ? mapping.get('conditions', true) : undefined;
    if (!isSeq(conditions)) continue;
    for (const condition of conditions.items) {
      if (!isMap(condition)) continue;
      const expression = condition.get('expression', true);
      if (!isScalar(expression) || typeof expression.value !== 'string' || !expression.range) continue;
      const actions = (condition.toJSON() as { actions?: unknown }).actions;
      const available = conditionAttributes(Array.isArray(actions) ? actions.filter((a): a is string => typeof a === 'string') : [], knownActions);
      const source = document.getText().slice(expression.range[0], expression.range[1]);
      const base = expression.range[0] + (source.startsWith('"') || source.startsWith("'") ? 1 : 0);
      const tokens = tokenize(expression.value);
      tokens.forEach((tok, i) => {
        if (tok.t !== 'id' || tokens[i - 1]?.v !== '.' || tokens[i - 2]?.v !== 'resource' || available.includes(tok.v)) return;
        diagnostics.push({
          severity: DiagnosticSeverity.Warning,
          range: { start: document.positionAt(base + tok.s), end: document.positionAt(base + tok.e) },
          message: available.length
            ? `'${tok.v}' is not an attribute these actions support. Available: ${available.join(', ')}.`
            : `These actions support no condition attributes, so 'resource.${tok.v}' is not available.`,
          source: 'openchoreo',
          code: 'cel-unknown',
        });
      });
    }
  }
  return diagnostics;
}
