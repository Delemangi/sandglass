import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  createCollectors,
  usageUrlOf,
} from '../mods/sandglass/providers/index.js';
import { CLAUDE_URL, claudeLogin, claudeUsage } from './claude-fixtures.js';
import { fakeHost, json, RATE_LIMITED } from './fake-host.js';

const CODEX_URL = 'https://chatgpt.com/backend-api/wham/usage';
const COPILOT_URL = 'https://api.github.com/copilot_internal/user';
const CURSOR_URL =
  'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage';
// By the local clock, so either day may be it.
const RESET_EXPIRY = /expires Dec 2[56]\./u;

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

  test('reads the usage resets only while there are some', async () => {
    const resetsUrl =
      'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits';
    let count = 0;
    const host = fakeHost({
      files: { '.codex/auth.json': { tokens: { access_token: 't' } } },
      replies: {
        get [CODEX_URL]() {
          return json(200, {
            rate_limit: {},
            rate_limit_reset_credits: { available_count: count },
          });
        },
        [resetsUrl]: json(200, {
          credits: [
            { expires_at: '2026-12-26T06:19:58Z', status: 'available' },
          ],
        }),
      },
    });
    const collectors = createCollectors(host);
    const resetCalls = () =>
      host.calls.fetch.filter(({ url }) => url === resetsUrl).length;
    const [none] = await collectors.collectCodex();
    assert.deepEqual(none.extras, []);
    assert.equal(resetCalls(), 0);
    count = 1;
    await collectors.collectCodex();
    const [one] = await collectors.collectCodex();
    assert.equal(resetCalls(), 1);
    assert.equal(one.extras[0].value, '1 available');
    assert.match(one.extras[0].tip, RESET_EXPIRY);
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
      cards.map((c) => [c.id, c.name, c.account]),
      [
        ['codex', 'Codex', 'Default'],
        ['codex-work', 'Codex', 'work'],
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

  test("a proxy's page in place of the usage is no reading", async () => {
    const host = fakeHost({
      files: { '.codex/auth.json': { tokens: { access_token: 't' } } },
    });
    host.fetch = () =>
      Promise.resolve({
        json: () => Promise.reject(new SyntaxError('<')),
        ok: true,
        status: 200,
      });
    const [result] = await createCollectors(host).collectCodex();
    assert.equal(result.status, 'unavailable');
    assert.equal(result.offline, true);
  });
});

// The tokens a test's host sent, in order.
const asked = (host) =>
  host.calls.fetch.map((c) => c.options.headers.Authorization);

// The Copilot CLI's config.json, with its comment line, for these logins.
const cliConfig = (logins) =>
  `// User settings belong in settings.json.\n${JSON.stringify({
    loggedInUsers: logins.map((login) => ({
      host: 'https://github.com',
      login,
    })),
  })}`;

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

describe('Copilot', () => {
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
    const [result] = await createCollectors(host).collectCopilot();
    assert.equal(result.status, 'ok');
    assert.deepEqual(asked(host), ['Bearer first', 'Bearer second']);
  });

  test('a refused token waits an hour; a known account is asked once', async () => {
    const mine = { ...copilotBody, login: 'me' };
    const host = fakeHost({
      files: {
        '.config/gh/hosts.yml':
          'github.com:\n    oauth_token: second\n    oauth_token: third\n',
        'AppData/Local/github-copilot/apps.json': {
          'github.com:app': { oauth_token: 'first' },
        },
      },
      replies: {
        [COPILOT_URL]: [
          json(401, {}),
          json(200, mine),
          json(200, mine),
          json(200, mine),
          json(200, mine),
        ],
      },
    });
    const collectors = createCollectors(host);
    const first = await collectors.collectCopilot();
    assert.equal(first.length, 1);
    await collectors.collectCopilot();
    assert.deepEqual(asked(host), [
      'Bearer first',
      'Bearer second',
      'Bearer third',
      'Bearer second',
    ]);
  });

  test('one card per GitHub account, with gh accounts read too', async () => {
    const host = fakeHost({
      commands: {
        gh: (args) => ({
          code: 0,
          stdout: args.includes('--user')
            ? `${args.at(-1).toLowerCase()}-token\n`
            : 'work-token\n',
        }),
      },
      files: {
        '.config/gh/hosts.yml':
          'github.com:\n    users:\n        Work: {}\n        Home-2: {}\n    user: Work\n',
      },
      replies: {
        [COPILOT_URL]: [
          json(200, { ...copilotBody, login: 'Work' }),
          json(200, { ...copilotBody, login: 'Home-2' }),
        ],
      },
    });
    const cards = await createCollectors(host).collectCopilot();
    assert.deepEqual(
      cards.map((c) => [c.id, c.account]),
      [
        ['copilot', 'Work'],
        ['copilot-home-2', 'Home-2'],
      ],
    );
    assert.deepEqual(asked(host), ['Bearer work-token', 'Bearer home-2-token']);
  });

  test('every token waiting after a refusal still asks to sign in', async () => {
    const host = fakeHost({
      files: {
        'AppData/Local/github-copilot/apps.json': {
          'github.com:app': { oauth_token: 'old' },
        },
      },
      replies: { [COPILOT_URL]: [json(401, {})] },
    });
    const collectors = createCollectors(host);
    await collectors.collectCopilot();
    const again = await collectors.collectCopilot();
    assert.equal(again.message, 'Sign in to GitHub Copilot');
    assert.equal(host.calls.fetch.length, 1);
  });

  test("an Enterprise server's logins never go to github.com", async () => {
    const host = fakeHost({
      commands: {
        gh: (args) =>
          args.join(' ').startsWith('auth token --hostname github.com')
            ? { code: 1, stdout: '' }
            : { code: 0, stdout: 'enterprise\n' },
      },
      files: {
        '.config/gh/hosts.yml':
          'ghe.example.com:\r\n    oauth_token: enterprise\r\n    users:\r\n        boss: {}\r\ngithub.com:\r\n    oauth_token: public\r\n',
        'AppData/Local/github-copilot/apps.json': {
          'ghe.example.com:app': { oauth_token: 'enterprise-app' },
          'github.com.example.com:app': { oauth_token: 'lookalike' },
        },
      },
      replies: { [COPILOT_URL]: json(200, copilotBody) },
    });
    await createCollectors(host).collectCopilot();
    assert.deepEqual(asked(host), ['Bearer public']);
    assert.equal(
      host.calls.exec.some((call) => call.includes('boss')),
      false,
    );
  });

  test('falls back to gh auth token when no file has one', async () => {
    const host = fakeHost({
      commands: { gh: { code: 0, stdout: 'gh-token\n' } },
      replies: { [COPILOT_URL]: json(200, copilotBody) },
    });
    const [result] = await createCollectors(host).collectCopilot();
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
      files: { '.config/gh/hosts.yml': 'github.com:\n    oauth_token: t\n' },
      replies: { [COPILOT_URL]: json(404, {}) },
    });
    const result = await createCollectors(host).collectCopilot();
    assert.equal(result.message, 'No Copilot plan found');
  });
});

describe('Copilot CLI logins', () => {
  test("Windows: the Copilot CLI's accounts come from its helper", async () => {
    const host = fakeHost({
      commands: {
        gh: { code: 0, stdout: 'gh-token\n' },
        powershell: (args) => {
          assert.deepEqual(args.slice(-2), [
            'https://github.com|Work',
            'https://github.com|gone',
          ]);
          return {
            code: 0,
            stdout: JSON.stringify({
              accounts: [
                {
                  login: 'Work',
                  status: 200,
                  usage: { ...copilotBody, login: 'Work' },
                },
                { login: 'gone', status: 401, usage: null },
              ],
            }),
          };
        },
      },
      files: { '.copilot/config.json': cliConfig(['Me', 'Work', 'gone']) },
      replies: { [COPILOT_URL]: json(200, { ...copilotBody, login: 'Me' }) },
    });
    const cards = await createCollectors(host).collectCopilot();
    assert.deepEqual(
      cards.map((c) => [c.id, c.account, c.status, c.message]),
      [
        ['copilot', 'Me', 'ok', null],
        ['copilot-work', 'Work', 'ok', null],
        [
          'copilot-gone',
          'gone',
          'unavailable',
          'Run copilot login to sign in again',
        ],
      ],
    );
  });

  test("macOS: the Copilot CLI's Keychain logins are asked like the others", async () => {
    const host = fakeHost({
      commands: {
        '/usr/bin/security': (args) => {
          assert.deepEqual(args, [
            'find-generic-password',
            '-s',
            'copilot-cli',
            '-a',
            'https://github.com:Work',
            '-w',
          ]);
          return { code: 0, stdout: 'cli-token\n' };
        },
      },
      files: { '.copilot/config.json': cliConfig(['Work']) },
      platform: 'macos',
      replies: { [COPILOT_URL]: json(200, { ...copilotBody, login: 'Work' }) },
    });
    const [card] = await createCollectors(host).collectCopilot();
    assert.equal(card.account, 'Work');
    assert.deepEqual(asked(host), ['Bearer cli-token']);
  });

  test('Linux: the keyring is read only for accounts nothing else showed', async () => {
    const host = fakeHost({
      commands: {
        gh: { code: 0, stdout: 'gh-token\n' },
        'secret-tool': (args) =>
          args.at(-1) === 'https://github.com:Work:github'
            ? { code: 0, stdout: 'cli-token\n' }
            : { code: 1, stdout: '' },
      },
      files: { '.copilot/config.json': cliConfig(['Me', 'Work']) },
      platform: 'linux',
      replies: {
        [COPILOT_URL]: [
          json(200, { ...copilotBody, login: 'Me' }),
          json(200, { ...copilotBody, login: 'Work' }),
        ],
      },
    });
    const cards = await createCollectors(host).collectCopilot();
    assert.deepEqual(
      cards.map((c) => c.account),
      ['Me', 'Work'],
    );
    assert.deepEqual(
      host.calls.exec
        .filter(([, verb]) => verb === 'lookup')
        .map((call) => call.at(-1)),
      ['https://github.com:Work', 'https://github.com:Work:github'],
    );
    assert.deepEqual(asked(host), ['Bearer gh-token', 'Bearer cli-token']);
  });

  test('a plain-text login (WSL without a keyring) is read from config.json', async () => {
    const config = JSON.stringify({
      authTokens: {
        'https://example.ghe.com:Corp': { token: 'ghe-token' },
        'https://github.com:Work': { token: 'plain-token' },
      },
      loggedInUsers: [
        { host: 'https://github.com', login: 'Work' },
        { host: 'https://example.ghe.com', login: 'Corp' },
      ],
    });
    const host = fakeHost({
      files: { '.copilot/config.json': `// comment\n${config}` },
      platform: 'linux',
      replies: { [COPILOT_URL]: json(200, { ...copilotBody, login: 'Work' }) },
    });
    const cards = await createCollectors(host).collectCopilot();
    assert.deepEqual(
      cards.map((c) => c.account),
      ['Work'],
    );
    // Not the keyring, and never a GitHub Enterprise token to github.com.
    assert.ok(host.calls.exec.every(([command]) => command.endsWith('gh')));
    assert.deepEqual(asked(host), ['Bearer plain-token']);
  });

  test('Windows: a refused login waits an hour, or until it is saved again', async () => {
    const asks = [];
    // copilot-usage.ps1 with the login saved at `savedAt`.
    let savedAt = 'a1';
    const host = fakeHost({
      commands: {
        powershell: (args) => {
          const entry = args.at(-1);
          asks.push(entry);
          const good = savedAt === 'b2';
          const account = entry.endsWith(`|${savedAt}`)
            ? { skipped: true, status: 401 }
            : {
                status: good ? 200 : 401,
                usage: good ? { ...copilotBody, login: 'Work' } : null,
              };
          return {
            code: 0,
            stdout: JSON.stringify({
              accounts: [{ login: 'Work', savedAt, ...account }],
            }),
          };
        },
      },
      files: { '.copilot/config.json': cliConfig(['Work']) },
    });
    const collectors = createCollectors(host);
    for (const wait of [0, 40, 40]) {
      host.advance(wait * 60 * 1_000);
      const [card] = await collectors.collectCopilot();
      assert.equal(card.message, 'Run copilot login to sign in again');
    }
    // Refused, skipped, and asked again once the hour is over.
    const plain = 'https://github.com|Work';
    assert.deepEqual(asks, [plain, `${plain}|a1`, plain]);
    savedAt = 'b2';
    const [renewed] = await collectors.collectCopilot();
    assert.equal(renewed.status, 'ok');
  });

  test('a refused Copilot CLI login asks to run copilot login', async () => {
    const config = JSON.stringify({
      authTokens: { 'https://github.com:Work': { token: 'old-token' } },
      loggedInUsers: [{ host: 'https://github.com', login: 'Work' }],
    });
    const host = fakeHost({
      files: { '.copilot/config.json': config },
      platform: 'macos',
      replies: { [COPILOT_URL]: json(401, {}) },
    });
    const collectors = createCollectors(host);
    // The second time the token waits out its hour: same card, no request.
    for (let i = 0; i < 2; i++) {
      const [card] = await collectors.collectCopilot();
      assert.equal(card.account, 'Work');
      assert.equal(card.message, 'Run copilot login to sign in again');
    }
    assert.equal(host.calls.fetch.length, 1);
  });

  test('a keyring that does not answer is asked once per account', async () => {
    const config = cliConfig(['Work']);
    const host = fakeHost({
      files: { '.copilot/config.json': config },
      platform: 'linux',
    });
    assert.equal(await createCollectors(host).collectCopilot(), null);
    const reads = host.calls.exec.filter(([name]) => name === 'secret-tool');
    assert.equal(reads.length, 1);
  });
});

const UNLOCK = 'Unlock the keyring, then refresh';

test('a keyring prompt dismissed at once waits an hour too', async () => {
  const host = fakeHost({
    commands: {
      // The item is there, but locked.
      'secret-tool': ([verb]) =>
        verb === 'search'
          ? { code: 0, stdout: '[/1]\nlabel = \n' }
          : { code: 1, stdout: '' },
    },
    files: {
      '.config/cursor/auth.json': { storedIn: 'os-secret-store' },
      '.copilot/config.json': cliConfig(['Work']),
    },
    platform: 'linux',
  });
  const { collectAll } = createCollectors(host);
  const lookups = () =>
    host.calls.exec.filter(([, verb]) => verb === 'lookup').length;
  const { providers } = await collectAll({ slow: false });
  assert.deepEqual(
    providers.map((p) => p.message),
    [UNLOCK, UNLOCK],
  );
  // One for Copilot, one for Cursor.
  assert.equal(lookups(), 2);
  await collectAll({ slow: false });
  assert.equal(lookups(), 2);
});

describe('a refused Keychain or keyring', () => {
  const HOUR_MS = 60 * 60 * 1_000;
  const files = {
    '.config/cursor/auth.json': { storedIn: 'os-secret-store' },
    '.copilot/config.json': cliConfig(['Work']),
  };
  const stores = { linux: 'secret-tool', macos: '/usr/bin/security' };
  // `reply` answers each read after `took` ms.
  const storeHost = (platform, reply, took = 0) => {
    const host = fakeHost({
      commands: {
        [stores[platform]]: () => {
          host.advance(took);
          return reply;
        },
      },
      files,
      platform,
    });
    return host;
  };
  const readsOf = (host) =>
    // Not Claude Code's own Keychain item, which macOS doesn't ask about.
    host.calls.exec.filter(
      ([name, ...args]) =>
        Object.values(stores).includes(name) &&
        args[0] !== 'search' &&
        args.every((arg) => !arg.startsWith('Claude Code')),
    ).length;

  for (const [platform, reply] of [
    ['macos', { code: 128, stdout: '' }],
    ['macos', null],
    ['linux', { code: 1, stdout: '' }],
    ['linux', null],
  ]) {
    const how = reply ? 'refused' : 'unanswered';
    test(`${platform}: ${how}, it is not asked again for an hour`, async () => {
      const host = storeHost(platform, reply, 5_000);
      const collectors = createCollectors(host);
      const refresh = (options) =>
        collectors.collectAll({ slow: false, ...options });
      await refresh();
      // One for Copilot, one for Cursor.
      assert.equal(readsOf(host), 2);
      await refresh();
      assert.equal(readsOf(host), 2);
      // The panel's refresh button asks again.
      await refresh({ retryRefused: true });
      assert.equal(readsOf(host), 4);
      host.advance(HOUR_MS + 1);
      await refresh();
      assert.equal(readsOf(host), 6);
    });
  }

  test('the cards say to allow it, not to sign in', async () => {
    for (const [platform, message] of [
      ['macos', 'Allow Keychain access, then refresh'],
      ['linux', 'Unlock the keyring, then refresh'],
    ]) {
      const host = storeHost(platform, { code: 128, stdout: '' }, 5_000);
      const collectors = createCollectors(host);
      // Asked, then waiting.
      for (let i = 0; i < 2; i++) {
        const cursor = await collectors.collectCursor();
        const [copilot] = await collectors.collectCopilot();
        assert.equal(cursor.message, message);
        assert.equal(copilot.message, message);
        assert.equal(copilot.account, 'Work');
      }
    }
  });

  test('a login that is only missing is looked for every time', async () => {
    for (const [platform, code] of [
      ['macos', 44],
      ['linux', 1],
    ]) {
      const host = storeHost(platform, { code, stdout: '' });
      const collectors = createCollectors(host);
      await collectors.collectCursor();
      await collectors.collectCursor();
      assert.equal(readsOf(host), 2);
    }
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
