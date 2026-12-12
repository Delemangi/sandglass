// What the person chose in the panel and on its settings page, kept in
// Herdr's shared (persisted) values so every copy of the panel sees it. See
// options.js for the values and how the layout's props override them.
import { setShared, shared } from 'herdr';

import { normalizePrefs } from './options.js';

const KEY = 'sandglass.prefs';
// A palette command reaches every open copy of the panel; a second toggle
// this soon after the first is the same command.
const TOGGLE_GAP_MS = 1_000;

export const prefs = () => normalizePrefs(shared(KEY));

export const setPrefs = (patch) => {
  const next = normalizePrefs({ ...prefs(), ...patch });
  setShared(KEY, next);
  return next;
};

export const toggleFocus = (now = Date.now()) => {
  const current = prefs();
  return now - current.toggledAt < TOGGLE_GAP_MS
    ? current
    : setPrefs({ focus: !current.focus, toggledAt: now });
};
