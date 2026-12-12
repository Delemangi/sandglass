import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  blockIdOf,
  copyName,
  hasBlock,
  hasNode,
  isShipped,
  stripShowProp,
  withBlockAdded,
  withBlockId,
  withButtonAdded,
} from '../mods/sandglass/layout.js';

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

// Herdr's shipped main layout, cut down to the nodes that matter here.
const mainLayout = () => ({
  children: [
    { id: 'sidebar', type: 'column' },
    {
      children: [
        { content: { mod: 'tabs' }, id: 'tabs', type: 'block' },
        {
          children: [
            { id: 'main', type: 'block' },
            { id: 'panel', type: 'column' },
          ],
          id: 'work-body',
          type: 'row',
        },
      ],
      id: 'work',
      type: 'column',
    },
  ],
  id: 'root',
  type: 'row',
});

test('the panel is added at the right end of the work row', () => {
  const after = withBlockAdded(mainLayout(), 'sandglass', 'sandglass');
  const row = after.children[1].children[1];
  assert.deepEqual(
    row.children.map((node) => node.id),
    ['main', 'panel', 'sandglass'],
  );
  assert.deepEqual(row.children[2].content, { mod: 'sandglass' });
  assert.equal(hasBlock(after, 'sandglass'), true);
});

test('a layout with the panel, or with the id taken, is left alone', () => {
  const docked = withBlockAdded(mainLayout(), 'sandglass', 'sandglass');
  assert.equal(withBlockAdded(docked, 'sandglass', 'sandglass'), null);
  const taken = mainLayout();
  taken.children[0].id = 'sandglass';
  assert.equal(withBlockAdded(taken, 'sandglass', 'sandglass'), null);
});

test('without a work-body row, the row holding the terminals is used', () => {
  const layout = {
    children: [
      { id: 'side', type: 'column' },
      { id: 'term', type: 'block' },
    ],
    id: 'top',
    type: 'row',
  };
  const after = withBlockAdded(layout, 'sandglass', 'sandglass');
  assert.equal(after.children.at(-1).id, 'sandglass');
});

test("only Herdr's own layouts need a personal copy", () => {
  assert.equal(isShipped('main'), true);
  assert.equal(isShipped('main-panels'), false);
  assert.equal(copyName('main'), 'main-sandglass');
});

test('blockIdOf names the Sandglass block, if any', () => {
  const layoutTree = {
    children: [{ content: { mod: 'sandglass' }, id: 'sg', type: 'block' }],
    type: 'row',
  };
  assert.equal(blockIdOf(layoutTree, 'sandglass'), 'sg');
  assert.equal(blockIdOf(layoutTree, 'other'), null);
});

test('a row of terminal blocks counts as the work row', () => {
  const terminals = {
    children: [{ content: { terminal: 't7' }, id: 't', type: 'block' }],
    id: 'main',
    type: 'row',
  };
  const layoutTree = {
    children: [
      { content: { mod: 'nav' }, id: 'side', type: 'block' },
      terminals,
    ],
    id: 'root',
    type: 'row',
  };
  const added = withBlockAdded(layoutTree, 'sandglass', 'sandglass');
  assert.equal(added.children[1].children.at(-1).id, 'sandglass');
  assert.equal(added.children.length, 2);
});

test('the button goes beside the status bar, once', () => {
  const status = {
    content: { mod: 'workspace-status' },
    id: 'status',
    size: { px: 28 },
    type: 'block',
  };
  const layoutTree = {
    children: [
      {
        children: [{ id: 'main', type: 'block' }, status],
        id: 'work',
        type: 'column',
      },
    ],
    id: 'root',
    type: 'row',
  };
  const added = withButtonAdded(layoutTree, 'sandglass', 'sandglass-button');
  const row = added.children[0].children[1];
  assert.deepEqual(row.size, { px: 28 });
  assert.equal(row.type, 'row');
  assert.deepEqual(row.children[0].size, { weight: 1 });
  assert.deepEqual(row.children[1].content, {
    mod: 'sandglass',
    props: { button: true },
  });
  assert.equal(withButtonAdded(added, 'sandglass', 'sandglass-button'), null);
  assert.equal(
    withButtonAdded({ id: 'root', type: 'row' }, 'sandglass', 'b'),
    null,
  );
});

test('the status-bar strip is not taken for the panel', () => {
  const strip = {
    content: { mod: 'sandglass', props: { button: true } },
    id: 'sandglass-button',
    type: 'block',
  };
  const layoutTree = {
    children: [strip, { id: 'main', type: 'block' }],
    id: 'root',
    type: 'row',
  };
  assert.equal(blockIdOf(layoutTree, 'sandglass'), null);
  assert.equal(hasBlock(layoutTree, 'sandglass'), false);
  assert.equal(withBlockId(layoutTree, 'sandglass', 'sandglass'), null);
  const panel = { content: { mod: 'sandglass' }, id: 'p', type: 'block' };
  const both = { ...layoutTree, children: [strip, panel] };
  assert.equal(blockIdOf(both, 'sandglass'), 'p');
});

test('hasNode finds a node by id anywhere in the tree', () => {
  const nested = {
    children: [{ children: [{ id: 'deep', type: 'block' }], type: 'column' }],
    type: 'row',
  };
  assert.ok(hasNode(nested, 'deep'));
  assert.ok(!hasNode(nested, 'missing'));
});

// A layout with the panel and a strip block with `props`.
const stripTree = (props) => ({
  children: [
    { content: { mod: 'sandglass', props: {} }, id: 'sandglass' },
    { content: { mod: 'sandglass', props }, id: 'sandglass-button' },
  ],
});

test("stripShowProp reads the strip block's own `show` prop", () => {
  assert.equal(
    stripShowProp(stripTree({ button: true, show: 'weekly' }), 'sandglass'),
    'weekly',
  );
  assert.equal(stripShowProp(stripTree({ button: true }), 'sandglass'), null);
  assert.equal(
    stripShowProp(stripTree({ button: true, show: 'odd' }), 'sandglass'),
    null,
  );
  assert.equal(stripShowProp({ children: [] }, 'sandglass'), null);
});
