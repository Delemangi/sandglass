import assert from 'node:assert/strict';
import { test } from 'node:test';

import { withBlockId } from '../mods/sandglass/layout.js';

const tree = (blockId, extra = []) => ({
  children: [
    { content: { tab: 'active' }, id: 'main', type: 'block' },
    { content: { mod: 'sandglass' }, id: blockId, size: { px: 300 } },
    ...extra,
  ],
  id: 'root',
  type: 'row',
});

test('a generated block id is renamed and the rest is kept', () => {
  const before = tree('b12');
  const after = withBlockId(before, 'sandglass', 'sandglass');
  assert.equal(after.children[1].id, 'sandglass');
  assert.deepEqual(after.children[1].size, { px: 300 });
  assert.deepEqual(after.children[0], before.children[0]);
  assert.equal(before.children[1].id, 'b12');
});

test('nothing changes when the id is already right, taken or the mod is absent', () => {
  assert.equal(withBlockId(tree('sandglass'), 'sandglass', 'sandglass'), null);
  assert.equal(
    withBlockId(
      tree('b12', [{ id: 'sandglass', type: 'block' }]),
      'sandglass',
      'sandglass',
    ),
    null,
  );
  assert.equal(
    withBlockId({ children: [], id: 'root' }, 'sandglass', 'sandglass'),
    null,
  );
});

test('a floating block is found too', () => {
  const after = withBlockId(
    { floating: [{ content: { mod: 'sandglass' }, id: 'f1' }], id: 'root' },
    'sandglass',
    'sandglass',
  );
  assert.equal(after.floating[0].id, 'sandglass');
});
