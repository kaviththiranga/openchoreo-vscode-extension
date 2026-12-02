// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';
import { parse, stringify } from 'yaml';
import type { Scene } from '../../demo';
import { occConfigPath } from '../../cluster';
import { parkMouse, prepareSidebar, sidebar } from './sidebar';

/** An access token that expired an hour ago. */
function expiredToken(): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ sub: 'demo', exp: Math.floor(Date.now() / 1000) - 3600 })}.x`;
}

let saved: string | undefined;

/**
 * The session expires: the sidebar says so and offers the login, and an action
 * that needs the session asks to log in. It writes the occ config, so run it
 * on a copy (OCC_CONFIG); teardown puts the login back.
 */
export const sessionExpired: Scene = {
  name: 'session-expired',
  title: 'An expired session: the sidebar and failed actions offer Log In',
  requires: ['cluster'],
  async setup(demo) {
    await prepareSidebar(demo);
    saved = fs.readFileSync(occConfigPath(), 'utf8');
  },
  async teardown() {
    if (saved !== undefined) fs.writeFileSync(occConfigPath(), saved, { mode: 0o600 });
    saved = undefined;
  },
  async run(demo) {
    const page = demo.page;
    await demo.pause(800);
    // The token expires, and the refresh token is gone with it.
    const config = parse(saved!) as { credentials: Array<{ token: string; refreshToken: string; clientSecret: string }> };
    for (const credential of config.credentials) Object.assign(credential, { token: expiredToken(), refreshToken: '', clientSecret: '' });
    fs.writeFileSync(occConfigPath(), stringify(config), { mode: 0o600 });
    const panel = sidebar(page).locator('.onboarding-panel', { hasText: 'Session expired' });
    await panel.waitFor({ timeout: 30_000 });
    await demo.pause(900);
    await demo.mark('sidebar', panel);
    await demo.screenshot('session-expired-sidebar');
    await parkMouse(page);
    await demo.command('OpenChoreo: Select Namespace');
    const toast = page.locator('.notification-toast', { hasText: /session has expired/ }).first();
    await toast.waitFor({ timeout: 15_000 });
    await toast.getByRole('button', { name: 'Log In' }).waitFor({ timeout: 5_000 });
    await demo.pause(800);
    await demo.mark('prompt', toast);
    await demo.screenshot('session-expired-prompt');
    await demo.pause(1200);
  },
};
