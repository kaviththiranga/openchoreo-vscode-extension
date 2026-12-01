// Copyright 2026 The OpenChoreo Authors
// SPDX-License-Identifier: Apache-2.0
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { issueBody, redact } from '../commands/reportIssue';

describe('Report Issue', () => {
  it('removes tokens, passwords and JWTs from log lines', () => {
    expect(redact('Authorization: Bearer abc.def')).toBe('Authorization: Bearer <redacted>');
    expect(redact('got token=s3cr3t and password: hunter2')).toBe('got token=<redacted> and password: <redacted>');
    expect(redact('{"access_token":"xyz","name":"api"}')).toBe('{"access_token":"<redacted>","name":"api"}');
    expect(redact('id eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl end')).toBe('id <jwt> end');
    expect(redact('GET /api/v1/namespaces/default/components 200')).toBe('GET /api/v1/namespaces/default/components 200');
  });

  it('lists the versions and the redacted log', () => {
    const body = issueBody({
      extension: 'KavithLokuhewage.openchoreo-unofficial 0.6.0', vscode: '1.146.0 (Visual Studio Code)', platform: 'linux x64',
      occ: 'occ 1.4.0', controlPlane: '1.4.0-m.3', languageServer: 'bundled', log: ['[t] DEBUG token=abc'],
    });
    expect(body).toContain('| Control plane | 1.4.0-m.3 |');
    expect(body).toContain('| Schema version setting | unknown |');
    expect(body).toContain('[t] DEBUG token=<redacted>');
  });

  it('every walkthrough step has its page in the package', () => {
    const root = path.resolve(__dirname, '../..');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const commands = new Set((manifest.contributes.commands as Array<{ command: string }>).map((c) => c.command));
    for (const step of manifest.contributes.walkthroughs[0].steps) {
      expect(fs.existsSync(path.join(root, step.media.markdown)), step.id).toBe(true);
      for (const [, command] of (step.description as string).matchAll(/\(command:([\w.]+)\)/g)) {
        if (!command.startsWith('workbench.')) expect(commands.has(command), `${step.id}: ${command}`).toBe(true);
      }
    }
  });
});
