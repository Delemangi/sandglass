import assert from 'node:assert/strict';
import { test } from 'node:test';

import { keepPlaces } from '../mods/sandglass/drag.js';

test('reordering keeps the places of the cards not shown', () => {
  // Shown a, c, d; dragged to d, a, c.
  assert.deepEqual(keepPlaces(['a', 'b', 'c', 'd'], ['d', 'a', 'c']), [
    'd',
    'a',
    'b',
    'c',
  ]);
  // The first ones stay first, and neighbours stay together.
  assert.deepEqual(keepPlaces(['x', 'y', 'a', 'b'], ['b', 'a']), [
    'x',
    'y',
    'b',
    'a',
  ]);
  // New cards, and no saved order yet.
  assert.deepEqual(keepPlaces(['a'], ['new', 'a']), ['new', 'a']);
  assert.deepEqual(keepPlaces([], ['b', 'a']), ['b', 'a']);
});
