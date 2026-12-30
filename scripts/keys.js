// Adds the Sandglass toggle to a keys.json text without changing other keys.
const TOGGLE = { args: { id: 'sandglass' }, command: 'layout.toggle' };

// The key offered for it. Linux has its own: there IBus, GNOME's input method,
// takes ctrl-shift-u for typing Unicode characters before Herdr sees it.
const IBUS_KEY = 'ctrl-shift-u';
const LINUX_KEY = 'ctrl-alt-u';
const TOGGLE_KEYS = { darwin: 'cmd-shift-u', linux: LINUX_KEY };
export const toggleKey = (platform) => TOGGLE_KEYS[platform] ?? IBUS_KEY;

const isToggle = (action) =>
  action?.command === 'layout.toggle' && action?.args?.id === 'sandglass';

// { status: 'added', text } | { status: 'blocked' | 'missing' | 'present' |
// 'taken' | 'invalid' }, 'blocked' being a toggle bound only to the key IBus
// takes on Linux. `text` is the current file, or null when there is none: Herdr
// writes its defaults only when the file is missing, so none is created.
export const withToggleKey = (text, key) => {
  if (text === null || text.trim() === '') return { status: 'missing' };
  let keys;
  try {
    keys = JSON.parse(text);
  } catch {
    return { status: 'invalid' };
  }
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    return { status: 'invalid' };
  }
  const global = keys.global ?? {};
  if (typeof global !== 'object' || Array.isArray(global)) {
    return { status: 'invalid' };
  }
  const bound = Object.keys(global).filter((name) => isToggle(global[name]));
  if (bound.length > 0) {
    const blocked =
      key === LINUX_KEY && bound.every((name) => name === IBUS_KEY);
    return { status: blocked ? 'blocked' : 'present' };
  }
  if (Object.hasOwn(global, key)) return { status: 'taken' };
  const next = { ...keys, global: { ...global, [key]: TOGGLE } };
  return { status: 'added', text: `${JSON.stringify(next, null, 2)}\n` };
};
