const STALE_AFTER_MS = 10 * 60 * 1_000;

// A provider with readings that fails or is missing from a refresh (a login
// file caught mid-write, a CLI that timed out) is kept, marked stale, until
// its reading is this old.
export const KEEP_MISSING_MS = 30 * 60 * 1_000;

// Antigravity is only asked on slow refreshes; quick ones keep its reading.
const SLOW_PROVIDERS = new Set(['antigravity']);

const hasReadings = (provider) => provider?.windows?.length > 0;

const isKept = (old, now) =>
  hasReadings(old) && now - (old.updatedAt ?? 0) < KEEP_MISSING_MS;

const staleMessage = (message) => {
  if (message?.includes('Rate limited')) {
    return 'Rate limited; showing last known values';
  }
  return message ? `${message} · last known` : 'Showing last known values';
};

export const mergeProviders = (previous, list, { now, slow }) => {
  const before = new Map(previous.map((p) => [p.id, p]));
  const merged = list.map((p) => {
    const old = before.get(p.id);
    return p.status === 'unavailable' && isKept(old, now)
      ? { ...old, message: staleMessage(p.message), stale: true }
      : p;
  });

  const read = new Set(list.map((p) => p.id));
  for (const old of previous) {
    if (read.has(old.id)) continue;
    if (!slow && SLOW_PROVIDERS.has(old.id)) {
      merged.push(old);
    } else if (isKept(old, now)) {
      merged.push({
        ...old,
        message: 'Not read this time; showing last known values',
        stale: true,
      });
    }
  }
  return merged;
};

// Merges one provider's new cards (`program` is its Herdr program key) and
// leaves every other provider's cards as they are.
export const mergeProgram = (previous, list, { program, ...options }) => {
  const mine = (p) => p.program === program;
  return [
    ...previous.filter((p) => !mine(p)),
    ...mergeProviders(
      previous.filter((p) => mine(p)),
      list,
      options,
    ),
  ];
};

export const isStale = (at, now) => at > 0 && now - at > STALE_AFTER_MS;

export const staleCount = (providers) =>
  providers.filter((p) => p.stale).length;

export const levelOf = (left) => {
  if (left <= 20) return 'low';
  if (left <= 45) return 'mid';
  return 'ok';
};

const hasReset = (w, now) => Boolean(w.resetsAt) && w.resetsAt <= now;

export const tightest = (provider, now) => {
  const lefts = (provider.windows ?? [])
    .filter((w) => !hasReset(w, now))
    .map((w) => w.remaining);
  return lefts.length > 0 ? Math.min(...lefts) : null;
};

// When a limit runs out if it keeps being used as fast as it has been since
// the window began: ms from now, or null when it lasts until its reset (or
// it is too early in the window, or too little used, to tell).
const RUN_OUT_MIN_ELAPSED = 0.1;
const RUN_OUT_MIN_USED = 5;
// Only a run-out this much of the window before the reset is worth a
// warning; closer than that is as good as on pace.
const RUN_OUT_MARGIN = 0.1;

export const runsOutIn = (w, now) => {
  if (!w.durationSec || !w.resetsAt || !Number.isFinite(w.remaining)) {
    return null;
  }
  const untilReset = w.resetsAt - now;
  const elapsedMs = w.durationSec * 1_000 - untilReset;
  const used = 100 - w.remaining;
  // An empty limit has already run out; its red 0% says so.
  if (
    untilReset <= 0 ||
    w.remaining <= 0 ||
    elapsedMs < w.durationSec * 1_000 * RUN_OUT_MIN_ELAPSED ||
    used < RUN_OUT_MIN_USED
  )
    return null;
  const inMs = (w.remaining / used) * elapsedMs;
  const margin = w.durationSec * 1_000 * RUN_OUT_MARGIN;
  return inMs < untilReset - margin ? inMs : null;
};

// Where an even burn would leave the window now, as percent remaining.
export const pace = (w, now) => {
  if (!w.durationSec || !w.resetsAt) return null;
  const elapsed = 1 - (w.resetsAt - now) / 1_000 / w.durationSec;
  return !Number.isFinite(elapsed) || elapsed <= 0.02 || elapsed >= 0.98
    ? null
    : (1 - elapsed) * 100;
};

const sortKey = (provider) =>
  `${String(provider.name ?? '')}\0${String(provider.account ?? '')}`.toLowerCase();

// Cards that only say what is wrong (a login to refresh) go after the ones
// with readings.
const needsAttention = (provider) =>
  provider.status === 'unavailable' && !provider.stale ? 1 : 0;

// Plain code-point order: Herdr's QuickJS runtime has no Intl.
const byName = (a, b) => {
  const rank = needsAttention(a) - needsAttention(b);
  if (rank !== 0) return rank;
  const left = sortKey(a);
  const right = sortKey(b);
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

export const sortProviders = (providers) => providers.toSorted(byName);

export const cachedProviders = (cached) =>
  Array.isArray(cached?.providers)
    ? cached.providers.filter(
        (p) => typeof p?.id === 'string' && Array.isArray(p.windows),
      )
    : [];

// A short name for a card on the strip, shown when its provider has several
// cards: "Desktop" for the Claude app, the person on a shared team
// ("CC Red · Red" → "Red"), the plan for a personal login, else the
// account's first word. Names two cards would share fall back to the
// account's first word, then to the card's id.
const LABEL_MAX = 10;
const DESKTOP_ID = 'claude-desktop';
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
export const stripCards = (providers) => {
  const shown = sortProviders(providers).filter(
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
const WEEKLY = /week|\bwk\b/iu;

const isWeekly = (w) => w.durationSec === WEEK_SEC || WEEKLY.test(w.label);

// The number a chip shows: the card's lowest limit, or with `show: 'weekly'`
// its lowest weekly limit (the lowest of any when it has none). Null when
// every limit has reset.
// A card's limits with a reading that hasn't reset yet.
export const liveWindows = (card, now) =>
  card.windows.filter((w) => Number.isFinite(w.remaining) && !hasReset(w, now));

export const chipValue = (card, show, now) => {
  const live = liveWindows(card, now);
  const weekly = show === 'weekly' ? live.filter((w) => isWeekly(w)) : [];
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
