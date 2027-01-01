import { backAt, percent } from './format.js';
// The status-bar strip: which cards it shows, the number and short name on
// each chip, and how many chips fit.
import { DESKTOP_ID } from './providers/claude.js';
import {
  isOldReading,
  isSpent,
  liveWindows,
  lowestWindow,
  sortProviders,
  spentUntil,
} from './state.js';

// A short name for a card on the strip, shown when its provider has several
// cards: "Desktop" for the Claude app, the person on a shared team
// ("CC Red · Red" → "Red"), the plan for a personal login, else the
// account's first word. Names two cards would share fall back to the
// account's first word, then to the card's id.
const LABEL_MAX = 10;
// A name the person chose is cut later.
const OWN_MAX = 16;
const WORD_END = /[\s.@+]/u;
const LEADING_DOTS = /^\.+/u;
const firstWord = (text) => {
  const trimmed = String(text).trim();
  const end = trimmed.search(WORD_END);
  return end === -1 ? trimmed : trimmed.slice(0, end);
};

// A login folder's name as a label: ".claude-work" → "work".
const folderWord = (text, program) => {
  const name = String(text).trim();
  if (!name.startsWith('.')) return firstWord(name);
  const bare = name.replace(LEADING_DOTS, '');
  return bare.startsWith(`${program}-`)
    ? bare.slice(String(program).length + 1)
    : bare;
};

// The person's own name for a card, or null.
const ownLabel = ({ ownName }) =>
  ownName ? [...ownName].slice(0, OWN_MAX).join('').trim() : null;

export const chipLabel = (card) => {
  const account = String(card.account ?? '');
  if (card.id === DESKTOP_ID) return 'Desktop';
  const parts = account.split(' · ');
  if (parts.length > 1) {
    return folderWord(parts.at(-1), card.program).slice(0, LABEL_MAX);
  }
  if (account.includes('@') && card.plan) {
    return firstWord(card.plan).slice(0, LABEL_MAX);
  }
  return firstWord(account).slice(0, LABEL_MAX) || null;
};

const accountWord = (card) => {
  const account = String(card.account ?? '');
  return (
    folderWord(account.split(' · ').at(-1), card.program).slice(0, LABEL_MAX) ||
    null
  );
};

// The person's own name; "WSL" for a card read inside WSL, beside its Windows
// ones.
const ownFirst = (card) =>
  ownLabel(card) ?? (card.wsl ? 'WSL' : chipLabel(card));

// Each card's name on the strip, by id; none for a provider with one card.
const NAMERS = [ownFirst, chipLabel, accountWord, (p) => p.id];

const labelsFor = (providers) => {
  const labels = new Map();
  const groups = Object.groupBy(providers, (p) => String(p.program));
  for (const group of Object.values(groups)) {
    if (group.length < 2) continue;
    for (const namer of NAMERS) {
      // Kept names count too, so a fallback can't repeat one.
      const names = group.map((p) => labels.get(p.id) ?? namer(p));
      for (const [i, p] of group.entries()) {
        const name = names[i];
        const unique = names.filter((n) => n === name).length === 1;
        if (unique && name && !labels.has(p.id)) labels.set(p.id, name);
      }
    }
  }
  return (p) => labels.get(p.id) ?? null;
};

const hasReadings = (p) => (p.windows ?? []).length > 0;

// A card that only says what is wrong (an expired login): its message. None
// when there is nothing to do but wait (a rate limit).
const alertOf = (p) => {
  const isAlert = p.status === 'unavailable' && !p.stale && !p.waiting;
  return isAlert && !hasReadings(p) && p.message ? String(p.message) : null;
};

const isShown = (p) => hasReadings(p) || alertOf(p) !== null;

// What the panel shares with the status-bar strip: each card that has a
// reading or says what is wrong, in panel order, with only what the strip
// draws. `spentAt` is sortProviders'.
export const stripCards = (providers, order = [], spentAt = null) => {
  const sorted = sortProviders(providers, order, spentAt);
  // A waiting card counts here: the other chip still says whose it is.
  const labelOf = labelsFor(sorted.filter((p) => isShown(p) || p.waiting));
  return sorted.filter(isShown).map((p) => ({
    account: p.account ?? null,
    alert: alertOf(p),
    icon: p.icon ?? null,
    id: p.id,
    label: labelOf(p),
    // Why the numbers are old, for the chip's hover.
    message: p.stale ? (p.message ?? null) : null,
    name: p.name,
    openLane: Boolean(p.openLane),
    paysOn: Boolean(p.paysOn),
    program: p.program ?? null,
    ...(p.ownName && { realAccount: p.realAccount }),
    stale: Boolean(p.stale),
    tint: Boolean(p.tint),
    updatedAt: p.updatedAt ?? null,
    windows: (p.windows ?? []).map((w) => ({
      durationSec: w.durationSec ?? null,
      label: w.label,
      lane: w.lane ?? null,
      remaining: w.remaining,
      resetsAt: w.resetsAt ?? null,
      scoped: Boolean(w.scoped),
    })),
  }));
};

const WEEK_SEC = 7 * 24 * 3_600;
const LONG = /month|week|\bwk\b/iu;

// A limit of a week or longer, so a used-up monthly one isn't hidden behind
// a weekly one with room left.
const isLong = (w) => w.durationSec >= WEEK_SEC || LONG.test(w.label);

// The limit a chip shows: the card's lowest, or with `show: 'weekly'` its
// lowest of a week or longer (the lowest of any when it has none), leaving
// out one model's weekly limit when the account's own is there: a used-up
// Fable limit still leaves the other models. Null when every limit has
// reset.
export const chipWindow = (card, show, now) => {
  const live = liveWindows(card, now);
  if (show !== 'weekly') return lowestWindow(live);
  const long = live.filter((w) => isLong(w));
  const whole = long.filter((w) => !w.scoped);
  if (whole.length > 0) return lowestWindow(whole);
  return lowestWindow(long.length > 0 ? long : live);
};

// Rounded, but a last bit isn't 0 ("<1%") and a barely used limit isn't 100
// (">99%", percent in format.js).
const chipValue = (left) => {
  if (left > 0 && left < 1) return 0.5;
  return left >= 99.5 && left < 100 ? 99.5 : Math.round(left);
};

// What a chip draws: the limit its number comes from, or the card's alert;
// null when there is neither (every limit has reset). `stale` when the card
// is marked stale or its reading is old; `back` says when a card that can't be
// used until then is back, in place of "0%"; `spent` when it can't be used now.
export const chipFor = (card, show, now) => {
  const w = chipWindow(card, show, now);
  if (w) {
    const until = w.remaining <= 0 ? spentUntil(card, now) : null;
    return {
      alert: null,
      back: until === null ? null : backAt(until, now),
      shown: w.label,
      spent: isSpent(card, now),
      stale: isOldReading(card, now),
      value: chipValue(w.remaining),
    };
  }
  return card.alert
    ? {
        alert: card.alert,
        back: null,
        shown: null,
        spent: false,
        stale: false,
        value: null,
      }
    : null;
};

// Rough width of a text in px, per px of its size. The strip measures its chips
// once drawn (main.js); this is for choosing which ones to draw.
const NARROW = /[\s:.,'!Iijlrtf1]/u;
const WIDE = /[%mw@]/iu;
const letterWidth = (letter) => {
  if (NARROW.test(letter)) return 0.36;
  return WIDE.test(letter) ? 0.88 : 0.6;
};
const textWidth = (text, size) => {
  let sum = 0;
  for (const letter of String(text)) sum += letterWidth(letter);
  return sum * size;
};

// Rough width of a chip in px: icon, gap, label, "NN%" (or when it is back), a
// run-out dot. `value` is a percentage, or a text as it is drawn.
export const STRIP_TEXT = 11.8;
export const LABEL_TEXT = 10.5;
export const chipWidth = (value, label = null, warn = false) =>
  13 +
  4 +
  (label ? textWidth(label, LABEL_TEXT) + 4 : 0) +
  textWidth(typeof value === 'number' ? percent(value) : value, STRIP_TEXT) +
  (warn ? 9 : 0);
export const CHIP_GAP = 12;
export const STRIP_PADDING = 20;

const stripWidth = (list) => {
  let sum = STRIP_PADDING + CHIP_GAP * Math.max(0, list.length - 1);
  for (const c of list)
    sum += chipWidth(c.back ?? c.value ?? '!', c.label, c.warn);
  return sum;
};

const health = (c) => c.value ?? -1;

const healthiest = (chips) => {
  let best = chips[0];
  for (const c of chips) if (health(c) > health(best)) best = c;
  return best;
};

// The card to go on with where another of its provider is used up: the
// healthiest of each such provider.
const goOnWith = (chips) =>
  Object.values(Object.groupBy(chips, (c) => String(c.program ?? c.id)))
    .filter((group) => group.some((c) => c.spent))
    .map((group) => group.filter((c) => !c.spent && health(c) > 0))
    .filter((usable) => usable.length > 0)
    .map((usable) => healthiest(usable));

// The widest the strip makes its block in a window this wide, in px.
const STRIP_MIN_MAX_PX = 560;
const STRIP_SHARE = 0.4;
export const stripMaxPx = (windowPx) =>
  Math.max(STRIP_MIN_MAX_PX, Math.floor(windowPx * STRIP_SHARE));

// The chips that fit in `maxPx`, dropping the healthiest first and keeping
// the panel's order; always at least the lowest one. An alert ("!") is
// kept before any number, and the card to go on with (goOnWith) as long as a
// usable one can go instead.
export const fitChips = (chips, maxPx) => {
  let kept = chips;
  while (kept.length > 1 && stripWidth(kept) > maxPx) {
    const needed = new Set(goOnWith(kept));
    const spare = kept.filter((c) => !needed.has(c) && health(c) > 0);
    const dropped = healthiest(spare.length > 0 ? spare : kept);
    kept = kept.filter((c) => c !== dropped);
  }
  return { chips: kept, width: stripWidth(kept) };
};
