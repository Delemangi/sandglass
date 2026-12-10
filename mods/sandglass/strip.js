// The status-bar strip: which cards it shows, the number and short name on
// each chip, and how many chips fit.
import { DESKTOP_ID } from './providers/claude.js';
import { liveWindows, sortProviders } from './state.js';

// A short name for a card on the strip, shown when its provider has several
// cards: "Desktop" for the Claude app, the person on a shared team
// ("CC Red · Red" → "Red"), the plan for a personal login, else the
// account's first word. Names two cards would share fall back to the
// account's first word, then to the card's id.
const LABEL_MAX = 10;
const WORD_END = /[\s.@+]/u;
const firstWord = (text) => {
  const trimmed = String(text).trim();
  const end = trimmed.search(WORD_END);
  return end === -1 ? trimmed : trimmed.slice(0, end);
};

export const chipLabel = (card) => {
  const account = String(card.account ?? '');
  if (card.id === DESKTOP_ID) return 'Desktop';
  const parts = account.split(' · ');
  if (parts.length > 1) return firstWord(parts.at(-1)).slice(0, LABEL_MAX);
  if (account.includes('@') && card.plan) {
    return firstWord(card.plan).slice(0, LABEL_MAX);
  }
  return firstWord(account).slice(0, LABEL_MAX) || null;
};

const accountWord = (card) => {
  const account = String(card.account ?? '');
  return firstWord(account.split(' · ').at(-1)).slice(0, LABEL_MAX) || null;
};

// Each card's name on the strip, by id; none for a provider with one card.
const NAMERS = [chipLabel, accountWord, (p) => p.id];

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

// What the panel shares with the status-bar strip: each card that has a
// reading, in panel order, with only what the strip draws.
export const stripCards = (providers, order = []) => {
  const shown = sortProviders(providers, order).filter(
    (p) => (p.windows ?? []).length > 0,
  );
  const labelOf = labelsFor(shown);
  return shown.map((p) => ({
    account: p.account ?? null,
    icon: p.icon ?? null,
    id: p.id,
    label: labelOf(p),
    name: p.name,
    stale: Boolean(p.stale),
    tint: Boolean(p.tint),
    windows: p.windows.map((w) => ({
      durationSec: w.durationSec ?? null,
      label: w.label,
      remaining: w.remaining,
      resetsAt: w.resetsAt ?? null,
    })),
  }));
};

const WEEK_SEC = 7 * 24 * 3_600;
const LONG = /month|week|\bwk\b/iu;

// A limit of a week or longer, so a used-up monthly one isn't hidden behind
// a weekly one with room left.
const isLong = (w) => w.durationSec >= WEEK_SEC || LONG.test(w.label);

// The number a chip shows: the card's lowest limit, or with `show: 'weekly'`
// its lowest limit of a week or longer (the lowest of any when it has none).
// Null when every limit has reset.

export const chipValue = (card, show, now) => {
  const live = liveWindows(card, now);
  const weekly = show === 'weekly' ? live.filter((w) => isLong(w)) : [];
  const pool = weekly.length > 0 ? weekly : live;
  return pool.length === 0
    ? null
    : Math.round(Math.min(...pool.map((w) => w.remaining)));
};

// Rough width of a chip in px: icon, gap, label, "NN%", a run-out dot.
export const chipWidth = (value, label = null, warn = false) =>
  13 +
  4 +
  (label ? String(label).length * 6 + 4 : 0) +
  String(value).length * 7 +
  9 +
  (warn ? 8 : 0);
export const CHIP_GAP = 12;
export const STRIP_PADDING = 20;

// The chips that fit in `maxPx`, dropping the healthiest first and keeping
// the panel's order; always at least the lowest one.
const stripWidth = (list) => {
  let sum = STRIP_PADDING + CHIP_GAP * Math.max(0, list.length - 1);
  for (const c of list) sum += chipWidth(c.value, c.label, c.warn);
  return sum;
};

export const fitChips = (chips, maxPx) => {
  let kept = chips;
  while (kept.length > 1 && stripWidth(kept) > maxPx) {
    let best = kept[0];
    for (const c of kept) if (c.value > best.value) best = c;
    kept = kept.filter((c) => c !== best);
  }
  return { chips: kept, width: stripWidth(kept) };
};
