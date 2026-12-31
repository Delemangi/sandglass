import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  cachedProviders,
  isOldReading,
  isReadDue,
  isSpent,
  isStale,
  KEEP_MISSING_MS,
  levelOf,
  liveWindows,
  mergeProgram,
  mergeProviders,
  pace,
  runsOutIn,
  settleRenewals,
  sortProviders,
  spentUntil,
  staleCount,
  tightest,
  tightestWindow,
  unusedAtReset,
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
          message: 'Rate limited; next try at 22:40',
          status: 'unavailable',
          windows: [],
        }),
      ],
      { now: NOW, slow: true },
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0].stale, true);
    assert.deepEqual(merged[0].windows, old.windows);
    assert.equal(
      merged[0].message,
      'Rate limited; next try at 22:40 · last known',
    );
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

  describe('an unavailable provider with an old reading', () => {
    const HOUR = 3_600_000;
    const limits = [
      { id: 'a', label: '5-hour', remaining: 40, resetsAt: NOW - HOUR },
      { id: 'b', label: 'Weekly', remaining: 0, resetsAt: NOW + 48 * HOUR },
    ];
    const old = provider('claude', {
      account: 'a@example.com',
      accountKey: 'a',
      updatedAt: NOW - 6 * HOUR,
      windows: limits,
    });
    const merge = (patch) =>
      mergeProviders(
        [old],
        [
          provider('claude', {
            account: 'a@example.com',
            message: 'Login expired',
            status: 'unavailable',
            windows: [],
            ...patch,
          }),
        ],
        { now: NOW, slow: true },
      )[0];

    test('keeps the limits that have not reset', () => {
      const card = merge({});
      assert.deepEqual(card.windows, [limits[1]]);
      assert.equal(card.stale, true);
      assert.equal(card.updatedAt, NOW - 6 * HOUR);
    });

    test('goes by the account id where the label differs', () => {
      const card = merge({ account: 'work', accountKey: 'a' });
      assert.deepEqual(card.windows, [limits[1]]);
    });

    test('drops them for another account, or without a plan', () => {
      assert.deepEqual(merge({ account: 'b@example.com' }).windows, []);
      assert.deepEqual(merge({ accountKey: 'other' }).windows, []);
      assert.deepEqual(merge({ planless: true }).windows, []);
    });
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

  test("a program's older saved copy doesn't replace a newer reading", () => {
    const MIN = 60_000;
    const old = provider('claude', {
      status: 'ok',
      updatedAt: NOW - 5 * MIN,
      windows: [{ id: 's', remaining: 10, resetsAt: NOW + 60 * MIN }],
    });
    const copy = (age) => ({
      ...old,
      cached: true,
      renew: { dir: '' },
      updatedAt: NOW - age * MIN,
      windows: [{ id: 's', remaining: 70, resetsAt: NOW + 60 * MIN }],
    });
    const merge = (card, now = NOW) =>
      mergeProviders([old], [card], { now, slow: true })[0];
    const kept = merge(copy(110));
    assert.equal(kept.windows[0].remaining, 10);
    assert.equal(kept.stale, true);
    assert.deepEqual(kept.renew, { dir: '' });
    assert.equal(merge(copy(1)).windows[0].remaining, 70);
    // Another account's, or one whose limits have all reset, gives way.
    const other = { ...copy(110), accountKey: 'b' };
    const mine = { ...old, accountKey: 'a' };
    const [shown] = mergeProviders([mine], [other], { now: NOW, slow: true });
    assert.equal(shown.windows[0].remaining, 70);
    assert.equal(merge(copy(110), NOW + 61 * MIN).windows[0].remaining, 70);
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
  assert.equal(
    staleCount([provider('a', { stale: true }), provider('b')], NOW),
    1,
  );
  // A used-up card's old 0% still holds, until its limit resets.
  const spent = provider('c', {
    stale: true,
    windows: [{ id: 'w', remaining: 0, resetsAt: NOW + 60_000 }],
  });
  assert.equal(staleCount([spent], NOW), 0);
  assert.equal(staleCount([spent], NOW + 120_000), 1);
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

test('tightestWindow names the limit and skips missing readings', () => {
  const p = provider('opencode', {
    windows: [
      { label: 'Weekly', remaining: 94, resetsAt: null },
      { label: 'Monthly', remaining: 0, resetsAt: NOW + 1_000 },
      { label: 'Broken', remaining: null, resetsAt: null },
    ],
  });
  assert.equal(tightestWindow(p, NOW).label, 'Monthly');
  assert.equal(tightest(p, NOW), 0);
  assert.equal(tightestWindow({ id: 'none' }, NOW), null);
});

describe('isSpent', () => {
  const later = NOW + 1_000;
  const spent = (windows, extra = {}) =>
    isSpent(provider('x', { windows, ...extra }), NOW);

  test("any empty limit of the account's own spends the card", () => {
    const windows = [
      { remaining: 0, resetsAt: later },
      { remaining: 80, resetsAt: later },
    ];
    assert.equal(spent(windows), true);
    assert.equal(spent(windows, { paysOn: true }), false);
    assert.equal(spent([{ remaining: 1, resetsAt: later }]), false);
    assert.equal(spent([{ remaining: 0, resetsAt: NOW - 1 }]), false);
    assert.equal(spent([]), false);
  });

  test("one model's or lane's empty limit leaves the card usable", () => {
    const own = { remaining: 40, resetsAt: later };
    assert.equal(
      spent([own, { remaining: 0, resetsAt: later, scoped: true }]),
      false,
    );
    assert.equal(
      spent([own, { lane: 'api', remaining: 0, resetsAt: later }]),
      false,
    );
  });

  test('a card with only lanes is spent when every lane is', () => {
    const gemini = { lane: 'Gemini', remaining: 0, resetsAt: later };
    const other = { lane: 'Claude/GPT', remaining: 0, resetsAt: later };
    assert.equal(spent([gemini, other]), true);
    assert.equal(spent([gemini, { ...other, remaining: 5 }]), false);
    assert.equal(spent([gemini, other], { openLane: true }), false);
    assert.equal(spent([gemini, { ...other, resetsAt: NOW - 1 }]), false);
  });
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
const lim = (label, remaining) => ({
  durationSec: null,
  label,
  remaining,
  resetsAt: null,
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

const mergeClaude = (previous, next) =>
  mergeProgram(previous, [next], {
    now: NOW,
    program: 'claude',
    slow: true,
  });

describe('used-up cards last', () => {
  const HOUR = 3_600_000;
  const spent = (id, hours, extra = {}) =>
    provider(id, {
      windows: hours.map((h, i) => ({
        id: `${id}:${i}`,
        remaining: 0,
        resetsAt: h === null ? null : NOW + h * HOUR,
      })),
      ...extra,
    });
  const cards = [
    spent('a', [5, 50]),
    provider('b'),
    spent('c', [20]),
    provider('d', { status: 'unavailable', windows: [] }),
    spent('e', [null]),
    spent('f', [9], { paysOn: true }),
  ];
  const order = (...options) =>
    sortProviders(cards, ...options).map((p) => p.id);

  test('the first one back comes first, before cards needing attention', () => {
    assert.deepEqual(order([], NOW), ['b', 'f', 'c', 'a', 'e', 'd']);
    assert.deepEqual(order(), ['a', 'b', 'c', 'e', 'f', 'd']);
    // A dragged order still counts among the usable ones.
    assert.deepEqual(order(['f', 'b'], NOW).slice(0, 2), ['f', 'b']);
  });

  test('a card is back when all its empty limits are, or one lane is', () => {
    assert.equal(spentUntil(cards[0], NOW), NOW + 50 * HOUR);
    assert.equal(spentUntil(cards[1], NOW), null);
    assert.equal(spentUntil(cards[4], NOW), null);
    const lane = (name, hours) => ({
      lane: name,
      remaining: 0,
      resetsAt: NOW + hours * HOUR,
    });
    const lanes = { windows: [lane('x', 3), lane('x', 30), lane('y', 8)] };
    assert.equal(spentUntil(lanes, NOW), NOW + 8 * HOUR);
  });
});

describe('settleRenewals', () => {
  const expired = { id: 'a', renew: { dir: '' }, status: 'unavailable' };
  const fine = { id: 'b', status: 'ok' };

  test('a renewed card that reads again ends; one still expired failed', () => {
    const next = settleRenewals(
      new Map([
        ['a', 'reading'],
        ['b', 'reading'],
        ['c', 'running'],
      ]),
      [expired, fine],
    );
    assert.deepEqual(
      [...next],
      [
        ['a', 'failed'],
        ['c', 'running'],
      ],
    );
  });

  test('a card showing its last values can still ask for a renewal', () => {
    const old = provider('a', { program: 'claude' });
    const failed = { ...old, status: 'unavailable', windows: [] };
    const [kept] = mergeClaude([old], { ...failed, renew: { dir: '' } });
    assert.equal(kept.stale, true);
    assert.deepEqual(kept.renew, { dir: '' });
    assert.deepEqual(
      [...settleRenewals(new Map([['a', 'reading']]), [kept])],
      [['a', 'failed']],
    );
    // Another problem since: nothing to renew.
    assert.equal(mergeClaude([kept], failed)[0].renew, null);
  });

  test('an old failure clears once the card reads again', () => {
    const next = settleRenewals(new Map([['b', 'failed']]), [fine]);
    assert.equal(next.size, 0);
  });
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

test('isOldReading: stale, or read over 20 minutes ago', () => {
  const at = (minutes) => NOW - minutes * 60_000;
  assert.equal(isOldReading({ updatedAt: at(15) }, NOW), false);
  assert.equal(isOldReading({ updatedAt: at(21) }, NOW), true);
  assert.equal(isOldReading({ stale: true, updatedAt: at(1) }, NOW), true);
});

describe('unusedAtReset', () => {
  const HOUR = 3_600_000;
  const weekly = (remaining, hoursLeft) => ({
    durationSec: 7 * 24 * 3_600,
    remaining,
    resetsAt: NOW + hoursLeft * HOUR,
  });

  test('a weekly limit resetting tonight with most of it left says so', () => {
    assert.equal(unusedAtReset(weekly(62, 9), NOW), 9 * HOUR);
  });

  test('early in the week, mostly used, short limits or reset say nothing', () => {
    assert.equal(unusedAtReset(weekly(71, 5 * 24), NOW), null);
    assert.equal(unusedAtReset(weekly(20, 9), NOW), null);
    assert.equal(
      unusedAtReset(
        { durationSec: 5 * 3_600, remaining: 90, resetsAt: NOW + HOUR },
        NOW,
      ),
      null,
    );
    assert.equal(unusedAtReset(weekly(62, -1), NOW), null);
    assert.equal(unusedAtReset({ remaining: 90 }, NOW), null);
  });
});

test('isReadDue: five minutes after the last read', () => {
  const minute = 60_000;
  const due = (at) => isReadDue(at, NOW);
  assert.equal(due(0), true);
  assert.equal(due(NOW - 4 * minute), false);
  assert.equal(due(NOW - 5 * minute), true);
  // The clock was set back.
  assert.equal(due(NOW + minute), true);
});
