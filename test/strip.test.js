import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  chipLabel,
  chipValue,
  chipWidth,
  fitChips,
  stripCards,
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
  const opencode = chipCard('opencode', [
    lim('5-hour', 2, 18_000),
    lim('Weekly', 94, 604_800),
    lim('Monthly', 0, 2_592_000),
  ]);
  assert.equal(chipValue(opencode, 'weekly', NOW), 0);
  const reset = chipCard('r', [{ ...lim('5-hour', 5), resetsAt: NOW - 1 }]);
  assert.equal(chipValue(reset, 'lowest', NOW), null);
  const broken = chipCard('b', [lim('Weekly', null), lim('5-hour', 40)]);
  assert.equal(chipValue(broken, 'lowest', NOW), 40);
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
