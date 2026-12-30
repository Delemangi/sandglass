import assert from 'node:assert/strict';
import test from 'node:test';

import { ago, backAt, resetIn } from '../mods/sandglass/format.js';

test('ago never shows 0m', () => {
  const now = Date.parse('2026-11-29T20:00:00Z');
  assert.equal(ago(now - 10_000, now), 'just now');
  assert.equal(ago(now - 45_000, now), 'just now');
  assert.equal(ago(now - 61_000, now), '1m ago');
  assert.equal(ago(now - 2 * 3_600_000, now), '2h ago');
  assert.equal(ago(now - 2 * 86_400_000, now), '2d ago');
});

test('resetIn is short and readable', () => {
  const now = Date.parse('2026-11-29T20:00:00Z');
  assert.equal(resetIn(now + 90_000, now), '2m');
  assert.equal(resetIn(now + 3 * 3_600_000 + 12 * 60_000, now), '3h 12m');
  assert.equal(resetIn(now + 4 * 86_400_000 + 2 * 3_600_000, now), '4d 2h');
  assert.equal(resetIn(now - 1, now), 'reset');
  assert.equal(resetIn(null, now), '');
});

test('backAt names the clock time, then the day, then the date', () => {
  const now = new Date(2_026, 11, 4, 20, 0).getTime();
  const at = (day, hour, minute) =>
    backAt(new Date(2_026, 11, day, hour, minute).getTime(), now);
  assert.equal(at(4, 22, 40), '22:40');
  assert.equal(at(5, 9, 5), 'Sat 09:05');
  assert.equal(at(10, 9, 0), 'Thu 09:00');
  assert.equal(at(20, 9, 0), 'Dec 20');
  assert.equal(backAt(null, now), '');
});

test('resetIn turns to hours at the full hour', () => {
  assert.equal(resetIn(3_560_000, 0), '59m');
  assert.equal(resetIn(3_590_000, 0), '1h 0m');
});
