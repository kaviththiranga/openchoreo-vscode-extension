// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import {
  createConnection,
  TextDocuments,
  ProposedFeatures,
  InitializeParams,
  InitializeResult,
  TextDocumentSyncKind,
  CompletionItem,
  Hover,
  CodeActionKind,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { detectCrdKind } from './validation/crdDetector';
import { validateDocument } from './validation/validator';
import { getCompletionItems, type ResourceDetails } from './completion/completionProvider';
import { getHoverInfo } from './hover/hoverProvider';
import { getDocumentSymbols } from './symbols/documentSymbolProvider';
import { loadSchemas, CrdSchemaMap } from './schemas/schemaLoader';
import { documentAt, isolatedDocuments } from './documents';
import { getCodeActions } from './codeActions';
import { getDefinition } from './definitions';
import { getReferences, prepareRename, rename } from './references';
import { getSignatureHelp } from './signatureHelp';
import { getInlayHints } from './inlayHints';
import { sameFileNames } from './completion/context';
import { documentNamespace, effectiveNames } from './validation/referenceScope';
import { schemaVersionOf, type SchemaVersion } from './openchoreoVersion';
import { useCelModel } from './completion/cel/types';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

let schemas: CrdSchemaMap;
let schemasPath: string | undefined;
let schemaVersion: SchemaVersion;

/** Follow an OpenChoreo version: its CRD schemas and CEL model. */
function useVersion(version: string | undefined): boolean {
  const next = schemaVersionOf(version);
  if (next === schemaVersion) return false;
  schemaVersion = next;
  schemas = loadSchemas(schemasPath, next);
  useCelModel(next);
  connection.console.log(`[OpenChoreo] Using OpenChoreo ${next} schemas (${version ?? 'no version given'})`);
  return true;
}

/** Cache of resource names by kind, pushed from the extension via notification. */
let resourceNames: Record<string, string[]> = {};

connection.onInitialize((params: InitializeParams): InitializeResult => {
  const options = params.initializationOptions as { schemasPath?: string; openchoreoVersion?: string } | undefined;
  schemasPath = options?.schemasPath;
  useVersion(options?.openchoreoVersion);

  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: {
        resolveProvider: false,
        triggerCharacters: ['.', ':', ' ', '$', '{', '-', "'", '"', '/', '['],
      },
      hoverProvider: true,
      codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
      definitionProvider: true,
      referencesProvider: true,
      renameProvider: { prepareProvider: true },
      inlayHintProvider: true,
      signatureHelpProvider: { triggerCharacters: ['(', ','], retriggerCharacters: [','] },
      documentSymbolProvider: true,
    },
  };
});

// The OpenChoreo version to follow changed (connected to another server, or the setting changed).
connection.onNotification('openchoreo/setVersion', (params: { version?: string }) => {
  if (useVersion(params?.version)) documents.all().forEach((d) => void validateTextDocument(d));
});

// Handle resource name updates from the extension
connection.onNotification(
  'openchoreo/updateResources',
  (params: Record<string, string[]>) => {
    resourceNames = params;
    const summary = Object.entries(params)
      .map(([k, v]) => `${k}(${v.length})`)
      .join(', ');
    connection.console.log(`[OpenChoreo] Received resource names: ${summary}`);
  },
);

/** Cache of resource schemas (parameters/environmentConfigs openAPIV3Schema) by kind and name. */
let resourceSchemas: Record<string, Record<string, { parameters?: unknown; environmentConfigs?: unknown }>> = {};

// Handle resource schema updates from the extension
connection.onNotification(
  'openchoreo/updateResourceSchemas',
  (params: Record<string, Record<string, { parameters?: unknown; environmentConfigs?: unknown }>>) => {
    resourceSchemas = params;
    const total = Object.values(params).reduce((sum, m) => sum + Object.keys(m).length, 0);
    const detail = Object.entries(params).map(([kind, m]) => {
      const names = Object.keys(m);
      return `${kind}(${names.length}): ${names.join(', ')}`;
    }).join(' | ');
    connection.console.log(`[OpenChoreo] Received resource schemas: ${total} — ${detail}`);
    void connection.languages.inlayHint.refresh().catch(() => { /* client without refresh support */ });
  },
);

/** Components, projects and resources with the references completions follow (types, traits). */
let resourceDetails: ResourceDetails = {};

connection.onNotification('openchoreo/updateResourceDetails', (params: ResourceDetails) => {
  resourceDetails = params ?? {};
  connection.console.log(`[OpenChoreo] Received resource details: ${Object.entries(resourceDetails).map(([k, v]) => `${k}(${Object.keys(v ?? {}).length})`).join(', ')}`);
});

/**
 * Validate YAML text that may not be open in an editor, for the extension's
 * chat tools. Returns the detected kind (null when the text is not an
 * OpenChoreo resource) and the diagnostics the editor would show.
 */
connection.onRequest('openchoreo/validate', (params: { text: string }) => {
  const document = TextDocument.create('untitled:openchoreo-validate.yaml', 'yaml', 1, params.text);
  return { kind: detectCrdKind(params.text) ?? null, diagnostics: diagnosticsFor(document) };
});

/** Diagnostics for every OpenChoreo resource in a file, one per YAML document. */
/** The namespace the cluster's names were listed for, and the names the GitOps repository declares by namespace. */
let resourceScope: { namespace?: string; repository?: Record<string, Record<string, string[]>> } = {};

function diagnosticsFor(file: TextDocument) {
  const parts = isolatedDocuments(file);
  const fileNames = parts.length > 1 ? sameFileNames(file) : {};
  return parts.flatMap(({ document, kind, start, end }) => {
    const schema = kind ? schemas[kind] : undefined;
    if (!schema) return [];
    const docNamespace = documentNamespace(file.getText().slice(start, end));
    const names = effectiveNames(
      { cluster: resourceNames, clusterNamespace: resourceScope.namespace, repository: resourceScope.repository, sameFile: fileNames },
      docNamespace,
    );
    return validateDocument(document.getText(), schema, file, names, docNamespace ?? resourceScope.namespace);
  });
}

// Bundled server only: which namespace the names are for, and what the repository declares per namespace.
connection.onNotification('openchoreo/updateResourceScope', (params: typeof resourceScope) => {
  resourceScope = params ?? {};
  documents.all().forEach((d) => void validateTextDocument(d));
});

// Validate documents on open and change
documents.onDidChangeContent((change) => {
  validateTextDocument(change.document);
});

async function validateTextDocument(
  textDocument: TextDocument,
): Promise<void> {
  // Files without OpenChoreo resources get (and clear) no diagnostics.
  connection.sendDiagnostics({
    uri: textDocument.uri,
    diagnostics: diagnosticsFor(textDocument),
  });
}

// Provide completions
connection.onCompletion((params): CompletionItem[] => {
  const document = documents.get(params.textDocument.uri);
  if (!document) {
    return [];
  }

  const { document: current, kind } = documentAt(document, document.offsetAt(params.position));
  // Pass null schema if no CRD detected or no schema — completions can still
  // offer apiVersion/kind bootstrap and empty-doc scaffolds
  const schema = kind ? (schemas[kind] ?? null) : null;

  return getCompletionItems(current, params.position, schema, resourceNames, kind, resourceSchemas, {
    details: resourceDetails, schemas, file: document, scope: resourceScope,
  });
});

// Provide hover info
connection.onHover((params): Hover | null => {
  const document = documents.get(params.textDocument.uri);
  if (!document) {
    return null;
  }

  const { document: current, kind } = documentAt(document, document.offsetAt(params.position));
  const schema = kind ? schemas[kind] : undefined;
  return schema ? getHoverInfo(current, params.position, schema, {
    kind, resourceNames, resourceSchemas, details: resourceDetails, file: document, scope: resourceScope,
  }) : null;
});

// Provide document symbols (outline view, breadcrumbs)
connection.onCodeAction((params) => {
  const document = documents.get(params.textDocument.uri);
  return document ? getCodeActions(params, document) : [];
});

connection.onDefinition((params) => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return [];
  const { document: current, kind } = documentAt(document, document.offsetAt(params.position));
  return getDefinition(document, current, params.position, kind);
});

connection.languages.inlayHint.on((params) => {
  const document = documents.get(params.textDocument.uri);
  return document ? getInlayHints(document, params.range, schemas, { resourceNames, resourceSchemas, details: resourceDetails }) : [];
});

connection.onSignatureHelp((params) => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return null;
  const { document: current, kind } = documentAt(document, document.offsetAt(params.position));
  return getSignatureHelp(current, params.position, kind);
});

connection.onReferences((params) => {
  const document = documents.get(params.textDocument.uri);
  return document ? getReferences(document, params.position, params.context.includeDeclaration) : [];
});

connection.onPrepareRename((params) => {
  const document = documents.get(params.textDocument.uri);
  return document ? prepareRename(document, params.position) : null;
});

connection.onRenameRequest((params) => {
  const document = documents.get(params.textDocument.uri);
  return document ? rename(document, params.position, params.newName) : null;
});

connection.onDocumentSymbol((params) => {
  const document = documents.get(params.textDocument.uri);
  if (!document) {
    return [];
  }
  return getDocumentSymbols(document);
});

documents.listen(connection);
connection.listen();
