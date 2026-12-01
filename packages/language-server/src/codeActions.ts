// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Quick Fixes for the server's own diagnostics: put the closest valid name in
 * place (properties, enum values, references, CEL names), remove an unknown
 * property, add a missing required one, or create a referenced resource that
 * does not exist yet (through the extension's command).
 */
import { CodeAction, CodeActionKind, type CodeActionParams, type Diagnostic, TextEdit } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import type { FixData } from './validation/validator';

/** The extension command that opens a new resource of a kind with a name. */
export const CREATE_COMMAND = 'openchoreo.createNamedResource';

export function getCodeActions(params: CodeActionParams, document: TextDocument): CodeAction[] {
  const uri = params.textDocument.uri;
  const actions: CodeAction[] = [];
  for (const diagnostic of params.context.diagnostics) {
    if (diagnostic.source !== 'openchoreo' || !diagnostic.data) continue;
    const data = diagnostic.data as FixData;
    const fix = (title: string, edit: TextEdit, preferred = false): CodeAction => ({
      title, kind: CodeActionKind.QuickFix, diagnostics: [diagnostic], isPreferred: preferred, edit: { changes: { [uri]: [edit] } },
    });
    if (data.replace) actions.push(fix(`Change to '${data.replace}'`, TextEdit.replace(diagnostic.range, quoteLike(document.getText(diagnostic.range), data.replace)), true));
    if (data.insert) actions.push(fix(`Add ${quoted(diagnostic, 'the missing property')}`, TextEdit.insert(data.insert.position, data.insert.text), true));
    if (data.remove) actions.push(fix(`Remove ${quoted(diagnostic, 'the property')}`, TextEdit.del(data.remove)));
    if (data.create) {
      for (const kind of data.create.kinds) {
        actions.push({
          title: `Create ${kind} '${data.create.name}'`,
          kind: CodeActionKind.QuickFix,
          diagnostics: [diagnostic],
          command: { title: `Create ${kind}`, command: CREATE_COMMAND, arguments: [kind, data.create.name] },
        });
      }
    }
  }
  return actions;
}

/** Keep the quotes when the flagged value was quoted (the range covers them). */
function quoteLike(flagged: string, value: string): string {
  const q = flagged[0];
  return (q === '"' || q === "'") && flagged.endsWith(q) ? `${q}${value}${q}` : value;
}

/** The "name" a message quotes, or a fallback. */
const quoted = (d: Diagnostic, fallback: string) => {
  const name = /"([^"]+)"/.exec(d.message)?.[1];
  return name ? `"${name}"` : fallback;
};
