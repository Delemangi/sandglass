import assert from 'node:assert/strict';
import { test } from 'node:test';

import { keepPlaces, savedOrder } from '../mods/sandglass/drag.js';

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

test('cards that only say what is wrong keep their places, unless dragged', () => {
  const last = new Set(['x', 'y']);
  const saved = ['x', 'a', 'y', 'b'];
  // Drawn after the others, in their saved order.
  const shown = ['a', 'b', 'x', 'y'];
  const drag = (from, to, order = saved) =>
    savedOrder({ from, last, saved: order, shown, to });
  assert.deepEqual(drag('b', 'a'), ['x', 'b', 'a', 'y']);
  // One past the other, both ways, saved before or not.
  assert.deepEqual(drag('y', 'x'), ['y', 'x', 'a', 'b']);
  assert.deepEqual(drag('x', 'y'), ['a', 'y', 'x', 'b']);
  assert.deepEqual(drag('y', 'x', []), ['a', 'b', 'y', 'x']);
  assert.equal(drag('b', 'gone'), null);
});
