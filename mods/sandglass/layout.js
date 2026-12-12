// The palette's "Toggle Sandglass" runs `layout.toggle {id: "sandglass"}`, so
// the block showing this mod needs that id. Herdr gives a block it docks on
// first install a generated id; this renames it once. Herdr docks a new mod
// only on a personal layout, so the panel can also add its own block.

const childrenOf = (node) => [
  ...(Array.isArray(node?.children) ? node.children : []),
  ...(Array.isArray(node?.floating) ? node.floating : []),
];

// The panel's block: one showing the mod that isn't the status-bar strip.
const isPanel = (node, mod) =>
  node.content?.mod === mod && node.content?.props?.button !== true;

const walk = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const child of childrenOf(node)) walk(child, visit);
};

// The layout with the mod's block renamed to `id`, or null when nothing needs
// to change: no block shows the mod, it already has the id, or another node
// uses the id.
export const withBlockId = (tree, mod, id) => {
  let block = null;
  let taken = false;
  walk(tree, (node) => {
    if (node.id === id) taken = true;
    if (!block && isPanel(node, mod)) block = node;
  });
  if (!block || taken) return null;

  const rename = (node) => {
    if (!node || typeof node !== 'object') return node;
    const out = { ...node };
    if (node === block) out.id = id;
    if (Array.isArray(node.children)) out.children = node.children.map(rename);
    if (Array.isArray(node.floating)) out.floating = node.floating.map(rename);
    return out;
  };
  return rename(tree);
};

// Layouts Herdr ships and replaces on every start; `layout.set` changes only
// their clicks, so a block is added to a personal copy instead.
const SHIPPED = new Set(['main', 'terminals', 'win98']);

export const isShipped = (name = '') => SHIPPED.has(String(name));

// The personal copy's name for a shipped layout.
export const copyName = (name) => `${name}-sandglass`;

// The id of the first block showing the mod, '' when it has none, or null
// when no block shows it.
export const blockIdOf = (tree, mod) => {
  let id = null;
  walk(tree, (node) => {
    if (id === null && isPanel(node, mod)) id = String(node.id ?? '');
  });
  return id;
};

export const hasBlock = (tree, mod) => blockIdOf(tree, mod) !== null;

// The status-bar strip's own `show` prop ("weekly" or "lowest"), or null
// when its block sets none (or the layout has no strip).
export const stripShowProp = (tree, mod) => {
  let shown = null;
  walk(tree, (node) => {
    const content = node.content;
    if (
      shown !== null ||
      content?.mod !== mod ||
      content.props?.button !== true
    )
      return;
    const value = content.props.show;
    if (value === 'weekly' || value === 'lowest') shown = value;
  });
  return shown;
};

export const hasNode = (tree, id) => {
  let found = false;
  walk(tree, (node) => {
    if (node.id === id) found = true;
  });
  return found;
};

// The block the README describes: 300 px on the right of the work area.
const panelBlock = (mod, id) => ({
  background: 'chrome',
  border: { color: 'border', width: 1 },
  content: { mod },
  id,
  max: 420,
  min: 250,
  radius: 10,
  size: { px: 300 },
  type: 'block',
});

// Where the panel goes: the row holding the terminals (`work-body` in Herdr's
// main layout), else a row holding a block that shows no mod (terminals),
// else the root row.
const targetRow = (tree) => {
  let byId = null;
  let byMain = null;
  walk(tree, (node) => {
    if (node.type !== 'row' || !Array.isArray(node.children)) return;
    if (!byId && node.id === 'work-body') byId = node;
    if (
      !byMain &&
      node.children.some(
        (child) => child.type === 'block' && !child.content?.mod,
      )
    ) {
      byMain = node;
    }
  });
  if (byId ?? byMain) return byId ?? byMain;
  return tree?.type === 'row' && Array.isArray(tree.children) ? tree : null;
};

// The layout with the mod's block added at the right end of the work row, or
// null when it already has one, the id is taken, or there is no row for it.
export const withBlockAdded = (tree, mod, id) => {
  if (hasBlock(tree, mod)) return null;
  let taken = false;
  walk(tree, (node) => {
    if (node.id === id) taken = true;
  });
  const row = taken ? null : targetRow(tree);
  if (!row) return null;

  const add = (node) => {
    if (!node || typeof node !== 'object') return node;
    const out = { ...node };
    if (Array.isArray(node.children)) out.children = node.children.map(add);
    if (Array.isArray(node.floating)) out.floating = node.floating.map(add);
    if (node === row) out.children = [...out.children, panelBlock(mod, id)];
    return out;
  };
  return add(tree);
};

// The status-bar button: a small copy of the mod showing the lowest limit,
// beside Herdr's status bar at the bottom of the work column.
const STATUS_MOD = 'workspace-status';

const buttonBlock = (mod, id) => ({
  content: { mod, props: { button: true } },
  id,
  size: { px: 64 },
  type: 'block',
});

// The layout with the button beside the status bar (the bar and the button
// share a new row of the bar's height), or null when the id is taken or there
// is no status bar in a column.
export const withButtonAdded = (tree, mod, id) => {
  let taken = false;
  let bar = null;
  walk(tree, (node) => {
    if (node.id === id) taken = true;
    if (bar || node.type !== 'column') return;
    bar =
      childrenOf(node).find(
        (child) => child?.type === 'block' && child.content?.mod === STATUS_MOD,
      ) ?? null;
  });
  if (taken || !bar) return null;

  const place = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (node === bar) {
      return {
        children: [{ ...bar, size: { weight: 1 } }, buttonBlock(mod, id)],
        id: `${id}-row`,
        resizable: false,
        size: bar.size,
        type: 'row',
      };
    }
    const out = { ...node };
    if (Array.isArray(node.children)) out.children = node.children.map(place);
    if (Array.isArray(node.floating)) out.floating = node.floating.map(place);
    return out;
  };
  return place(tree);
};
