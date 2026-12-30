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

describe('Copilot accounts', () => {
  const files = {
    [APPS]: { 'github.com:a': login('alice'), 'github.com:b': login('bob') },
  };

  test('the main card stays with its account across restarts', async () => {
    const kept = new Map();
    const both = ['alice: copilot', 'bob: copilot-bob'];
    assert.deepEqual(await ids(github({ files, kept })), both);
    const refused = github({ files, kept, status: { alice: 401 } });
    assert.deepEqual(await ids(refused), ['bob: copilot-bob']);
    assert.deepEqual(await ids(github({ files, kept })), both);
  });

  test('another account takes the main card once the first is gone', async () => {
    const kept = new Map();
    await ids(github({ files, kept }));
    const left = { [APPS]: { 'github.com:b': login('bob') } };
    assert.deepEqual(await ids(github({ files: left, kept })), [
      'bob: copilot',
    ]);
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
      const card = await collectCopilot();
      assert.equal(card.id, 'copilot-bob');
      assert.match(card.message, RATE_LIMITED);
    }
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
