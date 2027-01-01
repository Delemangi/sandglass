// How often the providers are asked.
const POLL_MS = 5 * 60 * 1_000;

// Whether it is time to read again, by when the last read began.
export const isReadDue = (at, now) => now - at >= POLL_MS || at > now;

const STALE_AFTER_MS = 10 * 60 * 1_000;

// A provider with readings that fails or is missing from a refresh (a login
// file caught mid-write, a CLI that timed out) is kept, marked stale, until
// its reading is this old. One that says why it has no reading (an expired
// login) keeps each limit that hasn't reset yet, however old: a used-up weekly
// limit still tells when it is back.
export const KEEP_MISSING_MS = 30 * 60 * 1_000;

// Antigravity is only asked on slow refreshes; quick ones keep its reading.
export const SLOW_PROVIDERS = new Set(['antigravity']);

const hasReadings = (provider) => provider?.windows?.length > 0;

// After a reading, what each renewal shows: a renewed login whose card still
// asks for one didn't take ('failed'); a card that reads again ends the
// entry, an old failure included. Renewals still running are kept.
export const settleRenewals = (renewing, providers) => {
  const next = new Map();
  for (const [id, state] of renewing) {
    const card = providers.find((p) => p.id === id);
    const stillExpired = Boolean(card?.renew);
    if (state === 'queued' || state === 'running') next.set(id, state);
    else if (stillExpired) next.set(id, 'failed');
  }
  return next;
};

const hasReset = (w, now) => Boolean(w.resetsAt) && w.resetsAt <= now;

// A card's limits with a reading that hasn't reset yet.
export const liveWindows = (card, now) =>
  (card.windows ?? []).filter(
    (w) => Number.isFinite(w.remaining) && !hasReset(w, now),
  );

const isKept = (old, now) =>
  hasReadings(old) && now - (old.updatedAt ?? 0) < KEEP_MISSING_MS;

// Whether two cards with one id are of different accounts, by the account's own
// id (`accountKey`, where the label isn't always known), else by its label.
const isOtherAccount = (old, card) =>
  old.accountKey && card.accountKey
    ? old.accountKey !== card.accountKey
    : Boolean(old.account && card.account) &&
      old.account.toLowerCase() !== card.account.toLowerCase();

// The limits an unavailable card still shows from its last reading.
const lastKnown = (old, card, now) => {
  if (!hasReadings(old) || isOtherAccount(old, card)) return [];
  if (isKept(old, now)) return old.windows;
  return card.planless ? [] : old.windows.filter((w) => w.resetsAt > now);
};

// Whether a card's own saved numbers (`cached`, claude.js) are older than the
// last reading, which then stays.
const isOlderCopy = (old, card, now) =>
  card.cached === true &&
  old?.updatedAt > card.updatedAt &&
  old.updatedAt <= now &&
  !isOtherAccount(old, card) &&
  liveWindows(old, now).length > 0;

// The limits `card` shows in place of its own, if any.
const keptWindows = (old, card, now) => {
  if (card.status === 'unavailable') return lastKnown(old, card, now);
  return isOlderCopy(old, card, now) ? old.windows : [];
};

const staleMessage = (message) =>
  message ? `${message} · last known` : 'Showing last known values';

// A card whose login can't be read stays as it is this long, also one that only
// says what is wrong; null after that.
const asUnread = (old, now) => {
  const unreadSince = old.unreadSince ?? now;
  return now - unreadSince < KEEP_MISSING_MS ? { ...old, unreadSince } : null;
};

export const mergeProviders = (
  previous,
  list,
  { now, slow, unread = new Set() },
) => {
  const before = new Map(previous.map((p) => [p.id, p]));
  const merged = list.map((p) => {
    const old = before.get(p.id);
    const windows = keptWindows(old, p, now);
    return windows.length > 0
      ? {
          ...old,
          message: staleMessage(p.message),
          // An expired login's Refresh link shows with the last values too.
          renew: p.renew ?? null,
          stale: true,
          // It was read, so the wait starts anew next time.
          ...(old.unreadSince && { unreadSince: null }),
          windows,
        }
      : p;
  });

  const read = new Set(list.map((p) => p.id));
  for (const old of previous) {
    if (read.has(old.id)) continue;
    const waiting = unread.has(old.id) ? asUnread(old, now) : null;
    if (!slow && SLOW_PROVIDERS.has(old.id)) {
      merged.push(old);
    } else if (waiting && !hasReadings(old)) {
      merged.push(waiting);
    } else if (waiting || isKept(old, now)) {
      merged.push({
        ...(waiting ?? old),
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

// A reading older than this is old even on a card not marked stale. Above the
// 5-minute poll plus Antigravity's 10-minute slow reads.
const OLD_AFTER_MS = 20 * 60 * 1_000;

// Whether a card's numbers are too old to say how fast its limits are used.
export const isOldReading = (card, now) =>
  Boolean(card.stale) ||
  (Boolean(card.updatedAt) && now - card.updatedAt > OLD_AFTER_MS);

export const levelOf = (left) => {
  if (left <= 20) return 'low';
  if (left <= 45) return 'mid';
  return 'ok';
};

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

const isEmpty = (w) => w.remaining <= 0;
const isOwn = (w) => !w.scoped && !w.lane;

// Whether a card can't be used until a limit resets: one of the account's own
// limits is empty, or, when it only has separate lanes (Antigravity's model
// groups), every lane has an empty one. One model's own limit (`scoped`)
// leaves the others usable, `openLane` means a lane without a window still has
// room, and `paysOn` means credits or extra usage take over.
export const isSpent = (card, now) => {
  if (card.paysOn) return false;
  const live = liveWindows(card, now);
  const windows = card.windows ?? [];
  if (windows.some((w) => isOwn(w))) {
    return live.some((w) => isOwn(w) && isEmpty(w));
  }
  if (card.openLane) return false;
  const lanes = new Set(windows.map((w) => w.lane).filter(Boolean));
  return (
    lanes.size > 0 &&
    [...lanes].every((lane) => live.some((w) => w.lane === lane && isEmpty(w)))
  );
};

// The stale cards whose numbers may have changed since: a used-up card stays
// used up until its limit resets.
export const staleCount = (providers, now) =>
  providers.filter((p) => p.stale && !isSpent(p, now)).length;

const lastReset = (windows) =>
  Math.max(...windows.map((w) => w.resetsAt ?? Infinity));

// When a card that can't be used now (isSpent) can be again: once its own
// empty limits have reset, or those of the first lane to be back. Null when it
// can be used, or when that isn't known.
export const spentUntil = (card, now) => {
  if (!isSpent(card, now)) return null;
  const empty = liveWindows(card, now).filter((w) => isEmpty(w));
  const own = empty.filter((w) => isOwn(w));
  const at =
    own.length > 0
      ? lastReset(own)
      : Math.min(
          ...Object.values(
            Object.groupBy(
              empty.filter((w) => w.lane),
              (w) => w.lane,
            ),
          ).map((lane) => lastReset(lane)),
        );
  return Number.isFinite(at) ? at : null;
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

// By the account also under the person's own name for it, so naming a card
// doesn't move it.
const sortKey = (provider) => {
  const account = provider.ownName ? provider.realAccount : provider.account;
  return `${String(provider.name ?? '')}\0${String(account ?? '')}`.toLowerCase();
};

// Cards that only say what is wrong (a login to refresh) go after the ones
// with readings.
export const needsAttention = (provider) =>
  provider.status === 'unavailable' && !provider.stale ? 1 : 0;

// Plain code-point order: Herdr's QuickJS runtime has no Intl.
const byName = (a, b) => {
  const left = sortKey(a);
  const right = sortKey(b);
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

// Card order: cards that need attention last; then the ids in `order` (the
// order dragged into place), in that order; then any other card by name. With
// `spentAt` (the time now), used-up cards go after the usable ones, the first
// one back first.
export const sortProviders = (providers, order = [], spentAt = null) => {
  const rank = new Map(order.map((id, i) => [id, i]));
  const place = (p) => rank.get(p.id) ?? Infinity;
  const backs = new Map(
    spentAt === null
      ? []
      : providers
          .filter((p) => isSpent(p, spentAt))
          .map((p) => [p.id, spentUntil(p, spentAt) ?? Infinity]),
  );
  const back = (p) => backs.get(p.id) ?? 0;
  return providers.toSorted((a, b) => {
    const attention = needsAttention(a) - needsAttention(b);
    if (attention !== 0) return attention;
    if (back(a) !== back(b)) return back(a) < back(b) ? -1 : 1;
    if (place(a) !== place(b)) return place(a) < place(b) ? -1 : 1;
    return byName(a, b);
  });
};

export const cachedProviders = (cached) =>
  Array.isArray(cached?.providers)
    ? cached.providers.filter(
        (p) => typeof p?.id === 'string' && Array.isArray(p.windows),
      )
    : [];
