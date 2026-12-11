// What the person chose in the panel, kept in Herdr's shared (persisted)
// values so every copy of the panel sees it: focus dimming (off by default)
// and the card order dragged into place.
import { setShared, shared } from 'herdr';

const KEY = 'sandglass.prefs';
// A palette command reaches every open copy of the panel; a second toggle
// this soon after the first is the same command.
const TOGGLE_GAP_MS = 1_000;

const normalize = (value) => ({
  focus: value?.focus === true,
  order: Array.isArray(value?.order)
    ? value.order.filter((id) => typeof id === 'string')
    : [],
  toggledAt: Number.isFinite(value?.toggledAt) ? value.toggledAt : 0,
});

export const prefs = () => normalize(shared(KEY));

export const setPrefs = (patch) => {
  const next = normalize({ ...prefs(), ...patch });
  setShared(KEY, next);
  return next;
};

export const toggleFocus = (now = Date.now()) => {
  const current = prefs();
  return now - current.toggledAt < TOGGLE_GAP_MS
    ? current
    : setPrefs({ focus: !current.focus, toggledAt: now });
};
