import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  cachedProviders,
  foldFull,
  isStale,
  KEEP_MISSING_MS,
  levelOf,
  mergeProgram,
  mergeProviders,
  pace,
  sortProviders,
  staleCount,
  tightest,
} from '../mods/sandglass/state.js';

const NOW = Date.parse('2026-11-29T20:00:00Z');

const provider = (id, overrides = {}) => ({
  id,
  message: null,
  name: id,
  stale: false,
  status: 'ok',
  updatedAt: NOW - 60_000,
  windows: [{ id: `${id}:w`, remaining: 50, resetsAt: null }],
  ...overrides,
});

describe('mergeProgram', () => {
  const claude = provider('claude', { program: 'claude' });
  const profile = provider('claude-2', { program: 'claude' });
  const codex = provider('codex', { program: 'codex' });

  test("replaces one provider's cards and keeps the others", () => {
    const fresh = provider('claude', { program: 'claude', updatedAt: NOW });
    const merged = mergeProgram([claude, codex], [fresh], {
      now: NOW,
      program: 'claude',
      slow: true,
    });
    assert.deepEqual(merged, [codex, fresh]);
  });

  test('a profile missing from the new cards is kept, marked stale', () => {
    const fresh = provider('claude', { program: 'claude', updatedAt: NOW });
    const merged = mergeProgram([claude, profile, codex], [fresh], {
      now: NOW,
      program: 'claude',
      slow: true,
    });
    assert.deepEqual(
      merged.map((p) => [p.id, p.stale]),
      [
        ['codex', false],
        ['claude', false],
        ['claude-2', true],
      ],
    );
  });
});

describe('mergeProviders', () => {
  test('a fresh reading replaces the previous one', () => {
    const fresh = provider('claude', { updatedAt: NOW });
    const merged = mergeProviders([provider('claude')], [fresh], {
      now: NOW,
      slow: true,
    });
    assert.deepEqual(merged, [fresh]);
  });

  test('an unavailable provider keeps its last readings, marked stale', () => {
    const old = provider('codex');
    const merged = mergeProviders(
      [old],
      [
        provider('codex', {
          message: 'Rate limited; retrying shortly',
          status: 'unavailable',
          windows: [],
        }),
      ],
      { now: NOW, slow: true },
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0].stale, true);
    assert.deepEqual(merged[0].windows, old.windows);
    assert.equal(merged[0].message, 'Rate limited; showing last known values');
  });

  test('an unavailable provider with old readings shows its message', () => {
    const old = provider('cursor', { updatedAt: NOW - KEEP_MISSING_MS - 1 });
    const failed = provider('cursor', {
      message: 'Sign in to Cursor',
      status: 'unavailable',
      windows: [],
    });
    assert.deepEqual(
      mergeProviders([old], [failed], { now: NOW, slow: true }),
      [failed],
    );
  });

  test('an unavailable provider with no readings shows its message', () => {
    const failed = provider('cursor', {
      message: 'Sign in to Cursor',
      status: 'unavailable',
      windows: [],
    });
    assert.deepEqual(mergeProviders([], [failed], { now: NOW, slow: true }), [
      failed,
    ]);
  });

  test('other failures name the reason and keep the readings', () => {
    const merged = mergeProviders(
      [provider('copilot')],
      [
        provider('copilot', {
          message: 'Usage unavailable (HTTP 500)',
          status: 'unavailable',
          windows: [],
        }),
      ],
      { now: NOW, slow: true },
    );
    assert.equal(
      merged[0].message,
      'Usage unavailable (HTTP 500) · last known',
    );
  });

  test('a provider missing from one refresh is kept as stale', () => {
    const merged = mergeProviders(
      [provider('claude'), provider('codex')],
      [provider('claude')],
      {
        now: NOW,
        slow: true,
      },
    );
    assert.deepEqual(
      merged.map((p) => [p.id, p.stale]),
      [
        ['claude', false],
        ['codex', true],
      ],
    );
  });

  test('a provider missing for too long is dropped', () => {
    const old = provider('codex', { updatedAt: NOW - KEEP_MISSING_MS - 1 });
    assert.deepEqual(mergeProviders([old], [], { now: NOW, slow: true }), []);
  });

  test('a missing provider without readings is dropped', () => {
    const old = provider('cursor', { status: 'unavailable', windows: [] });
    assert.deepEqual(mergeProviders([old], [], { now: NOW, slow: true }), []);
  });

  test('quick refreshes keep Antigravity as it was', () => {
    const old = provider('antigravity', {
      updatedAt: NOW - KEEP_MISSING_MS * 2,
    });
    assert.deepEqual(mergeProviders([old], [], { now: NOW, slow: false }), [
      old,
    ]);
  });
});

test('isStale after ten minutes without a reading', () => {
  assert.equal(isStale(0, NOW), false);
  assert.equal(isStale(NOW - 60_000, NOW), false);
  assert.equal(isStale(NOW - 11 * 60_000, NOW), true);
});

test('staleCount counts stale providers', () => {
  assert.equal(staleCount([provider('a', { stale: true }), provider('b')]), 1);
});

test('levelOf thresholds', () => {
  assert.equal(levelOf(10), 'low');
  assert.equal(levelOf(20), 'low');
  assert.equal(levelOf(30), 'mid');
  assert.equal(levelOf(45), 'mid');
  assert.equal(levelOf(46), 'ok');
});

test('tightest ignores windows that already reset', () => {
  const p = provider('claude', {
    windows: [
      { remaining: 5, resetsAt: NOW - 1_000 },
      { remaining: 40, resetsAt: NOW + 1_000 },
      { remaining: 70, resetsAt: null },
    ],
  });
  assert.equal(tightest(p, NOW), 40);
  assert.equal(tightest(provider('x', { windows: [] }), NOW), null);
});

test('pace places the even-burn mark', () => {
  const w = { durationSec: 100, resetsAt: NOW + 25_000 };
  assert.equal(pace(w, NOW), 25);
  assert.equal(pace({ durationSec: 100, resetsAt: NOW + 99_500 }, NOW), null);
  assert.equal(pace({ durationSec: null, resetsAt: NOW }, NOW), null);
});

test('sortProviders orders by name, case-insensitively, without mutating', () => {
  const list = [
    provider('b', { name: 'codex' }),
    provider('a', { name: 'Antigravity' }),
    provider('c', { name: 'Claude' }),
  ];
  assert.deepEqual(
    sortProviders(list).map((p) => p.name),
    ['Antigravity', 'Claude', 'codex'],
  );
  assert.equal(list[0].name, 'codex');
});

test('cachedProviders keeps only well-formed entries', () => {
  assert.deepEqual(cachedProviders(null), []);
  assert.deepEqual(
    cachedProviders({
      providers: [provider('a'), { id: 1 }, null, { id: 'b' }],
    }).map((p) => p.id),
    ['a'],
  );
});

const limit = (id, remaining) => ({ id, remaining, resetsAt: null });

test('foldFull folds two or more full limits into one line', () => {
  const w = limit;
  assert.deepEqual(foldFull([w('a', 100), w('b', 40)], NOW).full, []);
  const some = foldFull([w('a', 100), w('b', 100), w('c', 40)], NOW);
  assert.deepEqual(
    some.full.map((x) => x.id),
    ['a', 'b'],
  );
  assert.deepEqual(
    some.shown.map((x) => x.id),
    ['c'],
  );
  const all = foldFull([w('a', 100), w('b', 99.7)], NOW);
  assert.deepEqual(all.shown, []);
  assert.equal(all.full.length, 2);
  const reset = { id: 'r', remaining: 100, resetsAt: NOW - 1 };
  assert.equal(foldFull([reset, w('a', 100)], NOW).full.length, 0);
});

test('sortProviders puts cards with nothing to show last, then by account', () => {
  const card = (id, overrides) =>
    provider(id, { name: 'Claude', ...overrides });
  const sorted = sortProviders([
    card('c', { account: 'Zed' }),
    card('x', { account: 'Acme', status: 'unavailable', windows: [] }),
    card('a', { account: 'Acme' }),
    provider('codex', { name: 'Codex' }),
  ]);
  assert.deepEqual(
    sorted.map((p) => p.id),
    ['a', 'c', 'codex', 'x'],
  );
});
