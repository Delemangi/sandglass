import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { fakeHost, json, RATE_LIMITED } from './fake-host.js';

const APPS = '.config/github-copilot/apps.json';
const login = (name) => ({ oauth_token: name });

// Each token is its account's name; `status` says what GitHub answers.
const github = ({ files, kept = new Map(), status = {} }) => {
  const host = fakeHost({ files, platform: 'linux' });
  host.asked = [];
  host.fetch = (_url, { headers }) => {
    const name = headers.Authorization.replace('Bearer ', '');
    host.asked.push(name);
    return Promise.resolve(
      json(status[name] ?? 200, {
        copilot_plan: 'individual',
        login: name,
        quota_snapshots: { chat: { percent_remaining: 50 } },
      }),
    );
  };
  host.keep = (key, value) => kept.set(key, value);
  host.recall = (key) => kept.get(key) ?? null;
  return host;
};

const ids = async (host) => {
  const cards = await createCollectors(host).collectCopilot();
  return cards.map((card) => `${card.account}: ${card.id}`);
};

const saying = (cards) =>
  [cards].flat().map((card) => `${card.id}: ${card.message}`);

// What two accounts show.
const BOTH = ['alice: copilot', 'bob: copilot-bob'];

describe('Copilot accounts', () => {
  const files = {
    [APPS]: { 'github.com:a': login('alice'), 'github.com:b': login('bob') },
  };

  test('the main card stays with its account across restarts', async () => {
    const kept = new Map();
    assert.deepEqual(await ids(github({ files, kept })), BOTH);
    const refused = github({ files, kept, status: { alice: 401 } });
    assert.deepEqual(await ids(refused), ['bob: copilot-bob']);
    assert.deepEqual(await ids(github({ files, kept })), BOTH);
  });

  test('another account takes the main card once the first is gone', async () => {
    const kept = new Map();
    await ids(github({ files, kept }));
    const left = { [APPS]: { 'github.com:b': login('bob') } };
    assert.deepEqual(await ids(github({ files: left, kept })), [
      'bob: copilot',
    ]);
  });

  test('an account signed in to in its place takes the main card', async () => {
    const mine = { [APPS]: { 'github.com:a': login('alice') } };
    const kept = new Map();
    const host = github({ files: mine, kept });
    const { collectCopilot } = createCollectors(host);
    const idsNow = async () =>
      [await collectCopilot()].flat().map((c) => `${c.account}: ${c.id}`);
    assert.deepEqual(await idsNow(), ['alice: copilot']);
    mine[APPS] = { 'github.com:b': login('bob') };
    assert.deepEqual(await idsNow(), ['bob: copilot']);
    assert.equal(kept.get('sandglass.copilot-account'), 'bob');
    // A third one doesn't take it from an account still there.
    mine[APPS] = { 'github.com:b': login('bob'), 'github.com:c': login('cat') };
    assert.deepEqual(await idsNow(), ['bob: copilot', 'cat: copilot-cat']);
  });

  test("a rate limit shows on the account's own card", async () => {
    const kept = new Map([['sandglass.copilot-account', 'alice']]);
    const status = { alice: 401 };
    const { collectCopilot } = createCollectors(
      github({ files, kept, status }),
    );
    await collectCopilot();
    status.bob = 429;
    for (let i = 0; i < 2; i++) {
      const [card] = [await collectCopilot()].flat();
      assert.equal(card.id, 'copilot-bob');
      assert.match(card.message, RATE_LIMITED);
    }
  });

  const named = {
    [APPS]: {
      'github.com:a': { ...login('alice'), user: 'alice' },
      'github.com:b': { ...login('bob'), user: 'bob' },
    },
  };
  const SIGN_IN = 'copilot-bob: Sign in to GitHub Copilot';

  test('a refused account says to sign in beside one that works', async () => {
    const status = { bob: 401 };
    const host = github({ files: named, status });
    const { collectCopilot } = createCollectors(host);
    // The second time its token waits out the hour.
    for (let i = 0; i < 2; i++) {
      const cards = await collectCopilot();
      assert.deepEqual(saying(cards), ['copilot: null', SIGN_IN]);
    }
    assert.equal(host.asked.filter((name) => name === 'bob').length, 1);
    // Another login of the same account works.
    const both = { ...named[APPS], 'github.com:c': login('bob2') };
    const twice = github({ files: { [APPS]: both }, status });
    const answer = twice.fetch;
    twice.fetch = async (url, options) => {
      const response = await answer(url, options);
      const isSecond = options.headers.Authorization.endsWith('bob2');
      return isSecond ? json(200, { login: 'bob' }) : response;
    };
    assert.deepEqual(saying(await createCollectors(twice).collectCopilot()), [
      'copilot: null',
      'copilot-bob: null',
    ]);
  });

  test('an account GitHub gives no Copilot shows only if it had it', async () => {
    const status = { bob: 403 };
    const { collectCopilot } = createCollectors(
      github({ files: named, status }),
    );
    assert.deepEqual(saying(await collectCopilot()), ['copilot: null']);
    const had = { bob: 200 };
    const later = createCollectors(github({ files: named, status: had }));
    await later.collectCopilot();
    had.bob = 403;
    assert.deepEqual(saying(await later.collectCopilot()), [
      'copilot: null',
      SIGN_IN,
    ]);
  });

  test('every account keeps its card while GitHub cannot be asked', async () => {
    const status = {};
    const host = github({ files, status });
    const { collectCopilot } = createCollectors(host);
    await collectCopilot();
    const answer = host.fetch;
    host.fetch = () => Promise.reject(new Error('offline'));
    const offline = await collectCopilot();
    assert.deepEqual(saying(offline), [
      'copilot: Usage unavailable (network error)',
      'copilot-bob: Usage unavailable (network error)',
    ]);
    host.fetch = answer;
    status.bob = 429;
    for (let i = 0; i < 2; i++) {
      const cards = await collectCopilot();
      assert.deepEqual(
        cards.map((card) => card.id),
        ['copilot', 'copilot-bob'],
      );
      assert.match(cards[1].message, RATE_LIMITED);
    }
  });

  test('every account keeps its card after a restart while limited', async () => {
    const kept = new Map();
    const status = {};
    await ids(github({ files, kept, status }));
    status.alice = 429;
    // Refused at the first read, then while that pause lasts.
    for (const asked of [['alice'], []]) {
      const restarted = github({ files, kept, status });
      assert.deepEqual(await ids(restarted), BOTH);
      assert.deepEqual(restarted.asked, asked);
    }
  });

  test('a restart keeps an account only the second answer limits', async () => {
    const kept = new Map();
    const status = {};
    await ids(github({ files, kept, status }));
    status.bob = 429;
    // Twice: the first must not forget bob.
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await ids(github({ files, kept, status })), BOTH);
    }
  });

  test('an account signed out of does not come back after a restart', async () => {
    const kept = new Map();
    const signedIn = { ...files };
    const host = github({ files: signedIn, kept });
    const { collectCopilot } = createCollectors(host);
    await collectCopilot();
    signedIn[APPS] = { 'github.com:a': login('alice') };
    await collectCopilot();
    const status = { alice: 429 };
    assert.deepEqual(await ids(github({ files: signedIn, kept, status })), [
      'alice: copilot',
    ]);
  });

  test('a login GitHub gives no name for does not keep old accounts', async () => {
    const kept = new Map();
    const status = { nobody: 403 };
    const nobody = { 'github.com:n': login('nobody') };
    await ids(
      github({
        files: { [APPS]: { ...files[APPS], ...nobody } },
        kept,
        status,
      }),
    );
    const later = { [APPS]: { 'github.com:a': login('alice'), ...nobody } };
    await ids(github({ files: later, kept, status }));
    status.alice = 429;
    assert.deepEqual(await ids(github({ files: later, kept, status })), [
      'alice: copilot',
    ]);
  });

  test('a limit right after changing accounts still shows a card', async () => {
    const kept = new Map();
    await ids(
      github({
        files: {
          [APPS]: { 'github.com:a': { ...login('alice'), user: 'alice' } },
        },
        kept,
      }),
    );
    const changed = github({
      files: { [APPS]: { 'github.com:b': { ...login('bob'), user: 'bob' } } },
      kept,
      status: { bob: 429 },
    });
    const { collectCopilot } = createCollectors(changed);
    for (let i = 0; i < 2; i++) {
      const [card] = [await collectCopilot()].flat();
      assert.equal(card.id, 'copilot');
      assert.match(card.message, RATE_LIMITED);
    }
  });

  test("another account's trouble doesn't hide a refusal", async () => {
    for (const order of [
      ['a', 'b'],
      ['b', 'a'],
    ]) {
      const entries = order.map((key) => [
        `github.com:${key}`,
        named[APPS][`github.com:${key}`],
      ]);
      const status = {};
      const { collectCopilot } = createCollectors(
        github({ files: { [APPS]: Object.fromEntries(entries) }, status }),
      );
      await collectCopilot();
      status.bob = 401;
      await collectCopilot();
      status.alice = 500;
      const cards = [await collectCopilot()].flat();
      const messages = Object.fromEntries(
        cards.map((card) => [card.account, card.message]),
      );
      assert.deepEqual(messages, {
        alice: 'Usage unavailable (HTTP 500)',
        bob: 'Sign in to GitHub Copilot',
      });
    }
  });

  test('an account signed out of is not kept', async () => {
    const status = { carol: 401 };
    const apps = new Map([
      ...Object.entries(named[APPS]),
      ['github.com:c', { ...login('carol'), user: 'carol' }],
    ]);
    const host = github({ files: {}, status });
    host.readTextFile = (file) =>
      file.endsWith(APPS)
        ? Promise.resolve(JSON.stringify(Object.fromEntries(apps)))
        : Promise.reject(new Error('missing'));
    const { collectCopilot } = createCollectors(host);
    const accounts = async () =>
      [await collectCopilot()]
        .flat()
        .filter(Boolean)
        .map((card) => card.account);
    assert.deepEqual(await accounts(), ['alice', 'bob', 'carol']);
    apps.delete('github.com:b');
    const { fetch } = host;
    host.fetch = () => Promise.reject(new Error('offline'));
    assert.deepEqual(new Set(await accounts()), new Set(['alice', 'carol']));
    host.fetch = fetch;
    status.alice = 429;
    assert.deepEqual(new Set(await accounts()), new Set(['alice', 'carol']));
    apps.delete('github.com:a');
    apps.delete('github.com:c');
    assert.deepEqual(await accounts(), []);
  });

  test('a rate-limited Copilot CLI login waits', async () => {
    const host = github({
      files: {
        '.copilot/config.json': {
          copilotTokens: {
            'https://github.com:alice': 'alice',
            'https://github.com:bob': 'bob',
          },
          loggedInUsers: [{ login: 'alice' }, { login: 'bob' }],
        },
      },
      status: { alice: 429 },
    });
    const { collectCopilot } = createCollectors(host);
    for (let i = 0; i < 2; i++) {
      const [card] = [await collectCopilot()].flat();
      assert.match(card.message, RATE_LIMITED);
    }
    assert.deepEqual(host.asked, ['alice']);
  });
});

test('gh held up by a locked keyring is left alone for an hour', async () => {
  const host = fakeHost({ platform: 'linux' });
  const runs = [];
  host.exec = (command) => {
    if (!command.endsWith('gh')) return Promise.reject(new Error('missing'));
    runs.push(command);
    host.advance(10_000);
    return Promise.reject(new Error('timed out'));
  };
  const { collectAll } = createCollectors(host);
  await collectAll();
  await collectAll();
  assert.deepEqual(runs, ['gh']);
  // The refresh button asks it again, and so does an hour.
  await collectAll({ retryRefused: true });
  assert.equal(runs.length, 2);
  host.advance(60 * 60 * 1_000);
  await collectAll();
  assert.equal(runs.length, 3);
});
