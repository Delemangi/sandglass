import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { DESKTOP_ID } from '../mods/sandglass/providers/claude.js';
import { createCollectors } from '../mods/sandglass/providers/index.js';
import { CLAUDE_URL, claudeLogin } from './claude-fixtures.js';
import { fakeHost, json, RATE_LIMITED } from './fake-host.js';

const KEYCHAIN = 'Allow Keychain access to "Claude Safe Storage"';
const SIGN_IN = 'Open the Claude app to refresh its login';

const claudeUsage = {
  limits: [{ kind: 'session', percent: 25, resets_at: '2026-11-29T22:00:00Z' }],
};

const profile = {
  profile: { email: 'me@example.com', organization: 'me@example.com’s Org' },
  status: 200,
};

const desktopConfig = (accountUuid = 'desktop-account') => ({
  'AppData/Roaming/Claude/config.json': {
    lastKnownAccountUuid: accountUuid,
    'oauth:tokenCacheV2': 'sealed',
  },
});

// claude-desktop-usage.js's replies by what it is asked.
const helper = (replies) => ({
  node: (args) => ({ code: 0, stdout: JSON.stringify(replies[args.at(-1)]) }),
});

const helperRuns = (host) =>
  host.calls.exec.filter((call) =>
    call.some((arg) => arg.endsWith('claude-desktop-usage.js')),
  ).length;

const desktopCard = async (collectors) => {
  const cards = await collectors.collectClaude();
  return cards.find((card) => card?.id === DESKTOP_ID);
};

const desktop = (host) => desktopCard(createCollectors(host));

describe('Claude desktop app', () => {
  test('an account no profile uses gets its own card', async () => {
    const host = fakeHost({
      commands: helper({
        profile,
        usage: { plan: 'max20x', status: 200, usage: claudeUsage },
      }),
      files: desktopConfig(),
    });
    const card = await desktop(host);
    assert.equal(card.status, 'ok');
    assert.equal(card.plan, 'Max 20x');
    assert.equal(card.account, 'me@example.com · Desktop app');
    assert.equal(card.windows[0].remaining, 75);
    assert.equal(host.calls.fetch.length, 0);
  });

  test('the account a profile already shows gets no card', async () => {
    const host = fakeHost({
      commands: helper({ profile, usage: { status: 200, usage: claudeUsage } }),
      files: {
        ...desktopConfig('same'),
        ...claudeLogin(),
        '.claude.json': { oauthAccount: { accountUuid: 'same' } },
      },
    });
    assert.equal(await desktop(host), undefined);
    const asked = host.calls.exec.flat();
    assert.ok(asked.every((arg) => !arg.endsWith('claude-desktop-usage.js')));
  });

  test('nor while the login file of that profile is being written', async () => {
    const host = fakeHost({
      commands: helper({ profile, usage: { status: 200, usage: claudeUsage } }),
      files: {
        ...desktopConfig('same'),
        '.claude.json': { oauthAccount: { accountUuid: 'same' } },
        '.claude/.credentials.json': '{"claude',
      },
    });
    assert.equal(await desktop(host), undefined);
  });

  test('it shows without a Claude Code login or Claude Code itself', async () => {
    const commands = helper({
      profile,
      usage: { status: 200, usage: claudeUsage },
    });
    const files = {
      ...desktopConfig('same'),
      '.claude.json': { oauthAccount: { accountUuid: 'same' } },
    };
    const card = await desktop(fakeHost({ commands, files }));
    assert.equal(card?.status, 'ok');

    const agents = [{ installed: false, key: 'claude' }];
    const { collectAll } = createCollectors(
      fakeHost({ agents, commands, files }),
    );
    const { providers } = await collectAll({ slow: false });
    assert.deepEqual(
      providers.filter((p) => p.program === 'claude').map((p) => p.id),
      [DESKTOP_ID],
    );
  });

  test('macOS: only a signed-out Claude Code gives its account away', async () => {
    const replies = { profile, usage: { status: 200, usage: claudeUsage } };
    // `security`'s codes for a locked Keychain and a missing item.
    for (const [code, shown] of [
      [36, false],
      [44, true],
    ]) {
      const host = fakeHost({
        commands: {
          ...helper(replies),
          '/usr/bin/security': { code, stdout: '' },
        },
        files: {
          '.claude.json': { oauthAccount: { accountUuid: 'same' } },
          'Library/Application Support/Claude/config.json': {
            lastKnownAccountUuid: 'same',
            'oauth:tokenCacheV2': 'sealed',
          },
        },
        platform: 'macos',
      });
      const card = await desktop(host);
      assert.equal(Boolean(card), shown);
    }
  });

  test('an expired or rejected login asks to open the app', async () => {
    for (const usage of [{ error: 'expired' }, { status: 401 }]) {
      const host = fakeHost({
        commands: helper({ profile, usage }),
        files: desktopConfig(),
      });
      const card = await desktop(host);
      assert.equal(card.status, 'unavailable');
      assert.equal(card.message, SIGN_IN);
    }
  });

  test('a 429 pauses the desktop card', async () => {
    const host = fakeHost({
      commands: helper({ profile, usage: { status: 429 } }),
      files: desktopConfig(),
    });
    const collectors = createCollectors(host);
    await desktopCard(collectors);
    const calls = helperRuns(host);
    const card = await desktopCard(collectors);
    assert.match(card.message, RATE_LIMITED);
    assert.equal(helperRuns(host), calls);
  });

  test('a third 429 in a row says the usage is not shared', async () => {
    const replies = { profile, usage: { status: 429 } };
    const host = fakeHost({
      commands: helper(replies),
      files: desktopConfig(),
    });
    const collectors = createCollectors(host);
    const messages = [];
    for (const minutes of [5, 10, 20]) {
      const { message, waiting } = await desktopCard(collectors);
      messages.push(message);
      assert.ok(waiting);
      host.advance(minutes * 60_000);
    }
    assert.match(messages[1], RATE_LIMITED);
    assert.equal(messages[2], "Anthropic isn't sharing this login's usage");
    // Still asked, so it recovers by itself.
    replies.usage = { plan: 'max', status: 200, usage: claudeUsage };
    const card = await desktopCard(collectors);
    assert.equal(card.status, 'ok');
  });

  test('a refused Keychain is not asked again for an hour', async () => {
    const host = fakeHost({
      commands: helper({ profile, usage: { error: 'keychain' } }),
      files: {
        'Library/Application Support/Claude/config.json':
          desktopConfig()['AppData/Roaming/Claude/config.json'],
      },
      platform: 'macos',
    });
    const collectors = createCollectors(host);
    const first = await desktopCard(collectors);
    assert.equal(first.message, KEYCHAIN);
    const calls = helperRuns(host);
    const second = await desktopCard(collectors);
    assert.equal(second.message, KEYCHAIN);
    assert.equal(helperRuns(host), calls);
    host.advance(60 * 60 * 1_000 + 1);
    await desktopCard(collectors);
    const later = helperRuns(host);
    assert.ok(later > calls);
    // The panel's refresh button doesn't wait.
    await collectors.collectAll({ retryRefused: true, slow: false });
    assert.ok(helperRuns(host) > later);
  });

  test('no app login means no card', async () => {
    const none = fakeHost({
      commands: helper({ profile, usage: { error: 'no login' } }),
      files: desktopConfig(),
    });
    assert.equal(await desktop(none), undefined);
  });

  test('on Linux it is read from ~/.config and the keyring', async () => {
    const files = {
      '.config/Claude/config.json':
        desktopConfig()['AppData/Roaming/Claude/config.json'],
    };
    const read = (usage) =>
      desktop(
        fakeHost({
          commands: helper({ profile, usage }),
          files,
          platform: 'linux',
        }),
      );
    const card = await read({ plan: 'pro', status: 200, usage: claudeUsage });
    assert.equal(card.account, 'me@example.com · Desktop app');
    assert.equal(card.windows[0].remaining, 75);
    const locked = await read({ error: 'keychain' });
    assert.equal(locked.message, 'Unlock the keyring, then refresh');
    const bare = await read({ error: 'no secret-tool' });
    assert.equal(bare.message, 'Install libsecret-tools to show its usage');
  });
});

test("the app's card goes once Claude Code uses its account", async () => {
  const host = fakeHost({
    commands: helper({ profile, usage: { status: 200, usage: claudeUsage } }),
    files: {
      ...desktopConfig('same'),
      ...claudeLogin(),
      '.claude.json': { oauthAccount: { accountUuid: 'same' } },
    },
    replies: { [CLAUDE_URL]: json(200, claudeUsage) },
  });
  const { hidden } = await createCollectors(host).collectAll({
    only: new Set(['claude']),
  });
  assert.deepEqual(hidden, [DESKTOP_ID]);
});

test('an account shown from WSL gets no desktop card', async () => {
  const home = '//wsl.localhost/Ubuntu/home/me';
  const replies = {
    'claude-desktop-usage.js': { status: 200, usage: claudeUsage },
    'find-wsl.js': { homes: [{ distro: 'Ubuntu', home }], installed: true },
  };
  const read = async (accountUuid, hide = []) => {
    const host = fakeHost({
      commands: {
        node: (args) => {
          const script = Object.keys(replies).find((name) =>
            args[0].endsWith(name),
          );
          return script && args.at(-1) !== 'profile'
            ? { code: 0, stdout: JSON.stringify(replies[script]) }
            : { code: 1 };
        },
      },
      files: {
        ...desktopConfig('U1'),
        [`${home}/.claude.json`]: {
          oauthAccount: { accountUuid, organizationUuid: 'O1' },
        },
        [`${home}/.claude/.credentials.json`]:
          claudeLogin()['.claude/.credentials.json'],
      },
      replies: { [CLAUDE_URL]: json(200, claudeUsage) },
    });
    const { hidden, providers } = await createCollectors({
      ...host,
      settings: () => ({ hide }),
    }).collectAll({
      only: new Set(['claude']),
    });
    return {
      hidden: hidden.filter((id) => id === DESKTOP_ID),
      ids: providers.map((p) => p.id),
    };
  };
  // Hidden, so a desktop card from before WSL ran goes at once too.
  assert.deepEqual(await read('U1'), {
    hidden: [DESKTOP_ID],
    ids: ['claude-wsl-ubuntu'],
  });
  assert.deepEqual(await read('U2'), {
    hidden: [],
    ids: [DESKTOP_ID, 'claude-wsl-ubuntu'],
  });
  // The WSL card hidden, the account still shows.
  const { ids } = await read('U1', ['claude-wsl-ubuntu']);
  assert.deepEqual(ids, [DESKTOP_ID]);
});

test("a distribution's desktop app is not read from Windows", async () => {
  const home = '//wsl.localhost/Ubuntu/home/me';
  const homes = { homes: [{ distro: 'Ubuntu', home }], installed: true };
  const host = fakeHost({
    commands: {
      node: (args) =>
        args[0].endsWith('find-wsl.js')
          ? { code: 0, stdout: JSON.stringify(homes) }
          : { code: 1 },
      'wsl.exe': () => ({
        code: 0,
        stdout: JSON.stringify({ status: 200, usage: claudeUsage }),
      }),
    },
    files: {
      [`${home}/.config/Claude/config.json`]:
        desktopConfig()['AppData/Roaming/Claude/config.json'],
    },
  });
  const { providers } = await createCollectors(host).collectAll({
    only: new Set(['claude']),
  });
  assert.deepEqual(providers, []);
});
