import assert from 'node:assert/strict';
import { test } from 'node:test';

import { backAt, percent } from '../mods/sandglass/format.js';
import {
  chipFor,
  chipLabel,
  chipWidth,
  chipWindow,
  fitChips,
  stripCards,
  stripMaxPx,
} from '../mods/sandglass/strip.js';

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
  assert.equal(cards[0].alert, null);
  assert.equal(cards[0].updatedAt, NOW - 60_000);
  assert.deepEqual(Object.keys(cards[0].windows[0]).toSorted(), [
    'durationSec',
    'label',
    'lane',
    'remaining',
    'resetsAt',
    'scoped',
  ]);
});

test('chipFor shows the lowest, or the lowest of a week or longer', () => {
  const c = chipCard('claude', [
    lim('5-hour', 45.4, 18_000),
    lim('Weekly', 73, 604_800),
    lim('Wk · Fable', 90),
  ]);
  assert.equal(chipFor(c, 'lowest', NOW)?.value, 45);
  assert.equal(chipFor(c, 'weekly', NOW)?.value, 73);
  const monthly = chipCard('opencode', [lim('Monthly', 15, 2_592_000)]);
  assert.equal(chipFor(monthly, 'weekly', NOW)?.value, 15);
  const opencode = chipCard('opencode', [
    lim('5-hour', 2, 18_000),
    lim('Weekly', 94, 604_800),
    lim('Monthly', 0, 2_592_000),
  ]);
  assert.equal(chipFor(opencode, 'weekly', NOW)?.value, 0);
  assert.equal(chipWindow(opencode, 'weekly', NOW).label, 'Monthly');
  assert.equal(chipWindow(opencode, 'lowest', NOW).label, 'Monthly');
  assert.equal(chipWindow(c, 'weekly', NOW).label, 'Weekly');
  const reset = chipCard('r', [{ ...lim('5-hour', 5), resetsAt: NOW - 1 }]);
  assert.equal(chipFor(reset, 'lowest', NOW), null);
  assert.equal(chipWindow(reset, 'lowest', NOW), null);
  const broken = chipCard('b', [lim('Weekly', null), lim('5-hour', 40)]);
  assert.equal(chipFor(broken, 'lowest', NOW)?.value, 40);
});

test("chipFor's weekly number skips one model's limit beside the account's", () => {
  const desktop = chipCard('claude-desktop', [
    lim('Weekly', 46, 604_800),
    { ...lim('Weekly · Fable', 0, 604_800), scoped: true },
  ]);
  assert.equal(chipFor(desktop, 'weekly', NOW)?.value, 46);
  assert.equal(chipFor(desktop, 'lowest', NOW)?.value, 0);
  const only = chipCard('c', [
    lim('5-hour', 50, 18_000),
    { ...lim('Weekly · Opus', 10, 604_800), scoped: true },
  ]);
  assert.equal(chipFor(only, 'weekly', NOW)?.value, 10);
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

const EXPIRED = 'Login expired';

test('stripCards keeps a card that only says what is wrong', () => {
  const cards = stripCards([
    provider('a', { name: 'Codex' }),
    provider('claude', {
      message: EXPIRED,
      name: 'Claude',
      status: 'unavailable',
      windows: [],
    }),
    provider('old', {
      message: 'Rate limited; showing last known values',
      name: 'Cursor',
      stale: true,
    }),
  ]);
  assert.deepEqual(
    cards.map((c) => [c.id, c.alert]),
    [
      ['a', null],
      ['old', null],
      ['claude', EXPIRED],
    ],
  );
});

test('chipFor gives the number and its limit, an alert, or nothing', () => {
  const opencode = {
    ...chipCard('opencode', [
      lim('Weekly', 94, 604_800),
      lim('Monthly', 0, 2_592_000),
    ]),
    updatedAt: NOW - 60_000,
  };
  assert.deepEqual(chipFor(opencode, 'weekly', NOW), {
    alert: null,
    back: null,
    shown: 'Monthly',
    spent: true,
    stale: false,
    value: 0,
  });
  const old = { ...opencode, updatedAt: NOW - 21 * 60_000 };
  assert.equal(chipFor(old, 'weekly', NOW).stale, true);
  // A last bit under 1% is not 0.
  const bit = { ...opencode, windows: [{ label: 'Weekly', remaining: 0.2 }] };
  assert.equal(percent(chipFor(bit, 'lowest', NOW).value), '<1%');
  const most = chipCard('cursor', [lim('Included', 99.92, 2_592_000)]);
  assert.equal(percent(chipFor(most, 'lowest', NOW).value), '>99%');
  assert.deepEqual(
    [0, 0.4, 99.4, 99.5, 100].map((left) => percent(left)),
    ['0%', '<1%', '99%', '>99%', '100%'],
  );
  const marked = { ...opencode, stale: true };
  assert.equal(chipFor(marked, 'weekly', NOW).stale, true);
  const expired = { ...chipCard('claude', []), alert: EXPIRED };
  assert.deepEqual(chipFor(expired, 'lowest', NOW), {
    alert: EXPIRED,
    back: null,
    shown: null,
    spent: false,
    stale: false,
    value: null,
  });
  assert.equal(chipFor(chipCard('none', []), 'lowest', NOW), null);
});

test('a used-up card says when it is back; one that can still be used, 0%', () => {
  const resetsAt = NOW + 51 * 3_600_000;
  const weekly = { ...lim('Weekly', 0, 604_800), resetsAt };
  const used = chipCard('claude', [lim('5-hour', 100, 18_000), weekly]);
  const back = backAt(resetsAt, NOW);
  assert.equal(chipFor(used, 'lowest', NOW).back, back);
  assert.equal(chipFor({ ...used, paysOn: true }, 'lowest', NOW).back, null);
  const oneModel = chipCard('claude', [
    lim('Weekly', 40, 604_800),
    { ...weekly, scoped: true },
  ]);
  assert.equal(chipFor(oneModel, 'lowest', NOW).back, null);
  // The panel shares what this needs, and the strip makes room for it.
  const [shared] = stripCards([provider('a', { ...used, paysOn: true })]);
  assert.equal(shared.paysOn, true);
  const chip = { back, label: null, value: 0, warn: false };
  assert.ok(
    fitChips([chip], 500).width >
      fitChips([{ ...chip, back: null }], 500).width,
  );
});

test('fitChips keeps an alert over any number', () => {
  const chips = [
    { id: 'a', value: 5 },
    { alert: EXPIRED, id: 'b', value: null },
  ];
  const width = fitChips(chips, 1_000).width;
  assert.deepEqual(
    fitChips(chips, width - 1).chips.map((c) => c.id),
    ['b'],
  );
});

test('stripCards names a WSL card WSL, and two of them by their folders', () => {
  const one = stripCards([
    stripCard('claude', 'claude', 'CC Red · Red'),
    {
      ...stripCard('claude-wsl-ubuntu', 'claude', 'WSL · Acme'),
      wsl: 'Ubuntu',
    },
  ]);
  assert.deepEqual(
    one.map((c) => c.label),
    ['Red', 'WSL'],
  );
  const two = stripCards([
    { ...stripCard('a', 'claude', 'WSL · .claude-work'), wsl: 'Ubuntu' },
    { ...stripCard('b', 'claude', 'WSL · .claude'), wsl: 'Ubuntu' },
  ]);
  assert.deepEqual(
    two.map((c) => c.label),
    ['work', 'claude'],
  );
});

test('a card that can only be waited for has no chip', () => {
  const wrong = { message: 'Rate limited', status: 'unavailable', windows: [] };
  const cards = stripCards([
    provider('a', { ...wrong, account: 'Red' }),
    provider('b', { ...wrong, account: 'Blue', waiting: true }),
  ]);
  // The other card keeps its name.
  assert.deepEqual(
    cards.map((c) => [c.id, c.label]),
    [['a', 'Red']],
  );
});

test('fitChips keeps an account to go on with where another is used up', () => {
  const chips = [
    { id: 'claude-3', program: 'claude', value: 95 },
    {
      back: 'Fri 23:00',
      id: 'claude-2',
      program: 'claude',
      spent: true,
      value: 0,
    },
    { id: 'codex', program: 'codex', value: 94 },
    { id: 'opencode', program: 'opencode', value: 28 },
  ];
  const fitted = (px) => fitChips(chips, px).chips.map((c) => c.id);
  const { width } = fitChips(chips, 1_000);
  assert.deepEqual(fitted(width - 1), ['claude-3', 'claude-2', 'opencode']);
  // One model's empty limit leaves the account usable.
  const usable = chips.map((c) => ({ ...c, spent: false }));
  assert.ok(
    fitChips(usable, width - 1).chips.every((c) => c.id !== 'claude-3'),
  );
  // With nothing else to drop, the used-up one says more.
  assert.deepEqual(fitted(10), ['claude-2']);
});

test('chipWidth is close to what Herdr draws', () => {
  // Measured on Windows, without the icon and its gap.
  const drawn = [
    ['Fri 23:00', 51],
    [91, 21],
    [28, 24],
    [99.5, 30],
  ];
  for (const [value, px] of drawn) {
    const width = chipWidth(value) - 17;
    assert.ok(Math.abs(width - px) <= 5, `${value}: ${width}, drawn ${px}`);
  }
});

test('stripMaxPx grows with the window', () => {
  assert.equal(stripMaxPx(0), 560);
  assert.equal(stripMaxPx(1_280), 560);
  assert.equal(stripMaxPx(2_560), 1_024);
});
