// Loads the mod's view outside Herdr, with herdr.js and gpui.js in place of
// the modules Herdr provides, and finds, reads and clicks what it draws.
import { registerHooks } from 'node:module';
import { setImmediate } from 'node:timers/promises';

const FAKES = {
  'gpui-base': './gpui.js',
  'gpui-kit': './gpui.js',
  herdr: './herdr.js',
};

/* eslint-disable unicorn/no-top-level-side-effects, unicorn/no-global-object-property-assignment -- Set up before the mod loads. */
registerHooks({
  resolve: (specifier, context, next) =>
    Object.hasOwn(FAKES, specifier)
      ? {
          shortCircuit: true,
          url: new URL(FAKES[specifier], import.meta.url).href,
        }
      : next(specifier, context),
});

const stored = new Map();
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  removeItem: (key) => stored.delete(key),
  setItem: (key, value) => stored.set(key, String(value)),
};
// No test may ask a provider.
globalThis.fetch = () => Promise.reject(new Error('offline'));
/* eslint-enable unicorn/no-top-level-side-effects, unicorn/no-global-object-property-assignment -- As before. */
export const clearStorage = () => stored.clear();

const ignore = () => null;

// What Herdr hands a listener.
export const later = {
  notify: ignore,
  // A turn of its own, so whatever it waits for can go on.
  sleep: () => setImmediate(),
  spawn: (task) => task(later),
  stop_propagation: ignore,
  timer: { every: ignore },
};

// Loads main.js anew, as when Herdr starts: its cards and its reader are
// shared by the copies `open` makes from then on.
const loads = { count: 0 };
export const start = async () => {
  loads.count += 1;
  const { default: AgentUsage } = await import(
    `../../mods/sandglass/main.js?${loads.count}`
  );
  return (props = {}) => {
    const view = new AgentUsage();
    view.init(props, later);
    return view;
  };
};

const idOf = (node) => node?.calls?.get('id') ?? null;

// An element and everything in it, in the order drawn.
const within = (node) =>
  node?.kids ? [node, ...node.kids.flatMap((kid) => within(kid))] : [node];

export const find = (node, id) =>
  within(node).find((each) => idOf(each) === id) ?? null;

export const textOf = (node) =>
  within(node)
    .filter((each) => typeof each === 'string')
    .join(' ');

export const click = (node, id, event = {}) =>
  find(node, id).calls.get('on_click')(event, later);

// The ids drawn that start with `prefix`, top to bottom.
export const idsOf = (node, prefix) =>
  within(node)
    .map((each) => idOf(each))
    .filter((id) => id?.startsWith(prefix));
