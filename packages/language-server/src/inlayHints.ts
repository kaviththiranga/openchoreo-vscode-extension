// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Inlay hints for schema defaults: after a section whose schema comes from
 * another resource (a Component's parameters from its ComponentType, a
 * binding's environment configs, …), the defaults of the keys it leaves out,
 * so you see what the platform will use: `parameters:  replicas: 1, port: 8080`.
 */
import { InlayHint, InlayHintKind, type Range } from 'vscode-languageserver/node';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { isMap, isPair, isScalar, isSeq, parseDocument, type Node as YamlNode } from 'yaml';
import { dynamicContext, type CompletionData } from './completion/context';
import { ITEM, type PathSegment } from './completion/cursor';
import { nodeAt, normalize, type Node, type Schema } from './completion/schemaWalk';
import { isolatedDocuments } from './documents';
import type { CrdSchemaMap } from './schemas/schemaLoader';

/** Sources that are not another resource's own schema. */
const GENERIC = /^(Kubernetes|JSON Schema|any )/;

export function getInlayHints(file: TextDocument, range: Range, schemas: CrdSchemaMap, data: CompletionData): InlayHint[] {
  const from = file.offsetAt(range.start);
  const to = file.offsetAt(range.end);
  const hints: InlayHint[] = [];
  for (const { document, kind, start, end } of isolatedDocuments(file)) {
    const schema = kind ? schemas[kind] : undefined;
    if (!kind || !schema || end < from || start > to) continue;
    let parsed: ReturnType<typeof parseDocument>;
    try { parsed = parseDocument(document.getText()); } catch { continue; }
    const root: Node = { schema: schema as Schema, root: schema as Schema };
    const contextAt = (offset: number) =>
      dynamicContext(document, document.positionAt(offset), kind, data.resourceNames ?? {}, data.resourceSchemas ?? {}, { ...data, file }).dynamic;
    // List items pick their entry (e.g. which trait) by offset; everything else shares one context.
    const shared = contextAt(start);
    const visit = (node: YamlNode | null | undefined, path: PathSegment[]) => {
      if (isSeq(node)) { for (const item of node.items) visit(item as YamlNode, [...path, ITEM]); return; }
      if (!isMap(node)) return;
      for (const pair of node.items) {
        if (!isPair(pair) || !isScalar(pair.key) || !pair.key.range) continue;
        const keyOffset = pair.key.range[0];
        const value = pair.value as YamlNode | null;
        const keyPath = [...path, String((pair.key as { value: unknown }).value)];
        if (!(value === null || isMap(value) || isSeq(value) || (isScalar(value) && value.value === null))) continue;
        const section = nodeAt(root, keyPath, keyPath.includes(ITEM) ? contextAt(keyOffset) : shared);
        // Nothing below a key the schema doesn't know, or below a Kubernetes template, comes from another resource.
        if (!section || (section.source && GENERIC.test(section.source))) continue;
        if (section.source && !isSeq(value) && keyOffset >= from && keyOffset <= to) {
          const hint = defaultsHint(document, keyOffset, section, isMap(value) ? value : undefined);
          if (hint) hints.push(hint);
        }
        visit(value, keyPath);
      }
    };
    visit(parsed.contents as YamlNode, []);
  }
  return hints;
}

/** The defaults of the properties `map` leaves out, at the end of its key's line. */
function defaultsHint(document: TextDocument, keyOffset: number, section: Node, map: YAMLMapLike | undefined): InlayHint | undefined {
  const { schema, root } = normalize(section);
  const set = new Set(map ? map.items.flatMap((p) => (isPair(p) && isScalar(p.key) ? [String((p.key as { value: unknown }).value)] : [])) : []);
  const defaults = Object.entries(schema.properties ?? {}).flatMap(([name, prop]) => {
    if (set.has(name)) return [];
    const resolved = normalize({ schema: prop as Schema, root }).schema;
    return 'default' in resolved ? [`${name}: ${format(resolved.default)}`] : [];
  });
  if (!defaults.length) return undefined;
  const text = document.getText();
  const newline = text.indexOf('\n', keyOffset);
  const endOfLine = newline < 0 ? text.length : text[newline - 1] === '\r' ? newline - 1 : newline;
  return {
    position: document.positionAt(endOfLine),
    label: defaults.join(', '),
    kind: InlayHintKind.Parameter,
    paddingLeft: true,
    tooltip: `Defaults from ${section.source}: what the platform uses for the keys not set here.`,
  };
}

type YAMLMapLike = { items: unknown[] };

function format(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
}
