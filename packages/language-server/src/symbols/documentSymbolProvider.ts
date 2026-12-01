// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import {
  DocumentSymbol,
  SymbolKind,
  Range,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import {
  parseDocument,
  isMap,
  isSeq,
  isScalar,
  isPair,
  YAMLMap,
  YAMLSeq,
  Scalar,
  Node,
} from 'yaml';
import { isolatedDocuments } from '../documents';

/**
 * Extract document symbols from an OpenChoreo YAML file.
 * Provides outline view, breadcrumb navigation, and Go to Symbol. A file
 * with several YAML documents gets one entry per document, named by its
 * kind and name.
 */
export function getDocumentSymbols(file: TextDocument): DocumentSymbol[] {
  const documents = isolatedDocuments(file);
  if (documents.length === 1) return symbolsOf(file);
  return documents.flatMap(({ document, start, end }) => {
    const children = symbolsOf(document);
    if (children.length === 0) return [];
    const detail = (name: string, list = children) => list.find((c) => c.name === name)?.detail;
    const name = detail('name', children.find((c) => c.name === 'metadata')?.children);
    return [{
      name: [detail('kind') ?? 'Document', name].filter(Boolean).join(' '),
      kind: SymbolKind.Module,
      range: { start: file.positionAt(start), end: file.positionAt(end) },
      selectionRange: children[0].selectionRange,
      children,
    }];
  });
}

function symbolsOf(textDocument: TextDocument): DocumentSymbol[] {
  const text = textDocument.getText();

  try {
    const doc = parseDocument(text, { keepSourceTokens: true });
    if (!doc.contents || !isMap(doc.contents)) {
      return [];
    }

    return mapToSymbols(doc.contents, textDocument);
  } catch {
    return [];
  }
}

function mapToSymbols(
  node: YAMLMap,
  textDocument: TextDocument,
  inProperties = false,
): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = [];

  for (const item of node.items) {
    if (!isPair(item) || !isScalar(item.key)) {
      continue;
    }

    const key = String(item.key.value);
    const keyRange = getRange(item.key as Scalar, textDocument);
    if (!keyRange) continue;

    // Full range must contain selectionRange — use key start to value end
    const valueRange = getNodeFullRange(item.value as Node, textDocument);
    const fullRange: Range = {
      start: keyRange.start,
      end: valueRange ? valueRange.end : keyRange.end,
    };

    if (inProperties && isMap(item.value)) {
      // A property of a schema (parameters, environmentConfigs): its type, and its own properties.
      const nested = item.value.get('properties', true);
      symbols.push({
        name: key,
        detail: schemaDetail(item.value),
        kind: SymbolKind.Field,
        range: fullRange,
        selectionRange: keyRange,
        children: isMap(nested) ? mapToSymbols(nested, textDocument, true) : [],
      });
    } else if (isMap(item.value)) {
      // Object → recurse
      const children = mapToSymbols(item.value, textDocument, key === 'properties' && isSchema(node));
      symbols.push({
        name: key,
        kind: SymbolKind.Object,
        range: fullRange,
        selectionRange: keyRange,
        children,
      });
    } else if (isSeq(item.value)) {
      // Array → show items
      const children = seqToSymbols(item.value, key, textDocument);
      symbols.push({
        name: `${key} [${item.value.items.length}]`,
        kind: SymbolKind.Array,
        range: fullRange,
        selectionRange: keyRange,
        children,
      });
    } else if (isScalar(item.value)) {
      // Scalar value
      const valueStr = String(item.value.value ?? '');
      symbols.push({
        name: key,
        detail: valueStr.length > 50 ? valueStr.substring(0, 50) + '...' : valueStr,
        kind: SymbolKind.Property,
        range: fullRange,
        selectionRange: keyRange,
      });
    }
  }

  return symbols;
}

function seqToSymbols(
  node: YAMLSeq,
  _parentKey: string,
  textDocument: TextDocument,
): DocumentSymbol[] {
  const symbols: DocumentSymbol[] = [];

  node.items.forEach((item, index) => {
    if (isMap(item)) {
      // Try to find a name/label for the item
      const nameField = findNameField(item);
      const label = nameField ? `${nameField}` : `[${index}]`;

      const range = getNodeFullRange(item, textDocument);
      if (!range) return;

      const children = mapToSymbols(item, textDocument);
      // A template (resources[], creates[]): the kind it renders.
      const template = item.get('template', true);
      const rendered = isMap(template) ? template.get('kind') : undefined;
      symbols.push({
        name: label,
        ...(typeof rendered === 'string' ? { detail: rendered } : {}),
        kind: SymbolKind.Object,
        range,
        selectionRange: range,
        children,
      });
    } else if (isScalar(item)) {
      const range = getRange(item, textDocument);
      if (!range) return;

      symbols.push({
        name: String(item.value ?? `[${index}]`),
        kind: SymbolKind.Property,
        range,
        selectionRange: range,
      });
    }
  });

  return symbols;
}

/** True for a map that is a JSON Schema node (has `type`, `properties` or `$ref`). */
function isSchema(node: YAMLMap): boolean {
  return node.has('type') || node.has('$ref') || node.has('properties');
}

/** "integer = 1", "string", "Storage" ($ref): what a schema property holds. */
function schemaDetail(node: YAMLMap): string | undefined {
  const type = node.get('type');
  const ref = node.get('$ref');
  const items = node.get('items', true);
  const itemType = isMap(items) ? items.get('type') : undefined;
  const base = typeof ref === 'string' ? ref.replace(/^#\/(\$defs|definitions)\//, '')
    : type === 'array' && typeof itemType === 'string' ? `${itemType}[]`
      : typeof type === 'string' ? type : undefined;
  const fallback = node.get('default', true);
  const value = isScalar(fallback) ? ` = ${String(fallback.value)}` : '';
  return base ? base + value : undefined;
}

/** Try to find a recognizable name for an array item (map). */
function findNameField(node: YAMLMap): string | undefined {
  for (const field of ['name', 'id', 'instanceName', 'key', 'label']) {
    for (const item of node.items) {
      if (isPair(item) && isScalar(item.key) && String(item.key.value) === field) {
        if (isScalar(item.value)) {
          return String(item.value.value);
        }
      }
    }
  }
  return undefined;
}

function getRange(scalar: Scalar, textDocument: TextDocument): Range | undefined {
  const range = scalar.range;
  if (!range || range.length < 2) return undefined;
  return {
    start: textDocument.positionAt(range[0]),
    end: textDocument.positionAt(range[1]),
  };
}

function getNodeFullRange(node: Node | null, textDocument: TextDocument): Range | undefined {
  if (!node) return undefined;
  const range = node.range;
  if (!range || range.length < 2) return undefined;
  return {
    start: textDocument.positionAt(range[0]),
    end: textDocument.positionAt(range[1]),
  };
}
