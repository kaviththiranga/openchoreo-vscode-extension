// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/** Test helper: completions at the `|` in a YAML file, as the server computes them. */
import * as path from 'path';
import type { CompletionItem, TextEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getCompletionItems, type CompletionData } from '../completion/completionProvider';
import { documentAt } from '../documents';
import { loadSchemas, type CrdSchemaMap } from '../schemas/schemaLoader';
import { useCelModel } from '../completion/cel/types';
import { BASE_VERSION, type SchemaVersion } from '../openchoreoVersion';

const SCHEMAS_DIR = path.resolve(__dirname, '../../../../schemas');
export let schemas: CrdSchemaMap = loadSchemas(SCHEMAS_DIR);

/** Follow an OpenChoreo version's schemas and CEL model (reset with `useVersion()` after the test). */
export function useVersion(version: SchemaVersion = BASE_VERSION): void {
  schemas = loadSchemas(SCHEMAS_DIR, version);
  useCelModel(version);
}

export function complete(textWithCursor: string, data: CompletionData = {}): CompletionItem[] {
  const offset = textWithCursor.indexOf('|');
  if (offset < 0) throw new Error('no | cursor in the text');
  const file = TextDocument.create('file:///test.yaml', 'yaml', 1, textWithCursor.slice(0, offset) + textWithCursor.slice(offset + 1));
  const { document, kind } = documentAt(file, offset);
  const schema = kind ? schemas[kind] ?? null : null;
  return getCompletionItems(document, document.positionAt(offset), schema, data.resourceNames ?? {}, kind, data.resourceSchemas ?? {}, { ...data, file });
}

export const labels = (text: string, data?: CompletionData) => complete(text, data).map((i) => i.label);

export function item(text: string, name: string, data?: CompletionData): CompletionItem {
  const found = complete(text, data).find((i) => i.label === name);
  if (!found) throw new Error(`no completion "${name}" in: ${labels(text, data).join(', ')}`);
  return found;
}

/** The text an item inserts (its text edit, else insertText or label). */
export const inserted = (i: CompletionItem) => (i.textEdit as TextEdit | undefined)?.newText ?? i.insertText ?? i.label;

/** A YAML file from lines, with a header for the kind. */
export function yaml(kind: string, ...lines: string[]): string {
  return ['apiVersion: openchoreo.dev/v1alpha1', `kind: ${kind}`, 'metadata:', '  name: test', ...lines].join('\n');
}
