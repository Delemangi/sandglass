import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Reader } from '../mods/sandglass/reader.js';
import { NOW } from './fake-host.js';

const MINUTE = 60_000;
const cardOf = (remaining) => ({
  id: 'codex',
  program: 'codex',
  status: 'ok',
  updatedAt: NOW,
  windows: [{ id: 'w', remaining }],
});

// A reader whose reads end when `finish` is called with the cards.
const setUp = () => {
  const state = { asked: [], key: '{}', now: NOW, shown: 0 };
  const reader = new Reader({
    collectAll: async ({ onLate, onResult, onStart, ...options }) => {
      state.onLate = onLate;
      state.asked.push(options);
      onStart(['codex']);
      const cards = await new Promise((resolve) => {
        state.finish = resolve;
      });
      onResult('codex', cards);
      return { hidden: [], providers: cards, removed: [] };
    },
    now: () => state.now,
    settingsKey: () => state.key,
  });
  reader.onRead = () => {
    state.shown += 1;
  };
  return { reader, state };
};

describe('Reader', () => {
  test('one read serves every copy for five minutes', async () => {
    const { reader, state } = setUp();
    assert.equal(reader.isFresh(), false);
    const read = reader.read();
    // Another copy opened meanwhile has nothing to ask.
    assert.equal(reader.isFresh(), true);
    await reader.read();
    assert.equal(state.asked.length, 1);
    state.finish([cardOf(40)]);
    await read;
    assert.equal(reader.providers[0].windows[0].remaining, 40);
    assert.equal(reader.loading, false);
    assert.equal(state.shown, 1);

    state.now += 4 * MINUTE;
    assert.equal(reader.isFresh(), true);
    state.key = '{"wsl":false}';
    assert.equal(reader.isFresh(), false);
    state.key = '{}';
    state.now += MINUTE;
    assert.equal(reader.isFresh(), false);
  });

  test('a read whose copy closed is taken over where it stopped', async () => {
    const { reader, state } = setUp();
    const closed = {};
    const open = {};
    void reader.read({ owner: closed });
    const finishClosed = state.finish;
    state.now += 2_000;
    reader.beat(closed);
    state.now += 2_000;
    reader.beat(open);
    assert.equal(reader.isAbandoned(), false);
    reader.current.answered.set('claude', 1);
    state.now += 2_000;
    assert.equal(reader.isAbandoned(), true);
    assert.equal(reader.isFresh(), false);
    const read = reader.read({ owner: open });
    assert.deepEqual([...state.asked[1].skip], ['claude']);
    assert.equal(state.asked[1].slow, true);
    // A late answer to the first one changes nothing.
    finishClosed([cardOf(90)]);
    await Promise.resolve();
    assert.equal(reader.loading, true);
    state.finish([cardOf(40)]);
    await read;
    assert.equal(reader.loading, false);
    assert.equal(reader.providers[0].windows[0].remaining, 40);
  });

  test('every second poll is a slow one, and a manual read too', async () => {
    const { reader, state } = setUp();
    const read = async (options) => {
      const done = reader.read(options);
      state.finish([]);
      await done;
      return state.asked.at(-1).slow;
    };
    assert.equal(await read(), true);
    state.now += 5 * MINUTE;
    assert.equal(await read(), false);
    state.now += 5 * MINUTE;
    assert.equal(await read(), true);
    assert.equal(await read({ manual: true }), true);
  });

  test('settings changed during a read are read after it', async () => {
    const { reader, state } = setUp();
    const read = reader.read();
    state.key = '{"wsl":false}';
    await reader.readChanged();
    assert.equal(state.asked.length, 1);
    state.finish([]);
    while (state.asked.length < 2) await Promise.resolve();
    state.finish([cardOf(10)]);
    await read;
    assert.equal(state.asked.length, 2);
    assert.equal(reader.providers.length, 1);
  });

  test('hiding cards asks nobody; showing one again does', async () => {
    const { reader, state } = setUp();
    state.key = '{"hide":["cursor"],"wsl":true}';
    const read = reader.read();
    state.finish([cardOf(40)]);
    await read;
    state.key = '{"hide":["cursor","codex"],"wsl":true}';
    await reader.readChanged();
    assert.equal(reader.isFresh(), true);
    assert.equal(state.asked.length, 1);
    state.key = '{"hide":["cursor"],"wsl":true}';
    assert.equal(reader.isFresh(), false);
    const shown = reader.readChanged();
    state.finish([cardOf(40)]);
    await shown;
    assert.equal(state.asked.length, 2);
  });

  test('parts that come after the read go on their card', async () => {
    const { reader, state } = setUp();
    const read = reader.read();
    const { onLate } = state;
    state.finish([cardOf(40)]);
    await read;
    onLate({ id: 'codex', plan: 'Pro' });
    onLate({ id: 'gone', plan: 'Pro' });
    assert.equal(reader.providers.length, 1);
    assert.equal(reader.providers[0].plan, 'Pro');
    assert.equal(reader.providers[0].windows[0].remaining, 40);
    assert.equal(state.shown, 2);
  });

  test('signed out of everything, old cards go stale and then go', async () => {
    const { reader, state } = setUp();
    reader.load({ at: NOW, providers: [cardOf(40)] });
    const read = async () => {
      const done = reader.read();
      state.finish([]);
      await done;
    };
    await read();
    assert.equal(reader.providers[0].stale, true);
    state.now += 31 * MINUTE;
    await read();
    assert.deepEqual(reader.providers, []);
  });
});
