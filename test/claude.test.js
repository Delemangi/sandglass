import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, test } from 'node:test';

import { RENEW_ARGS } from '../mods/sandglass/providers/claude.js';
import {
  createCollectors,
  usageUrlOf,
} from '../mods/sandglass/providers/index.js';
import {
  CLAUDE_URL,
  claudeCache,
  claudeLogin,
  claudeUsage,
} from './claude-fixtures.js';
import { fakeHost, json, NOW, RATE_LIMITED } from './fake-host.js';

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
    assert.deepEqual(result.renew, { dir: '' });
  });

  test('a rejected token asks to sign in', async () => {
    const host = fakeHost({
      files: claudeLogin(),
      replies: { [CLAUDE_URL]: json(401, {}) },
    });
    const [result] = await createCollectors(host).collectClaude();
    assert.equal(result.message, 'Run Claude Code to sign in');
    assert.deepEqual(result.renew, { dir: '' });
  });

  test('a server error offers no login refresh', async () => {
    const host = fakeHost({
      files: claudeLogin(),
      replies: { [CLAUDE_URL]: json(500, {}) },
    });
    const [result] = await createCollectors(host).collectClaude();
    assert.equal(result.status, 'unavailable');
    assert.equal(result.renew, undefined);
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

const profileLogin = (token, expiresAt = NOW + 3_600_000) => ({
  claudeAiOauth: { accessToken: token, expiresAt, subscriptionType: 'team' },
});
const MAIN = '.claude/.credentials.json';
const SECOND = '.claude-2/.credentials.json';
// What Claude Code leaves of a login it couldn't renew.
const emptied = (endedDaysAgo) => ({
  claudeAiOauth: {
    accessToken: '',
    expiresAt: 0,
    refreshToken: '',
    refreshTokenExpiresAt: NOW - endedDaysAgo * 24 * 3_600_000,
  },
});
const messages = async (options) => {
  const replies = { [CLAUDE_URL]: json(200, claudeUsage) };
  const host = fakeHost({ replies, ...options });
  const only = new Set(['claude']);
  const { providers } = await createCollectors(host).collectAll({ only });
  return providers.map((card) => `${card.id}: ${card.message}`);
};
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

// The token macOS asks with, given a login file and a Keychain item.
const usedToken = async (file, stored) => {
  const host = fakeHost({
    commands: {
      '/usr/bin/security': stored
        ? { code: 0, stdout: JSON.stringify(stored) }
        : { code: 36, stdout: '' },
    },
    files: { '.claude/.credentials.json': file },
    platform: 'macos',
    replies: { [CLAUDE_URL]: json(200, claudeUsage) },
  });
  await createCollectors(host).collectClaude();
  return host.calls.fetch[0]?.options.headers.Authorization;
};

describe('Claude profiles', () => {
  test('on macOS, the login that lasts longer wins over an old one', async () => {
    const old = profileLogin('old', NOW - 8 * 24 * 3_600_000);
    const fresh = profileLogin('fresh');
    assert.equal(await usedToken(old, fresh), 'Bearer fresh');
    assert.equal(await usedToken(fresh, old), 'Bearer fresh');
    // A locked Keychain leaves the file.
    assert.equal(await usedToken(fresh, null), 'Bearer fresh');
  });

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
      cards.map((c) => [c.id, c.name, c.account]),
      [
        ['claude', 'Claude', 'Personal'],
        ['claude-2', 'Claude', 'Acme'],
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

  test('a login expired for over a week gets no card', async () => {
    const host = profileHost({
      files: {
        '.claude-2/.credentials.json': profileLogin(
          'two',
          NOW - 8 * 86_400_000,
        ),
      },
    });
    const cards = await createCollectors(host).collectClaude();
    assert.deepEqual(
      cards.filter(Boolean).map((c) => c.id),
      ['claude'],
    );
  });

  test('a login Claude Code emptied asks to sign in', async () => {
    const signIn = 'Run Claude Code to sign in';
    // Alone, however long ago, on every system.
    const inFile = { files: { [MAIN]: emptied(30) } };
    const inKeychain = {
      commands: {
        '/usr/bin/security': { code: 0, stdout: JSON.stringify(emptied(30)) },
      },
      platform: 'macos',
    };
    for (const options of [
      { ...inFile, platform: 'windows' },
      { ...inFile, platform: 'linux' },
      inKeychain,
    ]) {
      assert.deepEqual(await messages(options), [`claude: ${signIn}`]);
    }
    // An old file beside it is no login.
    const leftover = { [MAIN]: profileLogin('token', NOW - 1) };
    assert.deepEqual(await messages({ ...inKeychain, files: leftover }), [
      `claude: ${signIn}`,
    ]);
    // Beside another login, only for a week.
    const works = profileLogin('token-2');
    const old = { [MAIN]: emptied(30), [SECOND]: works };
    assert.deepEqual(await messages({ files: old }), ['claude-2: null']);
    const recent = { [MAIN]: works, [SECOND]: emptied(3) };
    assert.deepEqual(await messages({ files: recent }), [
      'claude: null',
      `claude-2: ${signIn}`,
    ]);
  });

  test('a login expired days ago still asks to sign in', async () => {
    const host = profileHost({
      files: {
        '.claude-2/.credentials.json': profileLogin(
          'two',
          NOW - 2 * 86_400_000,
        ),
      },
    });
    const cards = await createCollectors(host).collectClaude();
    const two = cards.find((c) => c?.id === 'claude-2');
    assert.equal(two.message, 'Run Claude Code to refresh the login');
    assert.ok(two.renew.dir.endsWith('.claude-2'));
  });

  test('settings add a folder, label it, and hide another', async () => {
    const host = profileHost({
      files: { 'D:/profiles/client/.credentials.json': profileLogin('three') },
    });
    host.settings = () => ({
      claude: [{ dir: 'D:/profiles/client', label: 'Client' }],
      hide: ['claude-2'],
    });
    const { hidden, providers } = await createCollectors(host).collectAll({
      slow: false,
    });
    const claude = providers.filter((p) => p.program === 'claude');
    assert.deepEqual(
      claude.map((c) => [c.id, c.account]),
      [
        ['claude', 'Personal'],
        ['claude-client', 'Client'],
      ],
    );
    assert.ok(hidden.includes('claude-2'));
  });

  test('a folder in the settings can end in a slash', async () => {
    for (const dir of ['~/.claude-2/', '~\\.claude-2\\']) {
      const host = profileHost();
      host.settings = () => ({ claude: [{ dir, label: 'Work' }] });
      const cards = await createCollectors(host).collectClaude();
      const names = cards.map((c) => [c.id, c.account]);
      assert.deepEqual(names, [
        ['claude', 'Personal'],
        ['claude-2', 'Work'],
      ]);
    }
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
      cards.map((c) => c.account),
      ['Personal', 'Acme · Ana', 'Acme · .claude-3'],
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

describe('renewing a Claude login', () => {
  const WITH_ENV = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    '/app/mods/sandglass/with-env.ps1',
  ];

  test('Windows runs Claude Code through with-env.ps1 with the folder', async () => {
    const host = fakeHost({ commands: { node: { code: 0, stdout: 'OK' } } });
    const renewed = await createCollectors(host).renewClaude({
      dir: 'D:/p/two',
    });
    assert.equal(renewed, true);
    assert.deepEqual(host.calls.exec[0], [
      'node',
      '/app/mods/sandglass/run-hidden.js',
      '--timeout',
      '60000',
      'powershell',
      ...WITH_ENV,
      'CLAUDE_CONFIG_DIR=D:/p/two',
      'claude',
      ...RENEW_ARGS,
    ]);
  });

  test('macOS sets the folder with env, and tries the next install', async () => {
    const host = fakeHost({
      commands: {
        '/usr/bin/env': (args) => ({
          code: args[1] === 'claude' ? 127 : 0,
          stdout: '',
        }),
      },
      platform: 'macos',
    });
    assert.equal(
      await createCollectors(host).renewClaude({ dir: '/p/two' }),
      true,
    );
    const [first, second] = host.calls.exec;
    assert.deepEqual(first.slice(0, 3), [
      '/usr/bin/env',
      'CLAUDE_CONFIG_DIR=/p/two',
      'claude',
    ]);
    assert.ok(second[2].endsWith('.local/bin/claude'));
    assert.deepEqual(second.slice(3), RENEW_ARGS);
  });

  test('the default profile sets no folder, and a failure is false', async () => {
    const host = fakeHost({
      commands: { '/usr/bin/env': { code: 1, stdout: '' } },
      platform: 'linux',
    });
    assert.equal(await createCollectors(host).renewClaude({ dir: '' }), false);
    assert.equal(host.calls.exec[0][1], 'claude');
  });

  test('Windows without Node still renews the right profile', async () => {
    const host = fakeHost({
      commands: { powershell: { code: 0, stdout: 'OK' } },
    });
    assert.equal(
      await createCollectors(host).renewClaude({ dir: 'D:/p/two' }),
      true,
    );
    assert.deepEqual(host.calls.exec.at(-1), [
      'powershell',
      ...WITH_ENV,
      'CLAUDE_CONFIG_DIR=D:/p/two',
      'claude',
      ...RENEW_ARGS,
    ]);
  });

  test('Windows tries the next install, and the default profile sets no folder', async () => {
    const host = fakeHost({
      commands: {
        node: (args) => ({ code: args.includes('claude') ? 9_009 : 0 }),
      },
    });
    assert.equal(await createCollectors(host).renewClaude({ dir: '' }), true);
    const [first, second] = host.calls.exec;
    assert.equal(first[first.indexOf(WITH_ENV.at(-1)) + 1], 'claude');
    assert.ok(second.some((arg) => arg.endsWith('.local/bin/claude.exe')));
  });

  test('no Claude Code anywhere is false', async () => {
    const host = fakeHost({
      commands: { '/usr/bin/env': { code: 127, stdout: '' } },
      platform: 'macos',
    });
    assert.equal(
      await createCollectors(host).renewClaude({ dir: '/p/two' }),
      false,
    );
    assert.equal(host.calls.exec.length, 4);
  });
});

test('a Max 20x login says so', async () => {
  const host = fakeHost({
    files: claudeLogin({ rateLimitTier: 'default_claude_max_20x' }),
    replies: { [CLAUDE_URL]: json(200, claudeUsage) },
  });
  const [card] = await createCollectors(host).collectClaude();
  assert.equal(card.plan, 'Max 20x');
});
