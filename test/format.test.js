import assert from 'node:assert/strict';
import test from 'node:test';

import { ago, resetIn } from '../mods/agent-usage/format.js';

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
