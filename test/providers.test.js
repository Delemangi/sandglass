import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  createCollectors,
  usageUrlOf,
} from '../mods/sandglass/providers/index.js';

const HOME = String.raw`C:\Users\me`;
const NOW = Date.parse('2026-11-29T20:00:00Z');

const RATE_LIMITED = /Rate limited/u;

const json = (status, body) => ({
  json: () => Promise.resolve(body),
  ok: status >= 200 && status < 300,
  status,
});

// A fake machine: files by path under the home folder, fetch replies by URL
// (a function or a list consumed in order), and exec replies by command.
const fakeHost = ({
  agents,
  commands = {},
  files = {},
  platform = 'windows',
  replies = {},
} = {}) => {
  const calls = { exec: [], fetch: [] };
  let clock = NOW;
  return {
    advance: (ms) => {
      clock += ms;
    },
    appHome: () => '/app',
    calls,
    exec: (command, args) => {
      calls.exec.push([command, ...args]);
      const entry = commands[command];
      const reply = typeof entry === 'function' ? entry(args) : entry;
      return reply
        ? Promise.resolve(reply)
        : Promise.reject(new Error('not installed'));
    },
    fetch: (url, options) => {
      calls.fetch.push({ options, url });
      const reply = replies[url];
      if (!reply) return Promise.reject(new Error('offline'));
      return Promise.resolve(Array.isArray(reply) ? reply.shift() : reply);
    },
    home: () => HOME,
    knownAgents: agents && (() => agents),
    now: () => clock,
    platform: () => platform,
    readTextFile: (file) => {
      const value = files[file.replace('C:/Users/me/', '')];
      if (value === undefined) return Promise.resolve(null);
      return Promise.resolve(
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    },
  };
};

const CLAUDE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CODEX_URL = 'https://chatgpt.com/backend-api/wham/usage';
const COPILOT_URL = 'https://api.github.com/copilot_internal/user';
const CURSOR_URL =
  'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage';

const claudeLogin = (overrides = {}) => ({
  '.claude/.credentials.json': {
    claudeAiOauth: {
      accessToken: 'claude-token',
      expiresAt: NOW + 3_600_000,
      subscriptionType: 'max',
      ...overrides,
    },
  },
});

const claudeUsage = {
  limits: [{ kind: 'session', percent: 25, resets_at: '2026-11-29T22:00:00Z' }],
};

const claudeCache = (fetchedAtMs) => ({
  '.claude.json': {
    cachedUsageUtilization: {
      fetchedAtMs,
      utilization: { five_hour: { resets_at: null, utilization: 60 } },
    },
  },
});

describe('Claude', () => {
  test('reads usage with the stored login', async () => {
    const host = fakeHost({
      files: claudeLogin(),
      replies: { [CLAUDE_URL]: json(200, claudeUsage) },
    });
    const result = await createCollectors(host).collectClaude();
    assert.equal(result.status, 'ok');
    assert.equal(result.plan, 'Max');
    assert.equal(result.windows[0].remaining, 75);
    assert.equal(
      host.calls.fetch[0].options.headers.Authorization,
      'Bearer claude-token',
    );
  });

  test('a login without an expiry is used as is', async () => {
    const host = fakeHost({
      files: claudeLogin({ expiresAt: null }),
      replies: { [CLAUDE_URL]: [json(200, claudeUsage)] },
    });
    const result = await createCollectors(host).collectClaude();
    assert.equal(result.status, 'ok');
  });

  test('a 429 pauses requests for five minutes, even on manual refresh', async () => {
    const host = fakeHost({
      files: claudeLogin(),
      replies: {
        [CLAUDE_URL]: [
          json(429, {}),
          json(200, claudeUsage),
          json(200, claudeUsage),
        ],
      },
    });
    const collectors = createCollectors(host);
    const result1 = await collectors.collectClaude();
    assert.match(result1.message, RATE_LIMITED);
    const result2 = await collectors.collectClaude();
    assert.match(result2.message, RATE_LIMITED);
    assert.equal(host.calls.fetch.length, 1);

    host.advance(5 * 60 * 1_000 + 1);
    const result4 = await collectors.collectClaude();
    assert.equal(result4.status, 'ok');
  });

  test('an expired login falls back to Claude Code’s recent cache', async () => {
    const host = fakeHost({
      files: {
        ...claudeLogin({ expiresAt: NOW - 1 }),
        ...claudeCache(NOW - 60_000),
      },
    });
    const result = await createCollectors(host).collectClaude();
    assert.equal(result.note, 'Cached by Claude Code');
    assert.equal(result.updatedAt, NOW - 60_000);
    assert.equal(result.windows[0].remaining, 40);
    assert.equal(host.calls.fetch.length, 0);
  });

  test('an expired login with an old cache asks to sign in again', async () => {
    const host = fakeHost({
      files: {
        ...claudeLogin({ expiresAt: NOW - 1 }),
        ...claudeCache(NOW - 3 * 3_600_000),
      },
    });
    const result = await createCollectors(host).collectClaude();
    assert.equal(result.status, 'unavailable');
    assert.equal(result.message, 'Run Claude Code to refresh the login');
  });

  test('a rejected token asks to sign in', async () => {
    const host = fakeHost({
      files: claudeLogin(),
      replies: { [CLAUDE_URL]: json(401, {}) },
    });
    const result = await createCollectors(host).collectClaude();
    assert.equal(result.message, 'Run Claude Code to sign in');
  });

  test('macOS reads the login from Keychain', async () => {
    const host = fakeHost({
      commands: {
        '/usr/bin/security': {
          code: 0,
          stdout: JSON.stringify(claudeLogin()['.claude/.credentials.json']),
        },
      },
      platform: 'macos',
      replies: { [CLAUDE_URL]: json(200, claudeUsage) },
    });
    const result = await createCollectors(host).collectClaude();
    assert.equal(result.status, 'ok');
  });

  test('no login and no cache means no card', async () => {
    assert.equal(await createCollectors(fakeHost()).collectClaude(), null);
  });
});

describe('Codex', () => {
  test('sends the account id and parses the reply', async () => {
    const host = fakeHost({
      files: {
        '.codex/auth.json': {
          tokens: { access_token: 'codex-token', account_id: 'acct' },
        },
      },
      replies: {
        [CODEX_URL]: json(200, { plan_type: 'plus', rate_limit: {} }),
      },
    });
    const result = await createCollectors(host).collectCodex();
    assert.equal(result.plan, 'Plus');
    assert.equal(
      host.calls.fetch[0].options.headers['ChatGPT-Account-Id'],
      'acct',
    );
  });

  test('a network failure is reported, not thrown', async () => {
    const host = fakeHost({
      files: { '.codex/auth.json': { tokens: { access_token: 't' } } },
    });
    const result = await createCollectors(host).collectCodex();
    assert.equal(result.message, 'Usage unavailable (network error)');
  });
});

describe('Copilot', () => {
  const copilotBody = {
    copilot_plan: 'individual',
    quota_snapshots: {
      premium_interactions: {
        entitlement: 300,
        percent_remaining: 50,
        remaining: 150,
      },
    },
  };

  test('tries the next token after a rejected one', async () => {
    const host = fakeHost({
      files: {
        '.config/gh/hosts.yml': 'github.com:\n    oauth_token: second\n',
        'AppData/Local/github-copilot/apps.json': {
          'github.com:app': { oauth_token: 'first' },
        },
      },
      replies: { [COPILOT_URL]: [json(401, {}), json(200, copilotBody)] },
    });
    const result = await createCollectors(host).collectCopilot();
    assert.equal(result.status, 'ok');
    assert.deepEqual(
      host.calls.fetch.map((c) => c.options.headers.Authorization),
      ['Bearer first', 'Bearer second'],
    );
  });

  test('the next refresh starts with the login that worked', async () => {
    const host = fakeHost({
      files: {
        '.config/gh/hosts.yml': 'github.com:\n    oauth_token: second\n',
        'AppData/Local/github-copilot/apps.json': {
          'github.com:app': { oauth_token: 'first' },
        },
      },
      replies: {
        [COPILOT_URL]: [
          json(401, {}),
          json(200, copilotBody),
          json(200, copilotBody),
        ],
      },
    });
    const collectors = createCollectors(host);
    await collectors.collectCopilot();
    await collectors.collectCopilot();
    assert.deepEqual(
      host.calls.fetch.map((c) => c.options.headers.Authorization),
      ['Bearer first', 'Bearer second', 'Bearer second'],
    );
  });

  test('falls back to gh auth token when no file has one', async () => {
    const host = fakeHost({
      commands: { gh: { code: 0, stdout: 'gh-token\n' } },
      replies: { [COPILOT_URL]: json(200, copilotBody) },
    });
    const result = await createCollectors(host).collectCopilot();
    assert.equal(result.status, 'ok');
    assert.equal(
      host.calls.fetch[0].options.headers.Authorization,
      'Bearer gh-token',
    );
  });

  test('no token anywhere means no card', async () => {
    assert.equal(await createCollectors(fakeHost()).collectCopilot(), null);
  });

  test('404 means the account has no Copilot plan', async () => {
    const host = fakeHost({
      files: { '.config/gh/hosts.yml': 'oauth_token: t' },
      replies: { [COPILOT_URL]: json(404, {}) },
    });
    const result = await createCollectors(host).collectCopilot();
    assert.equal(result.message, 'No Copilot plan found');
  });
});

describe('Cursor', () => {
  test('an expired token asks to sign in', async () => {
    const host = fakeHost({
      files: { 'AppData/Roaming/Cursor/auth.json': { accessToken: 'c' } },
      replies: { [CURSOR_URL]: json(401, {}) },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.message, 'Sign in to Cursor');
  });

  test('posts and parses the current period', async () => {
    const host = fakeHost({
      files: { '.cursor/auth.json': { access_token: 'c' } },
      replies: {
        [CURSOR_URL]: json(200, { planUsage: { totalPercentUsed: 10 } }),
      },
    });
    const result = await createCollectors(host).collectCursor();
    assert.equal(result.windows[0].remaining, 90);
    assert.equal(host.calls.fetch[0].options.method, 'POST');
  });
});

describe('OpenCode Go', () => {
  test('exit code 2 from the helper means no login', async () => {
    const host = fakeHost({ commands: { node: { code: 2, stdout: '' } } });
    assert.equal(await createCollectors(host).collectOpenCode(), null);
    assert.deepEqual(host.calls.exec[0], [
      'node',
      '/app/mods/sandglass/opencode-usage.js',
    ]);
  });

  test('a 429 from the helper starts the cooldown', async () => {
    const host = fakeHost({
      commands: {
        node: { code: 0, stdout: '{"error":"OpenCode Go answered HTTP 429"}' },
      },
    });
    const collectors = createCollectors(host);
    const result5 = await collectors.collectOpenCode();
    assert.match(result5.message, RATE_LIMITED);
    await collectors.collectOpenCode();
    assert.equal(host.calls.exec.length, 1);
  });

  test('usage reply becomes windows', async () => {
    const host = fakeHost({
      commands: {
        node: { code: 0, stdout: '{"usage":{"weekly":{"percent":30}}}' },
      },
    });
    const result = await createCollectors(host).collectOpenCode();
    assert.equal(result.windows[0].remaining, 70);
  });
});

describe('Antigravity', () => {
  const usage = JSON.stringify({
    command: {
      data: {
        groups: [
          {
            buckets: [{ remaining_fraction: 0.4, window: 'weekly' }],
            name: 'Gemini',
          },
        ],
      },
    },
    status: 'SUCCESS',
  });

  test('combines the CLI usage with the tier helper', async () => {
    const host = fakeHost({
      commands: {
        agy: (args) =>
          args[0] === '--version'
            ? { code: 0, stdout: 'agy 1.6.2\n' }
            : { code: 0, stdout: usage },
        powershell: {
          code: 0,
          stdout: '{"tierId":"g1-ultra-tier","tierName":"Google AI Ultra"}',
        },
      },
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.plan, 'Ultra');
    assert.equal(result.windows[0].remaining, 40);
    const tierCall = host.calls.exec.find(
      ([command]) => command === 'powershell',
    );
    assert.equal(tierCall.at(-1), '1.6.2');
  });

  test('the plan is looked up again only after six hours', async () => {
    const host = fakeHost({
      commands: {
        agy: { code: 0, stdout: usage },
        powershell: { code: 0, stdout: '{"tierId":"g1-pro-tier"}' },
      },
    });
    const collectors = createCollectors(host);
    const tierCalls = () =>
      host.calls.exec.filter(([command]) => command === 'powershell').length;
    await collectors.collectAntigravity();
    await collectors.collectAntigravity();
    assert.equal(tierCalls(), 1);
    host.advance(6 * 60 * 60 * 1_000 + 1);
    const result = await collectors.collectAntigravity();
    assert.equal(tierCalls(), 2);
    assert.equal(result.plan, 'Pro');
  });

  test('the tier lookup falls back to a known CLI version', async () => {
    const host = fakeHost({
      commands: {
        agy: (args) =>
          args[0] === '--version'
            ? { code: 1, stdout: '' }
            : { code: 0, stdout: usage },
        powershell: { code: 0, stdout: '{"tierId":"free-tier"}' },
      },
    });
    await createCollectors(host).collectAntigravity();
    const tierCall = host.calls.exec.find(
      ([command]) => command === 'powershell',
    );
    assert.equal(tierCall.at(-1), '1.5.20');
  });

  test('uses the Node helper off Windows', async () => {
    const host = fakeHost({
      commands: {
        agy: { code: 0, stdout: usage },
        node: { code: 0, stdout: '{"tierId":"free-tier"}' },
      },
      platform: 'linux',
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.plan, 'Free');
  });

  test('a failing CLI is reported so the last reading is kept', async () => {
    const host = fakeHost({ commands: { agy: { code: 1, stdout: '' } } });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.status, 'unavailable');
    assert.equal(result.message, 'Antigravity CLI failed (exit 1)');
  });

  test('no CLI means no card', async () => {
    assert.equal(await createCollectors(fakeHost()).collectAntigravity(), null);
  });
});

test('collectAll skips Antigravity on quick refreshes and drops absent providers', async () => {
  const host = fakeHost({
    files: claudeLogin(),
    replies: { [CLAUDE_URL]: json(200, claudeUsage) },
  });
  const { providers } = await createCollectors(host).collectAll({
    slow: false,
  });
  assert.deepEqual(
    providers.map((p) => p.id),
    ['claude'],
  );
  assert.equal(
    host.calls.exec.some(([command]) => command === 'agy'),
    false,
  );
});

describe('collectAll and installed CLIs', () => {
  const cursorLogin = {
    'AppData/Roaming/Cursor/auth.json': { accessToken: 'cursor-token' },
  };

  test('a provider whose CLI is not installed is neither asked nor shown', async () => {
    const host = fakeHost({
      agents: [
        { installed: true, key: 'claude' },
        { installed: false, key: 'cursor' },
      ],
      files: { ...claudeLogin(), ...cursorLogin },
      replies: { [CLAUDE_URL]: json(200, claudeUsage) },
    });
    const { providers, uninstalled } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.deepEqual(
      providers.map((p) => p.id),
      ['claude'],
    );
    assert.deepEqual(uninstalled, ['cursor']);
    assert.equal(
      host.calls.fetch.some(({ url }) => url === CURSOR_URL),
      false,
    );
  });

  test('a provider Herdr does not list is still asked', async () => {
    const host = fakeHost({
      agents: [{ installed: true, key: 'claude' }],
      files: cursorLogin,
      replies: { [CURSOR_URL]: json(401, {}) },
    });
    const { providers, uninstalled } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.deepEqual(
      providers.map((p) => p.id),
      ['cursor'],
    );
    assert.deepEqual(uninstalled, []);
  });

  test('nothing is hidden when Herdr cannot tell what is installed', async () => {
    const host = fakeHost({ files: cursorLogin });
    host.knownAgents = () => Promise.reject(new Error('check failed'));
    const { uninstalled } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.deepEqual(uninstalled, []);
  });
});

test('usageUrlOf links every provider with a usage page', () => {
  assert.equal(usageUrlOf('claude'), 'https://claude.ai/settings/usage');
  assert.equal(usageUrlOf('opencode-go'), 'https://opencode.ai/auth');
  assert.equal(usageUrlOf('antigravity'), null);
  assert.equal(usageUrlOf('unknown'), null);
});
