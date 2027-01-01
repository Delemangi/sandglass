// Loads the mod's view outside Herdr, with herdr.js and gpui.js in place of
// the modules Herdr provides, and finds, reads and clicks what it draws.
import { registerHooks } from 'node:module';
import { setImmediate } from 'node:timers/promises';

import { herdr } from './herdr.js';

const FAKES = {
  'gpui-base': './gpui.js',
  'gpui-kit': './gpui.js',
  herdr: './herdr.js',
};

/* eslint-disable unicorn/no-top-level-side-effects, unicorn/no-global-object-property-assignment -- Set up before the mod loads. */
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(FAKES, specifier)) {
      return {
        shortCircuit: true,
        url: new URL(FAKES[specifier], import.meta.url).href,
      };
    }
    const found = nextResolve(specifier, context);
    // The modules main.js loads are as new as it is (start).
    const { search } = new URL(context.parentURL ?? 'file:///');
    return search && found.url.startsWith('file:')
      ? { ...found, url: `${found.url}${search}` }
      : found;
  },
});

const stored = new Map();
globalThis.localStorage = {
  getItem: (key) => stored.get(key) ?? null,
  removeItem: (key) => stored.delete(key),
  setItem: (key, value) => stored.set(key, String(value)),
};
// No test may ask a provider: only what `herdr.pages` holds, by URL, answers.
globalThis.fetch = (url) =>
  Object.hasOwn(herdr.pages, url)
    ? Promise.resolve({
        json: () => Promise.resolve(herdr.pages[url]),
        ok: true,
      })
    : Promise.reject(new Error('offline'));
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

// Loads the mod anew, as when Herdr starts: the copies `open` makes from then
// on share its modules' state.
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

// Hands `event` to what an element listens with, such as `on_mouse_up:left`.
export const fire = (element, listener, event = {}) =>
  element.calls.get(listener)(event, later);

export const click = (node, id, event = {}) =>
  fire(find(node, id), 'on_click', event);

// The ids drawn that start with `prefix`, top to bottom.
export const idsOf = (node, prefix) =>
  within(node)
    .map((each) => idOf(each))
    .filter((id) => id?.startsWith(prefix));
