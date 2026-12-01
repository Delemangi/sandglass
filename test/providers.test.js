import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
    const [result] = await createCollectors(host).collectClaude();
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
    const [result] = await createCollectors(host).collectClaude();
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
    const [result1] = await collectors.collectClaude();
    assert.match(result1.message, RATE_LIMITED);
    const [result2] = await collectors.collectClaude();
    assert.match(result2.message, RATE_LIMITED);
    assert.equal(host.calls.fetch.length, 1);

    host.advance(5 * 60 * 1_000 + 1);
    const [result4] = await collectors.collectClaude();
    assert.equal(result4.status, 'ok');
  });

  test('an expired login falls back to Claude Code’s recent cache', async () => {
    const host = fakeHost({
      files: {
        ...claudeLogin({ expiresAt: NOW - 1 }),
        ...claudeCache(NOW - 60_000),
      },
    });
    const [result] = await createCollectors(host).collectClaude();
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
    const [result] = await createCollectors(host).collectClaude();
    assert.equal(result.status, 'unavailable');
    assert.equal(result.message, 'Run Claude Code to refresh the login');
  });

  test('a rejected token asks to sign in', async () => {
    const host = fakeHost({
      files: claudeLogin(),
      replies: { [CLAUDE_URL]: json(401, {}) },
    });
    const [result] = await createCollectors(host).collectClaude();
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
    const [result] = await createCollectors(host).collectClaude();
    assert.equal(result.status, 'ok');
  });

  test('no login and no cache means no card', async () => {
    assert.deepEqual(await createCollectors(fakeHost()).collectClaude(), [
      null,
    ]);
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
    const [result] = await createCollectors(host).collectCodex();
    assert.equal(result.plan, 'Plus');
    assert.equal(
      host.calls.fetch[0].options.headers['ChatGPT-Account-Id'],
      'acct',
    );
  });

  test('each Codex login gets its own named card', async () => {
    const host = fakeHost({
      commands: {
        node: { code: 0, stdout: '{"profiles":[".codex",".codex-work"]}' },
      },
      files: {
        '.codex-work/auth.json': { tokens: { access_token: 'work' } },
        '.codex/auth.json': { tokens: { access_token: 'home' } },
      },
      replies: {
        [CODEX_URL]: json(200, { plan_type: 'plus', rate_limit: {} }),
      },
    });
    const cards = await createCollectors(host).collectCodex();
    assert.deepEqual(
      cards.map((c) => [c.id, c.name]),
      [
        ['codex', 'Codex · Default'],
        ['codex-work', 'Codex · work'],
      ],
    );
  });

  test('a network failure is reported, not thrown', async () => {
    const host = fakeHost({
      files: { '.codex/auth.json': { tokens: { access_token: 't' } } },
    });
    const [result] = await createCollectors(host).collectCodex();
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

// Node running run-hidden.js: each program answers by name or path; others
// cannot start.
const runHidden = (replies) => (args) => {
  const [helper, ...more] = args;
  assert.equal(helper, '/app/mods/sandglass/run-hidden.js');
  const env = {};
  let deadline = null;
  while (more[0] === '--env' || more[0] === '--timeout') {
    if (more[0] === '--timeout') {
      deadline = Number(more[1]);
    } else {
      const [name, value] = more[1].split('=', 2);
      env[name] = value;
    }
    more.splice(0, 2);
  }
  // Every agy run has a deadline the helper enforces itself.
  assert.ok(deadline > 0);
  const [program, ...rest] = more;
  if (program === 'agy' || program.endsWith('agy.exe')) {
    // agy's auto-updater would open a terminal window on Windows.
    assert.deepEqual(env, { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
  }
  const reply = replies[program];
  if (!reply) return { code: 127, stdout: '' };
  return typeof reply === 'function' ? reply(rest) : reply;
};

const agyUsage = JSON.stringify({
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

describe('Antigravity', () => {
  const usage = agyUsage;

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

  test('on Windows, agy runs through run-hidden.js without its updater', async () => {
    const host = fakeHost({
      commands: {
        node: runHidden({
          agy: (args) =>
            args[0] === '--version'
              ? { code: 0, stdout: '1.6.2\n' }
              : { code: 0, stdout: usage },
        }),
        powershell: (args) => ({
          code: args.at(-1) === '1.6.2' ? 0 : 1,
          stdout: '{"tierId":"g1-pro-tier"}',
        }),
      },
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.windows[0].remaining, 40);
    assert.equal(result.plan, 'Pro');
    assert.equal(
      host.calls.exec.some(([command]) => command === 'agy'),
      false,
    );
  });

  test('the helper tries the install folder when agy is not on PATH', async () => {
    const host = fakeHost({
      commands: {
        node: runHidden({
          'C:/Users/me/AppData/Local/agy/bin/agy.exe': {
            code: 0,
            stdout: usage,
          },
        }),
      },
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.windows[0].remaining, 40);
  });

  test('once Node has answered, a failed helper run never starts agy directly', async () => {
    let helperRuns = 0;
    const host = fakeHost({
      commands: {
        agy: { code: 0, stdout: usage },
        node: (args) => {
          helperRuns += 1;
          // The first refresh's runs (usage and version) answer; later ones
          // fail as a Herdr timeout would.
          return helperRuns <= 2
            ? runHidden({ agy: { code: 0, stdout: usage } })(args)
            : null;
        },
        powershell: { code: 0, stdout: '{"tierId":"free-tier"}' },
      },
    });
    const collectors = createCollectors(host);
    const first = await collectors.collectAntigravity();
    assert.equal(first.status, 'ok');
    assert.equal(await collectors.collectAntigravity(), null);
    assert.equal(
      host.calls.exec.some(([command]) => command === 'agy'),
      false,
    );
  });

  test('no agy behind the helper means no card', async () => {
    const host = fakeHost({ commands: { node: runHidden({}) } });
    assert.equal(await createCollectors(host).collectAntigravity(), null);
  });

  test('a logged-out CLI asks to sign in', async () => {
    // agy's real reply without a login: JSON on stdout, exit code 1.
    const loggedOut = JSON.stringify({
      error: 'authentication failed or timed out',
      status: 'ERROR',
    });
    const host = fakeHost({
      commands: {
        agy: {
          code: 1,
          stderr:
            "Error: authentication required. Run 'agy' to log in, then retry.",
          stdout: loggedOut,
        },
      },
      platform: 'linux',
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.status, 'unavailable');
    assert.equal(result.message, 'Run agy to sign in');
  });

  test('an authentication timeout is not taken for a missing login', async () => {
    const stdout =
      '{"status":"ERROR","error":"authentication failed or timed out"}';
    const host = fakeHost({
      commands: { agy: { code: 1, stderr: '', stdout } },
      platform: 'linux',
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.message, 'Antigravity CLI failed (exit 1)');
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

describe('Antigravity tier lookup', () => {
  // agy renews an expired login while it answers; the lookup reads it after.
  test('the tier is looked up only after agy reported usage', async () => {
    let answered = false;
    let lookedUpEarly = false;
    const host = fakeHost({
      commands: {
        agy: (args) =>
          args.includes('/usage')
            ? new Promise((resolve) => {
                setTimeout(() => {
                  answered = true;
                  resolve({ code: 0, stdout: agyUsage });
                }, 20);
              })
            : { code: 0, stdout: 'agy 1.6.2' },
        powershell: () => {
          lookedUpEarly = !answered;
          return { code: 0, stdout: '{"tierId":"g1-pro-tier"}' };
        },
      },
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.plan, 'Pro');
    assert.equal(lookedUpEarly, false);
  });

  test('a signed-out agy does not look up the tier', async () => {
    const host = fakeHost({
      commands: {
        agy: {
          code: 1,
          stderr: 'Error: authentication required.',
          stdout: '',
        },
        powershell: { code: 0, stdout: '{"tierId":"g1-pro-tier"}' },
      },
    });
    await createCollectors(host).collectAntigravity();
    assert.equal(
      host.calls.exec.some(([command]) => command === 'powershell'),
      false,
    );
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

test('collectAll reports which providers it asks and each one as it answers', async () => {
  const host = fakeHost({
    files: claudeLogin(),
    replies: { [CLAUDE_URL]: json(200, claudeUsage) },
  });
  const events = [];
  const { providers } = await createCollectors(host).collectAll({
    onResult: (program, cards) => {
      events.push([program, cards.map((p) => p.id)]);
    },
    onStart: (programs) => {
      events.push(['start', programs]);
    },
    slow: false,
  });
  assert.deepEqual(events[0], [
    'start',
    ['claude', 'codex', 'copilot', 'cursor', 'opencode'],
  ]);
  assert.deepEqual(events.slice(1).toSorted(), [
    ['claude', ['claude']],
    ['codex', []],
    ['copilot', []],
    ['cursor', []],
    ['opencode', []],
  ]);
  assert.deepEqual(
    providers.map((p) => p.id),
    ['claude'],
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
    const { providers, removed } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.deepEqual(
      providers.map((p) => p.id),
      ['claude'],
    );
    assert.deepEqual(removed, ['cursor']);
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
    const { providers, removed } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.deepEqual(
      providers.map((p) => p.id),
      ['cursor'],
    );
    assert.deepEqual(removed, []);
  });

  test('nothing is hidden when Herdr cannot tell what is installed', async () => {
    const host = fakeHost({ files: cursorLogin });
    host.knownAgents = () => Promise.reject(new Error('check failed'));
    const { removed } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.deepEqual(removed, []);
  });
});

test('usageUrlOf links every provider with a usage page', () => {
  assert.equal(usageUrlOf('claude'), 'https://claude.ai/settings/usage');
  assert.equal(usageUrlOf('opencode-go'), 'https://opencode.ai/auth');
  assert.equal(usageUrlOf('antigravity'), null);
  assert.equal(usageUrlOf('unknown'), null);
});

const profileLogin = (token, expiresAt = NOW + 3_600_000) => ({
  claudeAiOauth: { accessToken: token, expiresAt, subscriptionType: 'team' },
});
const profileAccount = (organizationName, organizationType) => ({
  oauthAccount: { organizationName, organizationType },
});
const profileReply = (url, options) =>
  url === CLAUDE_URL && options.headers.Authorization.startsWith('Bearer ')
    ? json(200, claudeUsage)
    : json(404, {});

const profileHost = (overrides = {}) => {
  const host = fakeHost({
    commands: {
      node: { code: 0, stdout: '{"profiles":[".claude",".claude-2"]}' },
    },
    files: {
      '.claude-2/.claude.json': profileAccount('Acme', 'claude_team'),
      '.claude-2/.credentials.json': profileLogin('two'),
      '.claude.json': profileAccount(
        'me@example.com’s Organization',
        'claude_pro',
      ),
      '.claude/.credentials.json': profileLogin('one'),
      ...overrides.files,
    },
    ...overrides.host,
  });
  host.fetch = (url, options) => {
    host.calls.fetch.push({ options, url });
    return Promise.resolve(profileReply(url, options));
  };
  return host;
};

const teamSeat = (name) => ({
  oauthAccount: {
    displayName: name,
    organizationName: 'Acme',
    organizationType: 'claude_team',
  },
});

// The Keychain item macOS Claude Code keeps a non-default profile's login in.
const keychainServiceFor = (dir) =>
  `Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;

describe('Claude profiles', () => {
  test('on macOS, each profile login is read from its own Keychain item', async () => {
    const logins = {
      'Claude Code-credentials': profileLogin('one'),
      [keychainServiceFor('C:/Users/me/.claude-2')]: profileLogin('two'),
    };
    const host = profileHost({
      host: {
        commands: {
          '/usr/bin/security': (args) => {
            const login = logins[args[args.indexOf('-s') + 1]];
            return login
              ? { code: 0, stdout: JSON.stringify(login) }
              : { code: 44, stdout: '' };
          },
          // find-profiles.js is asked for the Keychain-era marker too.
          node: (args) => {
            assert.deepEqual(args.slice(1), [
              '.claude',
              '.credentials.json',
              '.claude.json',
            ]);
            return { code: 0, stdout: '{"profiles":[".claude-2"]}' };
          },
        },
        platform: 'macos',
      },
    });
    // No login files: Claude Code moved them into Keychain.
    const read = host.readTextFile;
    host.readTextFile = (file) =>
      file.endsWith('.credentials.json') ? Promise.resolve(null) : read(file);
    const cards = await createCollectors(host).collectClaude();
    assert.deepEqual(
      cards.map((c) => [c.id, c.status]),
      [
        ['claude', 'ok'],
        ['claude-2', 'ok'],
      ],
    );
    assert.deepEqual(
      host.calls.fetch.map((c) => c.options.headers.Authorization).toSorted(),
      ['Bearer one', 'Bearer two'],
    );
  });

  test('each profile gets its own named card and request', async () => {
    const host = profileHost();
    const cards = await createCollectors(host).collectClaude();
    assert.deepEqual(
      cards.map((c) => [c.id, c.name]),
      [
        ['claude', 'Claude · Personal'],
        ['claude-2', 'Claude · Acme'],
      ],
    );
    assert.deepEqual(
      host.calls.fetch.map((c) => c.options.headers.Authorization).toSorted(),
      ['Bearer one', 'Bearer two'],
    );
  });

  test('without Node, likely profile folders are checked directly', async () => {
    const host = profileHost({ host: { commands: {} } });
    const cards = await createCollectors(host).collectClaude();
    assert.deepEqual(
      cards.map((c) => c.id),
      ['claude', 'claude-2'],
    );
  });

  test('a login expired for over a day gets no card', async () => {
    const host = profileHost({
      files: {
        '.claude-2/.credentials.json': profileLogin(
          'two',
          NOW - 2 * 86_400_000,
        ),
      },
    });
    const cards = await createCollectors(host).collectClaude();
    assert.deepEqual(
      cards.filter(Boolean).map((c) => c.id),
      ['claude'],
    );
  });

  test('settings add a folder, label it, and hide another', async () => {
    const host = profileHost({
      files: { 'D:/profiles/client/.credentials.json': profileLogin('three') },
    });
    host.settings = () => ({
      claude: [{ dir: 'D:/profiles/client', label: 'Client' }],
      hide: ['claude-2'],
    });
    const { providers, removed } = await createCollectors(host).collectAll({
      slow: false,
    });
    const claude = providers.filter((p) => p.program === 'claude');
    assert.deepEqual(
      claude.map((c) => [c.id, c.name]),
      [
        ['claude', 'Claude · Personal'],
        ['claude-client', 'Claude · Client'],
      ],
    );
    assert.ok(removed.includes('claude-2'));
  });

  test('seats on one team are told apart by display name', async () => {
    const host = profileHost({
      files: {
        '.claude-2/.claude.json': teamSeat('Ana'),
        '.claude-3/.claude.json': teamSeat(''),
        '.claude-3/.credentials.json': profileLogin('three'),
      },
      host: {
        commands: {
          node: {
            code: 0,
            stdout: '{"profiles":[".claude",".claude-2",".claude-3"]}',
          },
        },
      },
    });
    const cards = await createCollectors(host).collectClaude();
    assert.deepEqual(
      cards.map((c) => c.name),
      ['Claude · Personal', 'Claude · Acme · Ana', 'Claude · Acme · .claude-3'],
    );
  });

  test('a single profile is just "Claude"', async () => {
    const host = fakeHost({
      commands: { node: { code: 0, stdout: '{"profiles":[".claude"]}' } },
      files: claudeLogin(),
      replies: { [CLAUDE_URL]: json(200, claudeUsage) },
    });
    const [card] = await createCollectors(host).collectClaude();
    assert.equal(card.name, 'Claude');
  });

  test('profile cards link to Claude’s usage page', () => {
    assert.equal(usageUrlOf('claude-2'), 'https://claude.ai/settings/usage');
  });
});
