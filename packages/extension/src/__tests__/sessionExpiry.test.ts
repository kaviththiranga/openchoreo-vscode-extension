// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { OccConfigAuthProvider } from '../auth/authProvider';
import { isAuthError, promptLogin, registerSessionPrompt, showActionError } from '../auth/sessionPrompt';
import { SidebarViewProvider } from '../webview/sidebarViewProvider';
import type { ExtToWebviewMessage } from '../webview/protocol';

function jwt(expSeconds: number): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ sub: 'u', exp: expSeconds })}.sig`;
}

function writeConfig(file: string, token: string): void {
  fs.writeFileSync(file, [
    'currentContext: vps',
    'controlplanes: [{name: cp, url: "http://cp"}]',
    `credentials: [{name: me, clientId: c, token: "${token}", refreshToken: r, clientSecret: "", authMethod: pkce}]`,
    'contexts: [{name: vps, controlplane: cp, credentials: me, namespace: default, project: "", component: ""}]',
  ].join('\n'));
}

describe('session expiry', () => {
  let dir: string;
  let file: string;
  let auth: OccConfigAuthProvider;
  let refresh: ReturnType<typeof vi.fn>;
  let changes: number;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'occ-'));
    file = path.join(dir, 'config');
    writeConfig(file, jwt(Date.now() / 1000 - 10));
    vi.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({ get: () => file } as never);
    auth = new OccConfigAuthProvider({ subscriptions: [] } as never);
    refresh = vi.fn(async (): Promise<{ token?: string; unreachable?: boolean }> => ({}));
    (auth as unknown as { refreshWithRetry: typeof refresh }).refreshWithRetry = refresh;
    changes = 0;
    auth.onDidChangeSession(() => changes++);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('notices a token that expired and could not be refreshed, once', async () => {
    expect(auth.isExpired()).toBe(false);
    expect(await auth.checkSession()).toBe(true);
    expect(auth.isExpired()).toBe(true);
    expect(changes).toBe(1);
    // Asking again (the sidebar, the status bar) changes nothing more.
    expect(await auth.checkSession()).toBe(false);
    expect(await auth.getToken()).toBeUndefined();
    expect(changes).toBe(1);
  });

  it('comes back when a later refresh works', async () => {
    await auth.checkSession();
    refresh.mockResolvedValueOnce({ token: 'fresh' });
    expect(await auth.checkSession()).toBe(true);
    expect(auth.isExpired()).toBe(false);
    expect(changes).toBe(2);
  });

  it('is cleared by a new login', async () => {
    await auth.checkSession();
    writeConfig(file, jwt(Date.now() / 1000 + 3600));
    auth.reload();
    expect(auth.isExpired()).toBe(false);
    expect(await auth.getToken()).toBeTruthy();
  });

  it('tells an unreachable control plane from an expired session, and comes back with the network', async () => {
    refresh.mockResolvedValue({ unreachable: true });
    expect(await auth.checkSession()).toBe(true);
    expect(auth.isUnreachable()).toBe(true);
    expect(auth.isExpired()).toBe(false);
    expect(auth.noClientLabel()).toMatch(/Can't reach/);
    expect(await auth.checkSession()).toBe(false);
    refresh.mockResolvedValue({ token: 'fresh' });
    expect(await auth.checkSession()).toBe(true);
    expect(auth.isUnreachable()).toBe(false);
    expect(changes).toBe(2);
  });

  it('keeps a valid token as is', async () => {
    writeConfig(file, jwt(Date.now() / 1000 + 3600));
    auth.reload();
    changes = 0;
    expect(await auth.checkSession()).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(changes).toBe(0);
  });
});

describe('login prompt', () => {
  let warn: ReturnType<typeof vi.fn>;
  let execute: ReturnType<typeof vi.fn>;
  let error: ReturnType<typeof vi.fn>;
  let session: object | undefined;

  beforeEach(() => {
    warn = vi.fn(async () => 'Log In');
    error = vi.fn(async () => undefined);
    execute = vi.fn(async () => undefined);
    Object.assign(vscode.window, { showWarningMessage: warn, showErrorMessage: error });
    Object.assign(vscode.commands, { executeCommand: execute });
    session = {};
    registerSessionPrompt({ getSession: () => session, checkSession: async () => false, isUnreachable: () => false } as never);
  });

  it('recognizes errors of a missing or expired login', () => {
    for (const message of [
      'cannot open openchoreo://x/a.yaml. Detail: Not authenticated. Run "occ login" first.',
      'Request failed with status 401',
      'Unauthorized',
      'token has expired',
      'invalid_token',
      'Session expired',
    ]) expect(isAuthError(new Error(message)), message).toBe(true);
    for (const message of ['Forbidden', 'Resource not found', 'Failed to fetch projects']) {
      expect(isAuthError(new Error(message)), message).toBe(false);
    }
    expect(isAuthError(undefined)).toBe(false);
  });

  it('offers Log In and runs the login', async () => {
    await promptLogin();
    expect(warn).toHaveBeenCalledWith('Your OpenChoreo session has expired. Log in again to continue.', 'Log In');
    expect(execute).toHaveBeenCalledWith('openchoreo.login');
  });

  it('offers Retry, not Log In, when the control plane is unreachable', async () => {
    const checkSession = vi.fn(async () => false);
    registerSessionPrompt({ getSession: () => session, checkSession, isUnreachable: () => true, getContextInfo: () => ({ controlPlaneUrl: 'http://cp' }) } as never);
    warn.mockResolvedValue('Retry');
    await promptLogin();
    expect(warn).toHaveBeenCalledWith("Can't reach the OpenChoreo control plane at http://cp. Check your network or VPN.", 'Retry');
    expect(execute).not.toHaveBeenCalled();
    expect(checkSession).toHaveBeenCalledTimes(2);
  });

  it('says "not logged in" without a session', async () => {
    session = undefined;
    await promptLogin();
    expect(warn).toHaveBeenCalledWith('You are not logged in to OpenChoreo.', 'Log In');
  });

  it('asks once while a prompt is open', async () => {
    let answer: (v: string | undefined) => void = () => {};
    warn.mockImplementation(() => new Promise((r) => (answer = r)));
    const first = promptLogin();
    await promptLogin();
    await promptLogin();
    expect(warn).toHaveBeenCalledOnce();
    answer(undefined);
    await first;
    expect(execute).not.toHaveBeenCalled();
  });

  it('turns a session error of an action into the prompt, and shows other errors as they are', async () => {
    showActionError('Failed to open resource', new Error('Not authenticated. Run "occ login" first.'));
    await new Promise((r) => setTimeout(r, 0));
    expect(warn).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
    showActionError('Failed to open resource', new Error('Resource not found'));
    expect(error).toHaveBeenCalledWith('Failed to open resource: Resource not found');
  });
});

describe('sidebar after time away', () => {
  let windowState: vscode.EventEmitter<{ focused: boolean }>;

  function sidebar(options: { expired?: boolean; unreachable?: boolean; changed?: boolean } = {}) {
    windowState = new vscode.EventEmitter<{ focused: boolean }>();
    Object.assign(vscode.window, { onDidChangeWindowState: windowState.event });
    const explorer = () => ({ onDidChangeTreeData: new vscode.EventEmitter<void>().event, refresh: vi.fn(), getChildren: vi.fn(async () => []) });
    const auth = {
      onDidChangeSession: new vscode.EventEmitter<void>().event,
      getContextInfo: () => ({ contextName: 'vps', namespace: 'default' }),
      getSession: () => ({ securityEnabled: true }),
      getUserIdentity: () => undefined,
      isExpired: () => !!options.expired,
      isUnreachable: () => !!options.unreachable,
      checkSession: vi.fn(async () => !!options.changed),
    };
    const loginRunner = { onStateChange: new vscode.EventEmitter<void>().event, isRunning: () => false, consumeLastError: () => undefined };
    const provider = new SidebarViewProvider(
      {} as vscode.Uri, auth as never, explorer() as never, explorer() as never, explorer() as never,
      { get: async () => ({ installed: true }) } as never, loginRunner as never,
    );
    const posted: ExtToWebviewMessage[] = [];
    (provider as unknown as { postMessage: (m: ExtToWebviewMessage) => void }).postMessage = (m) => posted.push(m);
    return { provider, auth, posted };
  }

  afterEach(() => vi.useRealTimers());

  it('checks the session when the window gets focus, and reloads a tree left idle', async () => {
    vi.useFakeTimers();
    const s = sidebar();
    windowState.fire({ focused: false });
    vi.advanceTimersByTime(6 * 60_000);
    windowState.fire({ focused: true });
    await vi.advanceTimersByTimeAsync(60);
    expect(s.auth.checkSession).toHaveBeenCalledOnce();
    expect(s.posted).toEqual([{ type: 'refreshAll' }]);
  });

  it('only checks the session after a short time away', async () => {
    vi.useFakeTimers();
    const s = sidebar();
    windowState.fire({ focused: false });
    vi.advanceTimersByTime(30_000);
    windowState.fire({ focused: true });
    await vi.advanceTimersByTimeAsync(60);
    expect(s.auth.checkSession).toHaveBeenCalledOnce();
    expect(s.posted).toEqual([]);
  });

  it('leaves the reload to the session change when the session changed', async () => {
    vi.useFakeTimers();
    const s = sidebar({ changed: true });
    windowState.fire({ focused: false });
    vi.advanceTimersByTime(6 * 60_000);
    windowState.fire({ focused: true });
    await vi.advanceTimersByTimeAsync(60);
    expect(s.posted).toEqual([]);
  });

  it('shows an unreachable control plane, and retries on request', async () => {
    const s = sidebar({ unreachable: true });
    await (s.provider as unknown as { handleMessage: (m: unknown) => Promise<void> }).handleMessage({ type: 'retryConnection' });
    expect(s.auth.checkSession).toHaveBeenCalledOnce();
    expect(s.posted).toContainEqual(expect.objectContaining({
      type: 'setAuthState',
      state: expect.objectContaining({ status: 'unreachable', connected: false }),
    }));
  });

  it('shows "Session expired" instead of the tree', async () => {
    const s = sidebar({ expired: true });
    await (s.provider as unknown as { sendAuthState: () => Promise<void> }).sendAuthState();
    expect(s.posted).toContainEqual(expect.objectContaining({
      type: 'setAuthState',
      state: expect.objectContaining({ status: 'session-expired', connected: false }),
    }));
  });
});

describe('token refresh outcome', () => {
  let dir: string;
  let auth: OccConfigAuthProvider;
  const refreshToken = (a: OccConfigAuthProvider) =>
    (a as unknown as { refreshToken: (s: unknown) => Promise<{ token?: string; unreachable?: boolean }> }).refreshToken(a.getSession());

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'occ-'));
    const file = path.join(dir, 'config');
    writeConfig(file, jwt(Date.now() / 1000 - 10));
    vi.spyOn(vscode.workspace, 'getConfiguration').mockReturnValue({ get: () => file } as never);
    auth = new OccConfigAuthProvider({ subscriptions: [] } as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** fetch answering the metadata and discovery documents, and the token endpoint with `token`. */
  function server(token: () => Response) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/oauth-protected-resource')) return Response.json({ openchoreo_security_enabled: true, authorization_servers: ['http://idp'] });
      if (url.endsWith('/openid-configuration')) return Response.json({ token_endpoint: 'http://idp/token' });
      return token();
    }));
  }

  it('is unreachable when the server does not answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await refreshToken(auth)).toEqual({ unreachable: true });
  });

  it('is unreachable when the identity provider fails (5xx)', async () => {
    server(() => new Response('', { status: 503 }));
    expect(await refreshToken(auth)).toEqual({ unreachable: true });
  });

  it('needs a login when the refresh token is refused', async () => {
    server(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    expect(await refreshToken(auth)).toEqual({});
  });
});
