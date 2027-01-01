// Picks the Claude desktop app's login from its decrypted token cache. The
// cache maps "acct:...:<url>:<scopes>" to { token, expiresAt,
// subscriptionType, rateLimitTier, ... }; the usage endpoint takes a token
// with the user:profile scope, but answers 403 to the app's second login, which
// has that scope alone.
const SCOPE = 'user:profile';
const MAIN_SCOPE = 'user:inference';
// A token this close to expiring is treated as expired.
const MARGIN_MS = 30_000;

// The scopes follow the API's URL: "...:https://api.anthropic.com:user:a user:b".
const SCOPES = /https?:\/\/[^:/]+:(?<scopes>.+)$/u;
const MAX_20X = /max_20x/u;

const scopesOf = (key) =>
  SCOPES.exec(String(key))?.groups.scopes.split(' ') ?? [];

// The plan's key for parse/common.js, from an app's or Claude Code's login: Max 20x from the rate-limit tier, else the
// subscription type ("pro", "max", ...).
export const loginPlan = (entry) => {
  if (MAX_20X.test(String(entry?.rateLimitTier ?? ''))) return 'max20x';
  return typeof entry?.subscriptionType === 'string'
    ? entry.subscriptionType
    : null;
};

// The login with the user:profile scope that lasts longest, one that can also
// chat before any other: { token, plan },
// { expired: true, plan } when that one has expired, or null when there is
// none.
// With `account`, only that account's logins count: the cache can still hold
// an account the app was signed in to before.
export const pickLogin = (cache, now, account = '') => {
  if (!cache || typeof cache !== 'object') return null;
  const logins = Object.entries(cache)
    .filter(
      ([key, entry]) =>
        typeof entry?.token === 'string' &&
        entry.token !== '' &&
        scopesOf(key).includes(SCOPE) &&
        (!account || key.startsWith(`acct:${account}|`)),
    )
    .map(([key, entry]) => ({
      entry,
      isMain: scopesOf(key).includes(MAIN_SCOPE),
    }))
    .toSorted(
      (a, b) =>
        Number(b.isMain) - Number(a.isMain) ||
        Number(b.entry.expiresAt ?? 0) - Number(a.entry.expiresAt ?? 0),
    );
  const best = logins[0]?.entry;
  if (!best) return null;
  const plan = loginPlan(best);
  const expiresAt = Number(best.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt <= now + MARGIN_MS
    ? { expired: true, plan }
    : { plan, token: best.token };
};
