// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

/**
 * OpenChoreo as a VS Code account: the occ login shows in the Accounts menu
 * (sign out there), and other extensions can ask for an OpenChoreo session
 * with `vscode.authentication.getSession('openchoreo', [])`. The occ config
 * stays the source of truth; this only presents it.
 */
import * as vscode from 'vscode';
import type { AuthSession, OccConfigAuthProvider, UserIdentity } from './authProvider';

export const AUTH_PROVIDER_ID = 'openchoreo';
const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** The account a session shows as: the person from the token, else the occ context. */
export function sessionFor(session: AuthSession, identity: UserIdentity | undefined, token: string): vscode.AuthenticationSession {
  const host = (() => {
    try {
      return new URL(session.controlPlaneUrl).host;
    } catch {
      return session.controlPlaneUrl;
    }
  })();
  const who = identity?.displayName ?? identity?.email ?? session.context.name;
  return {
    id: `${session.context.name}@${host}`,
    accessToken: token,
    account: { id: identity?.subject ?? `${session.context.name}@${host}`, label: `${who} (${host})` },
    scopes: [],
  };
}

export class OpenChoreoAuthenticationProvider implements vscode.AuthenticationProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>();
  readonly onDidChangeSessions = this.changed.event;
  private readonly disposables: vscode.Disposable[] = [];
  private last: vscode.AuthenticationSession | undefined;

  constructor(private readonly auth: OccConfigAuthProvider) {
    this.disposables.push(
      this.changed,
      auth.onDidChangeSession(() => void this.announce()),
    );
    void this.current().then((s) => (this.last = s));
  }

  private async current(): Promise<vscode.AuthenticationSession | undefined> {
    const session = this.auth.getSession();
    if (!session) return undefined;
    const token = session.securityEnabled ? ((await this.auth.getToken()) ?? session.token) : '';
    return sessionFor(session, this.auth.getUserIdentity(), token);
  }

  /** Tell VS Code what changed since the last time: signed in, out, or to another account. */
  private async announce(): Promise<void> {
    const now = await this.current();
    const before = this.last;
    this.last = now;
    if (!before && now) this.changed.fire({ added: [now], removed: [], changed: [] });
    else if (before && !now) this.changed.fire({ added: [], removed: [before], changed: [] });
    else if (before && now && before.id !== now.id) this.changed.fire({ added: [now], removed: [before], changed: [] });
    else if (before && now) this.changed.fire({ added: [], removed: [], changed: [now] });
  }

  async getSessions(): Promise<vscode.AuthenticationSession[]> {
    const s = await this.current();
    return s ? [s] : [];
  }

  async createSession(): Promise<vscode.AuthenticationSession> {
    const existing = await this.current();
    if (existing) return existing;
    await vscode.commands.executeCommand('openchoreo.login');
    // occ login runs in a terminal; the config watcher reports the new session.
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sub.dispose();
        reject(new Error('OpenChoreo login did not finish in time.'));
      }, LOGIN_TIMEOUT_MS);
      const sub = this.auth.onDidChangeSession(async () => {
        const s = await this.current();
        if (!s) return;
        clearTimeout(timer);
        sub.dispose();
        resolve(s);
      });
    });
  }

  async removeSession(): Promise<void> {
    await vscode.commands.executeCommand('openchoreo.logout');
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}

export function registerAuthenticationProvider(context: vscode.ExtensionContext, auth: OccConfigAuthProvider): void {
  const provider = new OpenChoreoAuthenticationProvider(auth);
  context.subscriptions.push(
    provider,
    vscode.authentication.registerAuthenticationProvider(AUTH_PROVIDER_ID, 'OpenChoreo', provider, { supportsMultipleAccounts: false }),
  );
}
