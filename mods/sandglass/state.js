const STALE_AFTER_MS = 10 * 60 * 1_000;

// A provider with readings that fails or is missing from a refresh (a login
// file caught mid-write, a CLI that timed out) is kept, marked stale, until
// its reading is this old.
export const KEEP_MISSING_MS = 30 * 60 * 1_000;

// Antigravity is only asked on slow refreshes; quick ones keep its reading.
const SLOW_PROVIDERS = new Set(['antigravity']);

const hasReadings = (provider) => provider?.windows?.length > 0;

// After a reading, what each renewal shows: a renewed login whose card still
// asks for one didn't take ('failed'); a card that reads again ends the
// entry, an old failure included. Renewals still running are kept.
export const settleRenewals = (renewing, providers) => {
  const next = new Map();
  for (const [id, state] of renewing) {
    const card = providers.find((p) => p.id === id);
    const stillExpired = card?.status === 'unavailable' && Boolean(card.renew);
    if (state === 'running') next.set(id, state);
    else if (stillExpired) next.set(id, 'failed');
  }
  return next;
};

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

// A card's limits with a reading that hasn't reset yet.
export const liveWindows = (card, now) =>
  (card.windows ?? []).filter(
    (w) => Number.isFinite(w.remaining) && !hasReset(w, now),
  );

// The limit with the least left, or null.
export const lowestWindow = (windows) => {
  let lowest = null;
  for (const w of windows) {
    if (!lowest || w.remaining < lowest.remaining) lowest = w;
  }
  return lowest;
};

// A card's live limit with the least left, or null.
export const tightestWindow = (provider, now) =>
  lowestWindow(liveWindows(provider, now));

export const tightest = (provider, now) =>
  tightestWindow(provider, now)?.remaining ?? null;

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

// A long limit (a day or more) about to reset with much of it unused: ms until
// the reset, or null. Only in the window's last stretch, and never for a limit
// that runs out first.
const SPARE_MIN_SEC = 24 * 3_600;
const SPARE_LAST = 0.15;
const SPARE_MIN_LEFT = 40;

export const unusedAtReset = (w, now) => {
  if (!w.resetsAt || !w.durationSec || w.durationSec < SPARE_MIN_SEC) {
    return null;
  }
  const untilReset = w.resetsAt - now;
  if (
    !Number.isFinite(w.remaining) ||
    w.remaining < SPARE_MIN_LEFT ||
    untilReset <= 0 ||
    untilReset > w.durationSec * 1_000 * SPARE_LAST
  ) {
    return null;
  }
  return runsOutIn(w, now) === null ? untilReset : null;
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

// Card order: `order` is the ids the person dragged into place;
// they come first, in that order, and any other card follows by name.
export const sortProviders = (providers, order = []) => {
  const rank = new Map(order.map((id, i) => [id, i]));
  return providers.toSorted((a, b) => {
    const left = rank.get(a.id);
    const right = rank.get(b.id);
    if (left !== undefined && right !== undefined) return left - right;
    if (left !== undefined) return -1;
    if (right !== undefined) return 1;
    return byName(a, b);
  });
};

export const cachedProviders = (cached) =>
  Array.isArray(cached?.providers)
    ? cached.providers.filter(
        (p) => typeof p?.id === 'string' && Array.isArray(p.windows),
      )
    : [];
