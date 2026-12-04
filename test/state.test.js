import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  cachedProviders,
  chipLabel,
  chipValue,
  chipWidth,
  fitChips,
  isStale,
  KEEP_MISSING_MS,
  levelOf,
  liveWindows,
  mergeProgram,
  mergeProviders,
  pace,
  runsOutIn,
  sortProviders,
  staleCount,
  stripCards,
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

const chipCard = (id, windows) => ({
  account: null,
  icon: null,
  id,
  name: id,
  stale: false,
  tint: false,
  windows,
});
const lim = (label, remaining, durationSec = null) => ({
  durationSec,
  label,
  remaining,
  resetsAt: null,
});

test('stripCards keeps cards with readings, in panel order', () => {
  const cards = stripCards([
    provider('b', { name: 'Codex' }),
    provider('a', { name: 'Antigravity' }),
    provider('x', { name: 'Cursor', status: 'unavailable', windows: [] }),
  ]);
  assert.deepEqual(
    cards.map((c) => c.id),
    ['a', 'b'],
  );
  assert.deepEqual(Object.keys(cards[0].windows[0]).toSorted(), [
    'durationSec',
    'label',
    'remaining',
    'resetsAt',
  ]);
});

test('chipValue shows the lowest, or the lowest weekly limit', () => {
  const c = chipCard('claude', [
    lim('5-hour', 45.4, 18_000),
    lim('Weekly', 73, 604_800),
    lim('Wk · Fable', 90),
  ]);
  assert.equal(chipValue(c, 'lowest', NOW), 45);
  assert.equal(chipValue(c, 'weekly', NOW), 73);
  const monthly = chipCard('opencode', [lim('Monthly', 15, 2_592_000)]);
  assert.equal(chipValue(monthly, 'weekly', NOW), 15);
  const reset = chipCard('r', [{ ...lim('5-hour', 5), resetsAt: NOW - 1 }]);
  assert.equal(chipValue(reset, 'lowest', NOW), null);
  const broken = chipCard('b', [lim('Weekly', null), lim('5-hour', 40)]);
  assert.equal(chipValue(broken, 'lowest', NOW), 40);
});

test('liveWindows drops reset and unread limits', () => {
  const c = chipCard('m', [
    { ...lim('5-hour', 5), resetsAt: NOW - 1 },
    lim('Weekly', null),
    lim('Monthly', 60),
  ]);
  assert.deepEqual(
    liveWindows(c, NOW).map((w) => w.label),
    ['Monthly'],
  );
});

test('fitChips drops the healthiest chips first', () => {
  const chips = [
    { id: 'a', value: 100 },
    { id: 'b', value: 15 },
    { id: 'c', value: 45 },
  ];
  assert.equal(fitChips(chips, 1_000).chips.length, 3);
  assert.deepEqual(
    fitChips(chips, 140).chips.map((c) => c.id),
    ['b', 'c'],
  );
  assert.deepEqual(
    fitChips(chips, 10).chips.map((c) => c.id),
    ['b'],
  );
});

describe('runsOutIn', () => {
  const HOUR = 3_600_000;
  const fiveHour = (remaining, hoursLeft) => ({
    durationSec: 5 * 3_600,
    remaining,
    resetsAt: NOW + hoursLeft * HOUR,
  });

  test('a limit used faster than it lasts runs out before its reset', () => {
    // 2h in, 60% used: 40% more lasts another 1h 20m, before the 3h reset.
    assert.equal(Math.round(runsOutIn(fiveHour(40, 3), NOW) / 60_000), 80);
  });

  test('a limit on pace, empty, barely used or just started says nothing', () => {
    assert.equal(runsOutIn(fiveHour(70, 3), NOW), null);
    assert.equal(runsOutIn(fiveHour(0, 3), NOW), null);
    assert.equal(runsOutIn(fiveHour(97, 1), NOW), null);
    assert.equal(runsOutIn(fiveHour(50, 4.8), NOW), null);
    assert.equal(runsOutIn({ remaining: 10 }, NOW), null);
    // 2h in, 41% used: runs out 2m before the reset, as good as on pace.
    assert.equal(runsOutIn(fiveHour(59, 3), NOW), null);
  });
});

test('chipLabel names cards that share a provider', () => {
  assert.equal(
    chipLabel({ account: 'x@iu.org · Desktop app', id: 'claude-desktop' }),
    'Desktop',
  );
  assert.equal(chipLabel({ account: 'CC Red · Stefan Milev' }), 'Stefan');
  assert.equal(chipLabel({ account: 'me@example.com', plan: 'Pro' }), 'Pro');
  assert.equal(chipLabel({ account: 'Default · me@example.com' }), 'me');
  assert.equal(chipLabel({ account: 'Acme' }), 'Acme');
  assert.equal(chipLabel({ account: null }), null);
});

const stripCard = (id, program, account) => ({
  account,
  id,
  name: id,
  program,
  windows: [{ label: 'Weekly', remaining: 50 }],
});

test('stripCards labels only providers with several cards', () => {
  const cards = stripCards([
    stripCard('claude', 'claude', 'CC Red · Red'),
    stripCard('claude-2', 'claude', 'Acme'),
    stripCard('codex', 'codex', 'me@example.com'),
  ]);
  assert.deepEqual(
    cards.map((c) => c.label),
    ['Red', 'Acme', null],
  );
});

test('stripCards gives cards that would share a name another one', () => {
  const cards = stripCards([
    { ...stripCard('claude', 'claude', 'ana@example.com'), plan: 'Pro' },
    { ...stripCard('claude-2', 'claude', 'bo@example.com'), plan: 'Pro' },
    { ...stripCard('claude-3', 'claude', 'Acme · Ana'), plan: 'Team' },
  ]);
  assert.deepEqual(
    cards.map((c) => c.label),
    // Two Pro logins fall back to their email; the team seat keeps its person.
    ['ana', 'bo', 'Ana'],
  );
});

test('chipWidth makes room for a label and a run-out dot', () => {
  assert.ok(chipWidth(50, 'Desktop', true) > chipWidth(50) + 40);
});
