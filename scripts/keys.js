// Adds the Sandglass toggle to a keys.json text without changing other keys.
const TOGGLE = { args: { id: 'sandglass' }, command: 'layout.toggle' };

const isToggle = (action) =>
  action?.command === 'layout.toggle' && action?.args?.id === 'sandglass';

// { status: 'added', text } | { status: 'present' | 'taken' | 'invalid' }.
// `text` is the current file, or null when there is none.
export const withToggleKey = (text, key) => {
  let keys = {};
  if (text !== null && text.trim() !== '') {
    try {
      keys = JSON.parse(text);
    } catch {
      return { status: 'invalid' };
    }
  }
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    return { status: 'invalid' };
  }
  const global = keys.global ?? {};
  if (typeof global !== 'object' || Array.isArray(global)) {
    return { status: 'invalid' };
  }
  if (Object.values(global).some((action) => isToggle(action))) {
    return { status: 'present' };
  }
  if (Object.hasOwn(global, key)) return { status: 'taken' };
  const next = { ...keys, global: { ...global, [key]: TOGGLE } };
  return { status: 'added', text: `${JSON.stringify(next, null, 2)}\n` };
};
