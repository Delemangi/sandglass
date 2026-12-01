import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { fakeHost, json } from './fake-host.js';

const CURSOR_URL =
  'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage';

const helperReply = (reply) => ({
  code: 0,
  stdout: JSON.stringify(reply),
});

describe('Cursor CLI logins in the secret store', () => {
  const MOVED = { storedIn: 'os-secret-store' };
  const usage = { planUsage: { totalPercentUsed: 30 } };

  test('on Windows, the helper reads the encrypted login and the usage', async () => {
    const host = fakeHost({
      commands: { powershell: helperReply({ status: 200, usage }) },
      files: { 'AppData/Roaming/Cursor/auth.json': MOVED },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.windows[0].remaining, 70);
    assert.equal(
      host.calls.exec[0].at(-1),
      '/app/mods/sandglass/cursor-usage.ps1',
    );
    assert.equal(host.calls.fetch.length, 0);
  });

  test('on Windows, a rejected login asks to sign in', async () => {
    const host = fakeHost({
      commands: { powershell: helperReply({ status: 401, usage: null }) },
      files: { 'AppData/Roaming/Cursor/auth.json': MOVED },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.message, 'Sign in to Cursor');
  });

  test('on Windows, no login file means no card and no helper', async () => {
    const host = fakeHost();
    assert.equal(await createCollectors(host).collectCursor(), null);
    assert.equal(host.calls.exec.length, 0);
  });

  test('on macOS, the login comes from the Keychain', async () => {
    const host = fakeHost({
      commands: {
        '/usr/bin/security': (args) =>
          args.includes('cursor-access-token') && args.includes('cursor-user')
            ? { code: 0, stdout: 'keychain-token\n' }
            : { code: 44, stdout: '' },
      },
      platform: 'macos',
      replies: { [CURSOR_URL]: json(200, usage) },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.windows[0].remaining, 70);
    assert.equal(
      host.calls.fetch[0].options.headers.Authorization,
      'Bearer keychain-token',
    );
  });

  test('on Linux, a moved login comes from the Secret Service', async () => {
    const host = fakeHost({
      commands: {
        'secret-tool': (args) =>
          args.join(' ') ===
          'lookup service cursor-credentials account cursor-user'
            ? { code: 0, stdout: '{"accessToken":"stored-token"}' }
            : { code: 1, stdout: '' },
      },
      files: { '.config/cursor/auth.json': MOVED },
      platform: 'linux',
      replies: { [CURSOR_URL]: json(200, usage) },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.windows[0].remaining, 70);
    assert.equal(
      host.calls.fetch[0].options.headers.Authorization,
      'Bearer stored-token',
    );
  });

  test('on Linux, the Secret Service is not asked unless the login moved', async () => {
    const host = fakeHost({
      commands: { 'secret-tool': { code: 0, stdout: '{"accessToken":"x"}' } },
      platform: 'linux',
    });
    assert.equal(await createCollectors(host).collectCursor(), null);
    assert.equal(host.calls.exec.length, 0);
  });

  test('on Windows, an encrypted login is read without the auth.json marker', async () => {
    const host = fakeHost({
      commands: { powershell: helperReply({ status: 200, usage }) },
      files: {
        'AppData/Roaming/Cursor/auth.dpapi': { dpapi: 'x', version: 1 },
      },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.windows[0].remaining, 70);
  });

  test('on Windows, a failing helper leaves a notice instead of no card', async () => {
    const host = fakeHost({
      commands: { powershell: helperReply({ error: 'curl is not available' }) },
      files: { 'AppData/Roaming/Cursor/auth.json': MOVED },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.message, 'Usage unavailable (curl is not available)');
  });

  test('on Windows, an unreachable Cursor is not a sign-in problem', async () => {
    const host = fakeHost({
      commands: { powershell: helperReply({ status: 0, usage: null }) },
      files: { 'AppData/Roaming/Cursor/auth.json': MOVED },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.message, 'Usage unavailable (network error)');
  });

  test('on macOS, a login file means the Keychain is not read', async () => {
    const host = fakeHost({
      commands: { '/usr/bin/security': { code: 0, stdout: 'keychain-token' } },
      files: {
        'Library/Application Support/Cursor/auth.json': { accessToken: 'f' },
      },
      platform: 'macos',
      replies: { [CURSOR_URL]: json(200, usage) },
    });
    await createCollectors(host).collectCursor();
    assert.equal(host.calls.exec.length, 0);
  });

  test('on macOS, a rejected old login file falls back to the Keychain', async () => {
    const host = fakeHost({
      commands: { '/usr/bin/security': { code: 0, stdout: 'keychain-token' } },
      files: { '.cursor/auth.json': { accessToken: 'stale' } },
      platform: 'macos',
      replies: { [CURSOR_URL]: [json(401, {}), json(200, usage)] },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.windows[0].remaining, 70);
    assert.equal(
      host.calls.fetch[1].options.headers.Authorization,
      'Bearer keychain-token',
    );
  });

  test('on Windows, a rejected old login file falls back to the encrypted login', async () => {
    const host = fakeHost({
      commands: { powershell: helperReply({ status: 200, usage }) },
      files: {
        '.cursor/auth.json': { accessToken: 'stale' },
        'AppData/Roaming/Cursor/auth.dpapi': { dpapi: 'x', version: 1 },
      },
      replies: { [CURSOR_URL]: json(401, {}) },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.windows[0].remaining, 70);
  });

  test('a failing login file without a stored login still asks to sign in', async () => {
    const host = fakeHost({
      files: { '.cursor/auth.json': { accessToken: 'stale' } },
      platform: 'linux',
      replies: { [CURSOR_URL]: json(401, {}) },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.message, 'Sign in to Cursor');
  });
});

test('the Cursor card names the account the CLI is signed in to', async () => {
  const host = fakeHost({
    files: {
      '.cursor/auth.json': { accessToken: 'c' },
      '.cursor/cli-config.json': {
        authInfo: { displayName: 'Ana', email: 'ana@x.y' },
      },
    },
    replies: {
      [CURSOR_URL]: json(200, { planUsage: { totalPercentUsed: 5 } }),
    },
  });
  const result = await createCollectors(host).collectCursor();
  assert.equal(result.account, 'ana@x.y');
});
