// The palette's "Toggle Sandglass" runs `layout.toggle {id: "sandglass"}`, so
// the block showing this mod needs that id. Herdr gives a block it docks on
// first install a generated id; this renames it once.

const childrenOf = (node) => [
  ...(Array.isArray(node?.children) ? node.children : []),
  ...(Array.isArray(node?.floating) ? node.floating : []),
];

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
    if (!block && node.content?.mod === mod) block = node;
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
