import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { fakeHost, json } from './fake-host.js';

const MINUTE = 60_000;
const NEXT_TRY = /^Rate limited; next try at \d{2}:\d{2}$/u;

const setUp = () => {
  const reply = { status: 429 };
  const host = fakeHost({
    files: { '.codex/auth.json': { tokens: { access_token: 'x' } } },
  });
  const asked = [];
  host.fetch = () => {
    asked.push(host.now());
    return Promise.resolve(json(reply.status, {}));
  };
  const { collectAll } = createCollectors(host);
  // One read every five minutes.
  const poll = async (times) => {
    for (let i = 0; i < times; i += 1) {
      await collectAll({ slow: false });
      host.advance(5 * MINUTE);
    }
  };
  return { asked, collectAll, host, poll, reply };
};

describe('a provider that answers 429', () => {
  test('is left alone longer each time in a row, up to an hour', async () => {
    const { asked, poll } = setUp();
    await poll(60);
    const gaps = asked.slice(1).map((at, i) => (at - asked[i]) / MINUTE);
    assert.deepEqual(gaps, [5, 10, 20, 40, 60, 60, 60]);
  });

  test('is still left alone after a restart', async () => {
    const { asked, host, reply } = setUp();
    const kept = new Map();
    host.keep = (key, value) => kept.set(key, value);
    host.recall = (key) => kept.get(key) ?? null;
    const restart = () => createCollectors(host).collectAll({ slow: false });
    await restart();
    await restart();
    assert.equal(asked.length, 1);
    host.advance(5 * MINUTE);
    // The second in a row, so the pause is ten minutes.
    await restart();
    host.advance(6 * MINUTE);
    const { providers } = await restart();
    assert.equal(asked.length, 2);
    const codex = providers.find((p) => p.id === 'codex');
    assert.match(codex.message, NEXT_TRY);
    host.advance(4 * MINUTE);
    reply.status = 200;
    await restart();
    assert.equal(asked.length, 3);
  });

  test('ignores kept pauses that make no sense', async () => {
    const { asked, host } = setUp();
    const later = host.now() + 90 * MINUTE;
    for (const text of [
      'not json',
      'null',
      '{"codex":null}',
      JSON.stringify({ codex: { since: later, times: 1, until: later + 1 } }),
      JSON.stringify({ codex: { since: 0, times: 1, until: later } }),
    ]) {
      host.recall = () => text;
      const before = asked.length;
      await createCollectors(host).collectAll({ slow: false });
      assert.equal(asked.length, before + 1, text);
    }
  });

  test('says when it is asked again', async () => {
    const { collectAll } = setUp();
    const { providers } = await collectAll();
    const codex = providers.find((p) => p.id === 'codex');
    assert.match(codex.message, NEXT_TRY);
  });

  test('starts over once it has answered for a while', async () => {
    const { asked, poll, reply } = setUp();
    await poll(4);
    reply.status = 200;
    await poll(8);
    reply.status = 429;
    const before = asked.length;
    await poll(3);
    assert.equal(asked[before + 1] - asked[before], 5 * MINUTE);
  });

  test('is asked by the refresh button after the first five minutes', async () => {
    const { asked, collectAll, host, poll } = setUp();
    // Asked at 0, 5 and 15 minutes; the third pause is 20.
    await poll(4);
    assert.equal(asked.length, 3);
    await collectAll({ retryRefused: true });
    assert.equal(asked.length, 4);
    host.advance(MINUTE);
    await collectAll({ retryRefused: true });
    assert.equal(asked.length, 4);
  });
});
