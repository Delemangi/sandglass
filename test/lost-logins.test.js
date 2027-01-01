import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { Reader } from '../mods/sandglass/reader.js';
import { fakeHost, json } from './fake-host.js';

const CODEX_URL = 'https://chatgpt.com/backend-api/wham/usage';
const MAIN = '.codex/auth.json';
const SECOND = '.codex-2/auth.json';
const CLAUDE_MAIN = '.claude/.credentials.json';
const CLAUDE_SECOND = '.claude-2/.credentials.json';
const MINUTE = 60_000;

const codexLogin = (name) => ({
  tokens: { access_token: name, account_id: name },
});
const claudeLogin = (name) => ({ claudeAiOauth: { accessToken: name } });
const limit = { used_percent: 10 };
const usage = { rate_limit: { primary_window: limit } };

// A panel on a machine with `files`, where find-profiles.js lists what it would.
const setUp = (files, { commands = {}, platform } = {}) => {
  const host = fakeHost({
    commands: {
      node: (args) => {
        const at = args.findIndex((arg) => arg.endsWith('find-profiles.js'));
        if (at === -1) return null;
        const [prefix, ...markers] = args.slice(at + 1);
        const folders = new Set(
          Object.keys(files).map((file) => file.slice(0, file.indexOf('/'))),
        );
        const profiles = [...folders].filter(
          (name) =>
            (name === prefix || name.startsWith(`${prefix}-`)) &&
            markers.some((marker) => files[`${name}/${marker}`] !== undefined),
        );
        return { code: 0, stdout: JSON.stringify({ profiles }) };
      },
      ...commands,
    },
    files,
    platform,
  });
  host.fetch = (url) =>
    Promise.resolve(
      json(200, url === CODEX_URL ? usage : { five_hour: { utilization: 10 } }),
    );
  const { collectAll } = createCollectors(host);
  const reader = new Reader({
    collectAll,
    now: host.now,
    settingsKey: () => '{}',
  });
  // The cards after a refresh, a stale one with a "~".
  const read = async (options) => {
    await reader.read({ manual: true, ...options });
    return reader.providers
      .map((p) => (p.stale ? `${p.id}~` : p.id))
      .toSorted();
  };
  return { files, host, read };
};

describe('a login that is gone', () => {
  test('moved to another profile, its old card goes at once', async () => {
    const { files, host, read } = setUp({ [MAIN]: codexLogin('a') });
    assert.deepEqual(await read(), ['codex']);
    files[SECOND] = files[MAIN];
    delete files[MAIN];
    host.advance(11 * MINUTE);
    assert.deepEqual(await read(), ['codex-2']);
  });

  test('signed out of the first profile, the others stay', async () => {
    const { files, read } = setUp({
      [MAIN]: codexLogin('a'),
      [SECOND]: codexLogin('b'),
    });
    assert.deepEqual(await read(), ['codex', 'codex-2']);
    files[MAIN] = { tokens: null };
    assert.deepEqual(await read(), ['codex-2']);
  });

  test('signed out of another profile, also when folders are looked up again', async () => {
    for (const options of [{}, { retryRefused: true }]) {
      const { files, read } = setUp({
        [CLAUDE_MAIN]: claudeLogin('c'),
        [CLAUDE_SECOND]: claudeLogin('d'),
        [MAIN]: codexLogin('a'),
        [SECOND]: codexLogin('b'),
      });
      assert.deepEqual(await read(), [
        'claude',
        'claude-2',
        'codex',
        'codex-2',
      ]);
      delete files[SECOND];
      delete files[CLAUDE_SECOND];
      assert.deepEqual(await read(options), ['claude', 'codex']);
    }
  });

  test('a renamed folder whose card keeps its id stays', async () => {
    const { files, read } = setUp({
      '.codex-my_x/auth.json': codexLogin('b'),
      [MAIN]: codexLogin('a'),
    });
    assert.deepEqual(await read(), ['codex', 'codex-my-x']);
    files['.codex-my.x/auth.json'] = files['.codex-my_x/auth.json'];
    files['.codex-my_x/auth.json'] = undefined;
    assert.deepEqual(await read({ retryRefused: true }), [
      'codex',
      'codex-my-x',
    ]);
  });

  test('signed out while rate limited, its card goes too', async () => {
    const { files, host, read } = setUp({ [CLAUDE_MAIN]: claudeLogin('c') });
    await read();
    host.fetch = () => Promise.resolve(json(429, {}));
    assert.deepEqual(await read(), ['claude~']);
    delete files[CLAUDE_MAIN];
    assert.deepEqual(await read(), []);
  });

  test('a file that could not be read keeps its card', async () => {
    const { files, host, read } = setUp({
      [CLAUDE_MAIN]: claudeLogin('c'),
      [MAIN]: codexLogin('a'),
    });
    await read();
    const readTextFile = host.readTextFile;
    // Half written, then locked.
    Object.assign(files, { [CLAUDE_MAIN]: '{"claude', [MAIN]: '{"tok' });
    assert.deepEqual(await read(), ['claude~', 'codex~']);
    host.readTextFile = (file) =>
      file.endsWith('.json')
        ? Promise.reject(new Error('locked'))
        : readTextFile(file);
    assert.deepEqual(await read({ retryRefused: true }), ['claude~', 'codex~']);
  });

  test('a sign-in notice stays too while its file is being written', async () => {
    const { files, host, read } = setUp({
      [CLAUDE_MAIN]: claudeLogin('c'),
      [MAIN]: codexLogin('a'),
    });
    host.fetch = () => Promise.resolve(json(401, {}));
    assert.deepEqual(await read(), ['claude', 'codex']);
    Object.assign(files, { [CLAUDE_MAIN]: '{"claude', [MAIN]: '{"tok' });
    assert.deepEqual(await read(), ['claude', 'codex']);
    // Not for ever.
    host.advance(31 * MINUTE);
    assert.deepEqual(await read(), []);
    // And not once it is signed out.
    files[MAIN] = codexLogin('a');
    assert.deepEqual(await read(), ['codex']);
    files[MAIN] = '{"tok';
    assert.deepEqual(await read(), ['codex']);
    delete files[MAIN];
    assert.deepEqual(await read(), []);
  });

  test('a folder that could not be read is looked at again', async () => {
    const { files, host, read } = setUp({
      '.codex-work/auth.json': codexLogin('b'),
      [MAIN]: codexLogin('a'),
    });
    assert.deepEqual(await read(), ['codex', 'codex-work']);
    const { exec, readTextFile } = host;
    // The folder search fails, and the file is locked.
    host.exec = () => Promise.resolve(null);
    host.readTextFile = (file) =>
      file.includes('.codex-work/')
        ? Promise.reject(new Error('locked'))
        : readTextFile(file);
    assert.deepEqual(await read({ retryRefused: true }), [
      'codex',
      'codex-work~',
    ]);
    // Nor does a card that only asks to sign in go meanwhile.
    Object.assign(host, {
      exec,
      fetch: () => Promise.resolve(json(401, {})),
      readTextFile,
    });
    host.advance(31 * MINUTE);
    const notices = ['codex', 'codex-work'];
    assert.deepEqual(await read({ retryRefused: true }), notices);
    host.exec = () => Promise.resolve(null);
    assert.deepEqual(await read({ retryRefused: true }), notices);
    host.exec = exec;
    files['.codex-work/auth.json'] = undefined;
    assert.deepEqual(await read({ retryRefused: true }), ['codex']);
  });

  test('on a Mac, a Keychain that does not answer keeps the card', async () => {
    const answers = [
      { code: 0, stdout: JSON.stringify(claudeLogin('c')) },
      { code: 36, stdout: '' },
      { code: 0, stdout: 'not JSON' },
      // No such item: signed out.
      { code: 44, stdout: '' },
    ];
    const { read } = setUp(
      { '.claude.json': {} },
      {
        commands: {
          '/usr/bin/security': (args) =>
            args.some((arg) => arg.startsWith('Claude Code'))
              ? answers.shift()
              : { code: 44, stdout: '' },
        },
        platform: 'macos',
      },
    );
    assert.deepEqual(await read(), ['claude']);
    assert.deepEqual(await read(), ['claude~']);
    assert.deepEqual(await read(), ['claude~']);
    assert.deepEqual(await read(), []);
  });
});
