import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { fakeHost, json } from './fake-host.js';

const CURSOR_URL =
  'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage';
const PLAN_URL =
  'https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo';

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
    assert.deepEqual(host.calls.exec[0].slice(-2), [
      '/app/mods/sandglass/cursor-usage.ps1',
      'usage',
    ]);
    assert.equal(host.calls.fetch.length, 0);
  });

  test('on Windows, the helper also gives the plan, asked once', async () => {
    const host = fakeHost({
      commands: {
        powershell: (args) =>
          args.at(-1) === 'plan'
            ? helperReply({ plan: 'Pro', status: 200 })
            : helperReply({ status: 200, usage }),
      },
      files: { 'AppData/Roaming/Cursor/auth.json': MOVED },
    });
    const collectors = createCollectors(host);
    const first = await collectors.collectCursor();
    const second = await collectors.collectCursor();
    assert.equal(first.plan, 'Pro');
    assert.equal(second.plan, 'Pro');
    const asks = host.calls.exec.map((call) => call.at(-1));
    assert.deepEqual(asks, ['usage', 'plan', 'usage']);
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

  test('a moved login that is no longer there asks to sign in', async () => {
    for (const platform of ['linux', 'macos']) {
      const host = fakeHost({
        commands: { '/usr/bin/security': { code: 44, stdout: '' } },
        files: { '.config/cursor/auth.json': MOVED },
        platform,
      });
      const result = await createCollectors(host).collectCursor();
      assert.equal(result.message, 'Sign in to Cursor');
    }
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

describe('the Cursor plan badge', () => {
  const usage = { planUsage: { totalPercentUsed: 30 } };
  const files = { '.cursor/auth.json': { accessToken: 'c' } };

  test('comes from GetPlanInfo with the login that gave the usage', async () => {
    const host = fakeHost({
      files,
      replies: {
        [CURSOR_URL]: json(200, usage),
        [PLAN_URL]: json(200, { planInfo: { planName: 'Pro+' } }),
      },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.plan, 'Pro+');
    assert.equal(host.calls.fetch[1].options.headers.Authorization, 'Bearer c');
  });

  test('is left out when GetPlanInfo fails', async () => {
    const host = fakeHost({
      files,
      replies: { [CURSOR_URL]: json(200, usage), [PLAN_URL]: json(500, {}) },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.plan, null);
    assert.equal(result.windows[0].remaining, 70);
  });

  test('a lookup without a plan is not repeated on the next refresh', async () => {
    const host = fakeHost({
      files,
      replies: { [CURSOR_URL]: json(200, usage), [PLAN_URL]: json(500, {}) },
    });
    const collectors = createCollectors(host);
    await collectors.collectCursor();
    await collectors.collectCursor();
    const planCalls = host.calls.fetch.filter((call) => call.url === PLAN_URL);
    assert.equal(planCalls.length, 1);
  });

  test('is asked again when the CLI signs in to another account', async () => {
    const machine = {
      ...files,
      '.cursor/cli-config.json': { authInfo: { email: 'a@x.y' } },
    };
    const host = fakeHost({
      files: machine,
      replies: {
        [CURSOR_URL]: json(200, usage),
        [PLAN_URL]: [
          json(200, { planInfo: { planName: 'Pro+' } }),
          json(200, { planInfo: { planName: 'Free' } }),
        ],
      },
    });
    const collectors = createCollectors(host);
    const first = await collectors.collectCursor();
    machine['.cursor/cli-config.json'] = { authInfo: { email: 'b@x.y' } };
    const second = await collectors.collectCursor();
    assert.equal(first.plan, 'Pro+');
    assert.equal(second.plan, 'Free');
  });

  test('is not asked for when the login is rejected', async () => {
    const host = fakeHost({
      files,
      platform: 'linux',
      replies: { [CURSOR_URL]: json(401, {}) },
    });
    await createCollectors(host).collectCursor();
    assert.equal(
      host.calls.fetch.some((call) => call.url === PLAN_URL),
      false,
    );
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
