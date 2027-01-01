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
  // A whole read that gives `cards`.
  const poll = async (cards) => {
    const read = reader.read();
    state.finish(cards);
    await read;
  };
  return { poll, reader, state };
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

describe('Reader between polls', () => {
  test('a provider that was not reached is asked again soon, twice', async () => {
    const { poll, reader, state } = setUp();
    const offline = { ...cardOf(0), offline: true, windows: [] };
    await poll([offline]);
    state.now += 20_000;
    assert.equal(reader.isFresh(), true);
    state.now += 10_000;
    assert.equal(reader.isFresh(), false);
    await poll([offline]);
    assert.deepEqual([...state.asked[1].only], ['codex']);
    state.now += 30_000;
    assert.equal(reader.isFresh(), true);
    state.now += 30_000;
    await poll([offline]);
    state.now += 2 * MINUTE;
    assert.equal(reader.isFresh(), true);
    // The poll five minutes after the first one asks everybody.
    state.now += 90_000;
    await poll([cardOf(40)]);
    assert.equal(state.asked[3].only, null);
    state.now += MINUTE;
    assert.equal(reader.isFresh(), true);
  });

  test('an unclear failure is retried only when another was offline', async () => {
    const asked = [];
    const clock = { now: NOW };
    let isOffline = true;
    const reader = new Reader({
      collectAll: ({ only, onResult }) => {
        asked.push(only && [...only].toSorted());
        const failed = { ...cardOf(0), windows: [] };
        onResult('codex', [{ ...failed, offline: isOffline }]);
        onResult('antigravity', [
          {
            ...failed,
            id: 'antigravity',
            program: 'antigravity',
            unclear: true,
          },
        ]);
        return Promise.resolve({ hidden: [], removed: [] });
      },
      now: () => clock.now,
      settingsKey: () => '{}',
    });
    await reader.read();
    clock.now += 30_000;
    assert.equal(reader.isFresh(), false);
    isOffline = false;
    await reader.read();
    assert.deepEqual(asked, [null, ['antigravity', 'codex']]);
    clock.now += 60_000;
    assert.equal(reader.isFresh(), true);
  });

  test('a provider hidden since it was not reached is not retried on and on', async () => {
    const asked = [];
    const clock = { now: NOW };
    const reader = new Reader({
      collectAll: ({ only, onResult }) => {
        asked.push(only);
        if (!only) {
          onResult('codex', [{ ...cardOf(0), offline: true, windows: [] }]);
        }
        return Promise.resolve({ hidden: [], removed: [] });
      },
      now: () => clock.now,
      settingsKey: () => '{}',
    });
    for (let i = 0; i < 29; i += 1) {
      if (!reader.isFresh()) await reader.read();
      clock.now += 10_000;
    }
    assert.equal(asked.length, 2);
  });

  test('a reset of a provider not asked is still due', async () => {
    const asked = [];
    const clock = { now: NOW };
    const at = { claude: NOW + 60_000, codex: NOW + 90_000 };
    const reader = new Reader({
      collectAll: ({ only, onResult }) => {
        asked.push(only && [...only]);
        const programs = only ?? Object.keys(at);
        for (const program of programs) {
          const card = {
            ...cardOf(50),
            id: program,
            program,
            updatedAt: clock.now,
          };
          card.windows[0].resetsAt = at[program];
          onResult(program, [card]);
        }
        return Promise.resolve({ hidden: [], removed: [] });
      },
      now: () => clock.now,
      settingsKey: () => '{}',
    });
    for (let i = 0; i < 14; i += 1) {
      if (!reader.isFresh()) await reader.read();
      clock.now += 10_000;
    }
    assert.deepEqual(asked, [null, ['claude'], ['codex']]);
  });

  test('cards from WSL go at once when it is no longer read', async () => {
    let wsl = true;
    const inWsl = { ...cardOf(50), id: 'codex-wsl-ubuntu', wsl: 'Ubuntu' };
    const reader = new Reader({
      collectAll: ({ onResult }) => {
        onResult('codex', wsl ? [cardOf(40), inWsl] : [cardOf(40)]);
        return Promise.resolve({ hidden: [], removed: [], wsl });
      },
      now: () => NOW,
      settingsKey: () => '{}',
    });
    await reader.read();
    assert.equal(reader.providers.length, 2);
    wsl = false;
    await reader.read({ manual: true });
    assert.deepEqual(
      reader.providers.map((p) => p.id),
      ['codex'],
    );
  });

  test('a provider is asked once after one of its limits reset', async () => {
    const { poll, reader, state } = setUp();
    const resetting = cardOf(0);
    resetting.windows[0].resetsAt = NOW + MINUTE;
    await poll([resetting]);
    state.now += 80_000;
    assert.equal(reader.isFresh(), true);
    state.now += 10_000;
    assert.equal(reader.isFresh(), false);
    // Still the old reading: not asked over and over.
    await poll([resetting]);
    assert.deepEqual([...state.asked[1].only], ['codex']);
    assert.equal(reader.isFresh(), true);
    // The poll keeps its own time.
    state.now += 210_000;
    assert.equal(reader.isFresh(), false);
  });

  test('the refresh button during a quick poll asks for the rest after it', async () => {
    const { poll, reader, state } = setUp();
    await poll([cardOf(50)]);
    state.now += 300_000;
    const quick = reader.read();
    assert.equal(state.asked[1].slow, false);
    await reader.read({ manual: true, retryRefused: true });
    state.finish([cardOf(40)]);
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    assert.equal(state.asked.length, 3);
    assert.equal(state.asked[2].slow, true);
    assert.equal(state.asked[2].retryRefused, true);
    // Pressed again during its own read, it asks nobody twice.
    await reader.read({ manual: true, retryRefused: true });
    state.finish([cardOf(30)]);
    await quick;
    assert.equal(state.asked.length, 3);
  });

  test('the refresh button during such a read asks everybody after it', async () => {
    const { poll, reader, state } = setUp();
    await poll([{ ...cardOf(0), offline: true, windows: [] }]);
    state.now += 30_000;
    const early = reader.read();
    await reader.read({ manual: true, retryRefused: true });
    state.finish([cardOf(40)]);
    while (state.asked.length < 3) await Promise.resolve();
    state.finish([cardOf(30)]);
    await early;
    assert.equal(state.asked[2].only, null);
    assert.equal(state.asked[2].retryRefused, true);
    assert.equal(reader.providers[0].windows[0].remaining, 30);
  });
});
