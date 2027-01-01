// Stands in for Herdr's `gpui-kit` and `gpui-base`: elements that remember how
// they were built, so a test can find one, read its text and click it.
const STYLED = new Set(['active', 'focus', 'hover']);

const element = (kind, source = null) => {
  const node = { calls: new Map(), kids: [], kind, source };
  const proxy = new Proxy(node, {
    get(target, key) {
      if (Object.hasOwn(target, key)) return target[key];
      // Not a promise, nor anything else JavaScript itself asks about.
      if (typeof key === 'symbol' || key === 'then') return null;
      return (...args) => {
        const [first, second] = args;
        switch (key) {
          case 'child':
            target.kids.push(first);
            break;
          case 'children':
            target.kids.push(...first);
            break;
          case 'when':
            if (first) second(proxy);
            break;
          default:
            // Its style is built too, so a mistake in one shows.
            if (STYLED.has(key)) first(element('style'));
            // A mouse button's listeners go by the button too.
            if (typeof second === 'function') {
              target.calls.set(`${key}:${first}`, second);
            } else target.calls.set(key, first);
        }
        return proxy;
      };
    },
  });
  return proxy;
};

export const div = () => element('div');
export const svg = (path) => element('svg', path);
export const image = (path) => element('image', path);
const hFlex = () => element('h_flex');
const vFlex = () => element('v_flex');
// eslint-disable-next-line camelcase -- Herdr's names.
export { hFlex as h_flex, vFlex as v_flex };

export class View {}

export const Input = { new: (state) => element('input', state) };

// What is typed: a test calls `type`, and `send` for the other events.
export const InputState = {
  new() {
    const heard = new Map();
    const state = {
      blur() {
        state.focused = false;
      },
      focus() {
        state.focused = true;
      },
      focused: false,
      on: (event, listener) => heard.set(event, listener),
      send: (event, later) => heard.get(event)(null, later),
      set_value(text) {
        state.text = text;
      },
      text: '',
      type(text, later) {
        state.text = text;
        state.send('change', later);
      },
      value: () => state.text,
    };
    return state;
  },
};
