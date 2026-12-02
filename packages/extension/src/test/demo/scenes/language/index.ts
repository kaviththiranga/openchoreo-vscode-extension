// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import type { Scene } from '../../demo';
import { bootstrapSnippets } from './bootstrapSnippets';
import { celCompletions } from './celCompletions';
import { celTypedMembers } from './celTypedMembers';
import { editorAssists } from './editorAssists';
import { editorRefactors } from './editorRefactors';
import { hoverAndOutline } from './hoverAndOutline';
import { liveValidation } from './liveValidation';
import { openchoreo14Yaml } from './openchoreo14Yaml';
import { parameterCompletions } from './parameterCompletions';
import { portalFormPreview } from './portalFormPreview';
import { componentEditor, pipelineEditor } from './visualEditors';
import { pasteAsWorkload, runbook, symbolSearch } from './editorIntegration';
import { smartCompletions } from './smartCompletions';

/**
 * Completions, validation, hover and outline in OpenChoreo YAML, with the
 * bundled language server. Workspaces: demo/seed/workspaces-language.sh.
 * url-shortener: smart-completions, parameter-completions, hover-and-outline, live-validation.
 * platform-config: cel-completions, cel-typed-members, editor-assists, editor-refactors, openchoreo-14-yaml, portal-form-preview, pipeline-editor, component-editor, symbol-search, paste-as-workload, runbook, bootstrap-snippets.
 */
export const languageScenes: Scene[] = [
  smartCompletions,
  parameterCompletions,
  // Before live-validation: its problems stay in the status bar after the file is gone.
  hoverAndOutline,
  liveValidation,
  celCompletions,
  celTypedMembers,
  editorAssists,
  editorRefactors,
  openchoreo14Yaml,
  portalFormPreview,
  pipelineEditor,
  componentEditor,
  symbolSearch,
  pasteAsWorkload,
  runbook,
  bootstrapSnippets,
];
