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

const FULL = 99.5;

// Two or more limits that are still full fold into one line; `shown` are the
// rows to draw and `full` the folded ones.
export const foldFull = (windows, now) => {
  const isFull = (w) => w.remaining >= FULL && !hasReset(w, now);
  const full = windows.filter((w) => isFull(w));
  return full.length < 2
    ? { full: [], shown: windows }
    : { full, shown: windows.filter((w) => !isFull(w)) };
};

export const cachedProviders = (cached) =>
  Array.isArray(cached?.providers)
    ? cached.providers.filter(
        (p) => typeof p?.id === 'string' && Array.isArray(p.windows),
      )
    : [];
