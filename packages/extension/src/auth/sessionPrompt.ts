// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import * as vscode from 'vscode';
import type { OccConfigAuthProvider } from './authProvider';

/** Messages of errors caused by a missing or expired login (from the extension, occ and the API). */
const AUTH_ERROR =
  /not authenticated|not connected to openchoreo|authentication required|session (has )?expired|unauthori[sz]ed|\b401\b|token (is |has )?expired|invalid[_ ]token|run "?occ login/i;

/** Whether `error` failed because the user is not logged in, or their session expired. */
export function isAuthError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return AUTH_ERROR.test(message);
}

let authProvider: OccConfigAuthProvider | undefined;
let showing = false;

/** Gives the login prompt the session it describes. */
export function registerSessionPrompt(provider: OccConfigAuthProvider): void {
  authProvider = provider;
}

/**
 * Tells the user they must log in, with a Log In button (or, when the control
 * plane did not answer, that it can't be reached, with Retry). Only one prompt shows
 * at a time: actions that fail together (a sidebar refresh, an open editor) ask once.
 */
export async function promptLogin(): Promise<void> {
  // The sidebar and the status bar follow: they show the expired session too.
  void authProvider?.checkSession();
  if (showing) return;
  showing = true;
  try {
    if (authProvider?.isUnreachable()) {
      const url = authProvider.getContextInfo()?.controlPlaneUrl;
      if (await vscode.window.showWarningMessage(`Can't reach the OpenChoreo control plane${url ? ` at ${url}` : ''}. Check your network or VPN.`, 'Retry')) {
        await authProvider.checkSession();
      }
      return;
    }
    const message = authProvider?.getSession()
      ? 'Your OpenChoreo session has expired. Log in again to continue.'
      : 'You are not logged in to OpenChoreo.';
    if (await vscode.window.showWarningMessage(message, 'Log In')) {
      await vscode.commands.executeCommand('openchoreo.login');
    }
  } finally {
    showing = false;
  }
}

/** Shows `prefix: <error>` (the error alone without a prefix), or the login prompt when the error is a session error. */
export function showActionError(prefix: string, error: unknown): void {
  if (isAuthError(error)) {
    void promptLogin();
    return;
  }
  const message = error instanceof Error ? error.message : error === undefined ? 'Unknown error' : String(error);
  void vscode.window.showErrorMessage(prefix ? `${prefix}: ${message}` : message);
}
