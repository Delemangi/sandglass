// A card the settings hide isn't asked for, and its login still counts.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { fakeHost, HOME, json, NOW } from './fake-host.js';

const WSL_HOME = '//wsl.localhost/Ubuntu/home/me';
const HOMES = JSON.stringify({
  homes: [{ distro: 'Ubuntu', home: WSL_HOME }],
  installed: true,
});

const claudeLogin = (accessToken) => ({
  claudeAiOauth: { accessToken, expiresAt: NOW + 9e9 },
});
const codexLogin = (token) => ({ tokens: { access_token: token } });

// `asked` gets the token of each request, or 'desktop' for the app's helper.
const setUp = ({ files, hide, platform = 'windows', wsl = {} }) => {
  const asked = [];
  const host = fakeHost({
    commands: {
      node: ([helper]) => {
        if (helper.endsWith('find-wsl.js')) return { code: 0, stdout: HOMES };
        if (helper.endsWith('claude-desktop-usage.js')) asked.push('desktop');
        return { code: 2, stdout: '' };
      },
    },
    files,
    platform,
  });
  const readHere = host.readTextFile;
  host.readTextFile = (file) => {
    if (!file.startsWith(WSL_HOME)) return readHere(file);
    const inside = wsl[file.replace(`${WSL_HOME}/`, '')];
    return Promise.resolve(inside ? JSON.stringify(inside) : null);
  };
  host.home = () => HOME;
  const settings = { hide };
  host.settings = () => settings;
  host.fetch = (_url, { headers }) => {
    const token = headers.Authorization.replace('Bearer ', '');
    asked.push(token);
    return Promise.resolve(
      json(200, {
        limits: [{ kind: 'session', percent: 25 }],
        login: token,
        quota_snapshots: { chat: { percent_remaining: 50 } },
        rate_limit: {
          primary_window: { limit_window_seconds: 604_800, used_percent: 10 },
        },
      }),
    );
  };
  const { collectAll } = createCollectors(host);
  const read = async () => {
    asked.length = 0;
    const { providers } = await collectAll({ slow: false });
    return { asked: [...asked], ids: providers.map((p) => p.id) };
  };
  return { read, settings };
};

const desktop = (accountUuid) => ({
  'AppData/Roaming/Claude/config.json': {
    lastKnownAccountUuid: accountUuid,
    'oauth:tokenCacheV2': 'sealed',
  },
});

describe('a hidden card', () => {
  test('of a Claude or Codex profile is not asked for', async () => {
    const { read, settings } = setUp({
      files: {
        '.claude-2/.credentials.json': claudeLogin('c2'),
        '.claude/.credentials.json': claudeLogin('c1'),
        '.codex-2/auth.json': codexLogin('x2'),
        '.codex/auth.json': codexLogin('x1'),
      },
      hide: ['claude:main', 'codex-2'],
    });
    const { asked, ids } = await read();
    assert.deepEqual(asked.toSorted(), ['c2', 'x1']);
    assert.deepEqual(ids, ['claude-2', 'codex']);
    settings.hide = [];
    const shown = await read();
    assert.deepEqual(shown.asked.toSorted(), ['c1', 'c2', 'x1', 'x2']);
  });

  test('of the desktop app is not asked for', async () => {
    const files = desktop('app');
    const hidden = await setUp({ files, hide: ['claude-desktop'] }).read();
    assert.deepEqual(hidden.asked, []);
    const shown = await setUp({ files, hide: [] }).read();
    assert.deepEqual(shown.asked, ['desktop']);
  });

  test("keeps the desktop app's card of its account away", async () => {
    const { read } = setUp({
      files: {
        ...desktop('same'),
        '.claude-2/.claude.json': { oauthAccount: { accountUuid: 'same' } },
        '.claude-2/.credentials.json': claudeLogin('c2'),
      },
      hide: ['claude-2'],
    });
    assert.deepEqual(await read(), { asked: [], ids: [] });
  });

  test("leaves the desktop app's card when its profile is unused", async () => {
    const { read } = setUp({
      files: {
        ...desktop('same'),
        '.claude-2/.claude.json': { oauthAccount: { accountUuid: 'same' } },
        '.claude-2/.credentials.json': {
          claudeAiOauth: { accessToken: 'old', expiresAt: NOW - 9e8 },
        },
      },
      hide: ['claude-2'],
    });
    const { asked } = await read();
    assert.deepEqual(asked, ['desktop']);
  });

  test("doesn't let a copy of its login in WSL show", async () => {
    const { read } = setUp({
      files: { '.codex/auth.json': codexLogin('same') },
      hide: ['codex:main'],
      wsl: { '.codex/auth.json': codexLogin('same') },
    });
    assert.deepEqual(await read(), { asked: [], ids: [] });
  });

  test('in WSL is not asked for', async () => {
    const { read } = setUp({
      files: { '.codex/auth.json': codexLogin('here') },
      hide: ['codex-wsl-ubuntu'],
      wsl: { '.codex/auth.json': codexLogin('there') },
    });
    assert.deepEqual(await read(), { asked: ['here'], ids: ['codex'] });
  });

  test('of a GitHub account is asked for once, to learn whose it is', async () => {
    const { read } = setUp({
      files: {
        '.config/github-copilot/apps.json': {
          'github.com:a': { oauth_token: 'alice' },
          'github.com:b': { oauth_token: 'bob' },
        },
      },
      hide: ['copilot-bob'],
      platform: 'linux',
    });
    assert.deepEqual(await read(), {
      asked: ['alice', 'bob'],
      ids: ['copilot'],
    });
    assert.deepEqual(await read(), { asked: ['alice'], ids: ['copilot'] });
  });
});
