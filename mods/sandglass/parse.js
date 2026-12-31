import { shortDate } from './format.js';

const HOUR = 3_600;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

const PLAN_NAMES = {
  business: 'Business',
  enterprise: 'Enterprise',
  free: 'Free',
  individual: 'Individual',
  max: 'Max',
  max20x: 'Max 20x',
  plus: 'Plus',
  pro: 'Pro',
  prolite: 'Pro Lite',
  team: 'Team',
  ultra: 'Ultra',
};

const ANTIGRAVITY_TIERS = new Map([
  ['free-tier', 'Free'],
  ['g1-pro-tier', 'Pro'],
  ['g1-ultra-tier', 'Ultra'],
  ['standard-tier', 'Standard'],
]);

const PLAN_SEPARATORS = /[\s_-]+/gu;
const WORD_SEPARATORS = /[_-]+/gu;
const WORD_STARTS = /\b\w/gu;
const DIGITS_ONLY = /^\d+$/u;
const GOOGLE_AI_PREFIX = /^Google AI\s+/u;
const GEMINI_GROUP = /^gemini/iu;
const CLAUDE_GPT_GROUP = /claude.*gpt/iu;

const isMissing = (value) => value === null || value === undefined;

const isText = (value) => typeof value === 'string' && value.trim() !== '';

const asText = (value, fallback = '') =>
  isMissing(value) ? fallback : String(value);

const title = (text) =>
  asText(text)
    .replaceAll(WORD_SEPARATORS, ' ')
    .replaceAll(WORD_STARTS, (c) => c.toUpperCase());

const clampPercent = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null;
};

// Epoch milliseconds from an ISO timestamp or epoch seconds/milliseconds.
export const epochMs = (value) => {
  if (value === '' || isMissing(value)) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < 1e12 ? value * 1_000 : value;
  }
  const text = String(value);
  if (DIGITS_ONLY.test(text)) {
    const n = Number(text);
    return n < 1e12 ? n * 1_000 : n;
  }
  const t = Date.parse(text);
  return Number.isFinite(t) ? t : null;
};

// A monthly limit's length: from the same day the month before (or that
// month's last day) until its reset; 30 days when the reset isn't known.
const monthLength = (resetsAt) => {
  const end = epochMs(resetsAt);
  if (end === null) return MONTH;
  const start = new Date(end);
  const day = start.getUTCDate();
  start.setUTCMonth(start.getUTCMonth() - 1);
  // The month before has no such day, so the date ran over: back to its end.
  if (start.getUTCDate() !== day) start.setUTCDate(0);
  return (end - start.getTime()) / 1_000;
};

export const prettyPlan = (plan) => {
  if (plan === '' || isMissing(plan)) return null;
  const key = String(plan).toLowerCase().replaceAll(PLAN_SEPARATORS, '');
  return PLAN_NAMES[key] ?? title(plan);
};

const makeWindow = ({
  details = [],
  durationSec,
  id,
  label,
  lane = null,
  note = null,
  remaining,
  resetsAt,
  scoped = false,
  short = null,
  used,
}) => {
  let left = clampPercent(remaining);
  if (left === null) {
    const u = clampPercent(used);
    if (u === null) return null;
    left = 100 - u;
  }
  const duration = Number(durationSec);
  return {
    // Extra tooltip lines for the row.
    details,
    durationSec: Number.isFinite(duration) && duration > 0 ? duration : null,
    id,
    label,
    // A limit on part of the plan that leaves the other lanes usable.
    ...(lane && { lane }),
    note,
    remaining: left,
    resetsAt: epochMs(resetsAt),
    // A limit on one model or surface, inside the account's own.
    ...(scoped && { scoped: true }),
    short,
  };
};

const claudeLabel = (kind, scope) => {
  switch (kind) {
    case 'session':
      return { durationSec: 5 * HOUR, label: '5-hour' };
    case 'weekly_all':
      return { durationSec: WEEK, label: 'Weekly' };
    case 'weekly_scoped':
      return {
        durationSec: WEEK,
        label: scope ? `Weekly · ${scope}` : 'Weekly (scoped)',
        scoped: true,
        short: scope ? `Wk · ${scope}` : null,
      };
    default:
      return {
        durationSec: null,
        label: scope ? `${title(kind)} · ${scope}` : title(kind),
        lane: scope,
      };
  }
};

const CLAUDE_LEGACY = [
  ['five_hour', '5-hour', 5 * HOUR, false],
  ['seven_day', 'Weekly', WEEK, false],
  ['seven_day_opus', 'Weekly · Opus', WEEK, true],
  ['seven_day_sonnet', 'Weekly · Sonnet', WEEK, true],
];

// Older responses had no limits array, only these flat fields.
const claudeLegacyWindows = (body) => {
  const windows = [];
  for (const [key, label, durationSec, scoped] of CLAUDE_LEGACY) {
    const raw = body?.[key];
    if (typeof raw?.utilization !== 'number') continue;
    const window = makeWindow({
      durationSec,
      id: `claude:${key}`,
      label,
      resetsAt: raw.resets_at,
      scoped,
      used: raw.utilization,
    });
    if (window) windows.push(window);
  }
  return windows;
};

const percentText = (value) => `${Math.round(Number(value))}%`;

// How much of the weekly limit each surface (Claude Code, chats) used.
const claudeBreakdown = (body) => {
  const rows = Array.isArray(body?.seven_day_breakdown?.rows)
    ? body.seven_day_breakdown.rows
    : [];
  return rows
    .filter((row) => Number(row?.percent_of_limit) > 0)
    .toSorted((a, b) => b.percent_of_limit - a.percent_of_limit)
    .map(
      (row) =>
        `${asText(row.display_name, title(row.key))}: ${percentText(row.percent_of_limit)} of the limit`,
    );
};

// A model's share of the weekly limit, by the model limit's index in
// `limits`.
const claudeShares = (body) => {
  const shares = new Map();
  const list = Array.isArray(body?.weekly_scoped_shares)
    ? body.weekly_scoped_shares
    : [];
  for (const share of list) {
    if (typeof share?.allowance_percent_of_weekly !== 'number') continue;
    shares.set(Number(share.limit_index), share);
  }
  return shares;
};

const shareDetails = (share, scope) => {
  if (!share) return [];
  const used =
    typeof share.used_percent_of_weekly === 'number'
      ? `, ${percentText(share.used_percent_of_weekly)} used so far`
      : '';
  return [
    `${scope} can use up to ${percentText(share.allowance_percent_of_weekly)} of the weekly limit${used}`,
  ];
};

const moneyParts = (value) => {
  const minor = Number(value?.amount_minor);
  const exponent = Number(value?.exponent ?? 2);
  const valid =
    !isMissing(value?.amount_minor) &&
    Number.isFinite(minor) &&
    Number.isSafeInteger(exponent) &&
    exponent >= 0;
  return valid
    ? { currency: asText(value.currency, 'USD'), exponent, minor }
    : null;
};

const formatMoney = ({ currency, exponent, minor }) => {
  const amount = (minor / 10 ** exponent).toFixed(exponent);
  return currency === 'USD' ? `$${amount}` : `${amount} ${currency}`;
};

// One of a card's extra lines under its limits: credits, extra usage or
// usage resets, i.e. what can still be used once a limit runs out. Providers
// add one only when there is something to show.
const credit = (label, value, tip = null) => ({ label, tip, value });

const lines = (...rows) => rows.filter(Boolean);

// A plain count: at most two decimals, none when whole.
const count = (n) => String(Math.round(n * 100) / 100);

const positive = (n) => Number.isFinite(n) && n > 0;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Extra usage (paid beyond the plan), only when it is turned on: what is
// left of its monthly limit, else what it has spent.
const extraUsage = (body) => {
  const spend = body?.spend;
  if (!spend?.enabled && !body?.extra_usage?.is_enabled) return null;
  if (body?.extra_usage?.spend_limit_reached) return 'Limit reached';
  const used = moneyParts(spend?.used);
  if (!used) return null;
  const limit = moneyParts(spend.limit);
  const sameUnit =
    limit?.currency === used.currency && limit.exponent === used.exponent;
  if (!sameUnit || limit.minor <= 0) return `${formatMoney(used)} spent`;
  const left = { ...limit, minor: Math.max(0, limit.minor - used.minor) };
  return `${formatMoney(left)} of ${formatMoney(limit)} left`;
};

// Whether extra usage takes over once the plan's limits are empty.
const claudePaysOn = (body) => {
  const spend = body?.spend;
  if (!spend?.enabled && !body?.extra_usage?.is_enabled) return false;
  if (body?.extra_usage?.spend_limit_reached) return false;
  const used = moneyParts(spend?.used);
  const limit = moneyParts(spend?.limit);
  if (!used || !limit) return true;
  const sameUnit =
    limit.currency === used.currency && limit.exponent === used.exponent;
  return !sameUnit || limit.minor <= 0 || used.minor < limit.minor;
};

// Extra usage, plus a prepaid balance when the endpoint reports one.
const claudeCredits = (body) => {
  const balance = moneyParts(body?.spend?.balance);
  const value = [
    extraUsage(body),
    balance && balance.minor > 0 ? `${formatMoney(balance)} balance` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return value ? credit('Extra usage', value) : null;
};

// Team and Enterprise seats: "team_standard" stays "Team"; a premium Team
// seat ("team_tier_1") becomes "Team Premium". Other tiers only count when
// they say "premium".
const PREMIUM_TEAM_SEAT = /^team_tier_\d+$/u;
const PREMIUM_SEAT = /premium/iu;

export const seatPlan = (plan, seatTier) => {
  if (!plan || typeof seatTier !== 'string') return plan;
  if (plan !== 'Team' && plan !== 'Enterprise') return plan;
  const premium =
    PREMIUM_SEAT.test(seatTier) ||
    (plan === 'Team' && PREMIUM_TEAM_SEAT.test(seatTier));
  return premium ? `${plan} Premium` : plan;
};

// One entry of Claude's `limits`: its id, and its window with `details`.
const claudeLimit = (limit, index, { breakdown, shares }) => {
  const kind = String(limit.kind ?? 'limit');
  const scope =
    limit.scope?.model?.display_name ?? limit.scope?.surface ?? null;
  const id = `claude:${kind}:${scope ?? index}`;
  const window = makeWindow({
    ...claudeLabel(kind, scope),
    details:
      kind === 'weekly_all'
        ? breakdown
        : shareDetails(shares.get(index), scope ?? 'This model'),
    id,
    resetsAt: limit.resets_at,
    used: limit.percent,
  });
  return { id, window };
};

export const parseClaude = (body, meta = {}) => {
  const windows = [];
  const seen = new Set();
  const limits = Array.isArray(body?.limits) ? body.limits : [];
  const extra = {
    breakdown: claudeBreakdown(body),
    shares: claudeShares(body),
  };

  for (const [index, limit] of limits.entries()) {
    if (typeof limit?.percent !== 'number') continue;
    const { id, window } = claudeLimit(limit, index, extra);
    if (seen.has(id)) continue;
    seen.add(id);
    if (window) windows.push(window);
  }

  return {
    extras: lines(claudeCredits(body)),
    note: null,
    paysOn: claudePaysOn(body),
    plan: seatPlan(
      prettyPlan(body?.subscription_type ?? meta.plan),
      meta.seatTier,
    ),
    windows: windows.length > 0 ? windows : claudeLegacyWindows(body),
  };
};

const CODEX_LENGTHS = new Map([
  [5 * HOUR, '5-hour'],
  [MONTH, 'Monthly'],
  [WEEK, 'Weekly'],
]);

const CODEX_SHORT = { '5-hour': '5h', Weekly: 'wk' };

const codexLabel = (seconds, slot) => {
  const known = CODEX_LENGTHS.get(seconds);
  if (known) return known;
  if (Number.isFinite(seconds) && seconds > 0) {
    if (seconds < HOUR)
      return `${Math.max(1, Math.round(seconds / 60))}-minute`;
    if (seconds % DAY === 0)
      return seconds === DAY ? 'Daily' : `${seconds / DAY}-day`;
    return `${Math.round(seconds / HOUR)}-hour`;
  }
  return slot === 'primary' ? 'Primary' : 'Secondary';
};

const MODEL_WORDS = /[\s_-]+/gu;
const GPT_VERSION = /^GPT (?<version>\d)/u;

// "gpt-6-astra" as "GPT-6 Astra".
const modelName = (key) =>
  asText(key)
    .split(MODEL_WORDS)
    .filter(Boolean)
    .map((word) =>
      word.toLowerCase() === 'gpt'
        ? 'GPT'
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ')
    .replace(GPT_VERSION, 'GPT-$<version>');

const unavailableModels = (body) =>
  Object.entries(body?.model_usage ?? {})
    .filter(([, usage]) => usage?.available === false)
    .map(([key]) => modelName(key));

export const codexResetCount = (body) =>
  Number(body?.rate_limit_reset_credits?.available_count) || 0;

// Usage resets the account holds: each refills Codex's limits at once.
// `resets` is the reset list (/wham/rate-limit-reset-credits), read only when
// there are some, for when the next one expires.
const codexResets = (body, resets) => {
  const available = codexResetCount(body);
  if (available <= 0) return null;
  const list = Array.isArray(resets?.credits) ? resets.credits : [];
  const expiries = list
    .filter((reset) => reset?.status === 'available')
    .map((reset) => epochMs(reset.expires_at))
    .filter((at) => at !== null);
  const next = expiries.length > 0 ? Math.min(...expiries) : null;
  const expires = next ? ` The next one expires ${shortDate(next)}.` : '';
  return credit(
    'Usage resets',
    `${available} available`,
    `Each one refills the limits at once.${expires}`,
  );
};

// Codex's estimate of what the credits buy, as "low–high".
const messageRange = (range) => {
  const [low, high] = Array.isArray(range) ? range.map(Number) : [];
  if (!positive(high)) return null;
  return low !== high && low > 0 ? `${low}–${high}` : String(high);
};

// Purchased credits, spent once the plan's limits run out.
const codexCredits = (body) => {
  const credits = body?.credits;
  if (credits?.unlimited === true) return credit('Credits', 'Unlimited');
  const balance = Number(credits?.balance);
  if (credits?.has_credits !== true || !positive(balance)) return null;
  const local = messageRange(credits.approx_local_messages);
  const cloud = messageRange(credits.approx_cloud_messages);
  const tip = [
    local ? `About ${local} local messages` : null,
    cloud ? `about ${cloud} cloud tasks` : null,
  ]
    .filter(Boolean)
    .join(', or ');
  return credit('Credits', `${count(balance)} left`, tip || null);
};

const codexNote = (body) => {
  if (body?.rate_limit?.limit_reached) return 'Limit reached';
  const blocked = unavailableModels(body);
  return blocked.length > 0 ? `${blocked.join(', ')} unavailable` : null;
};

export const parseCodex = (body, { resets = null } = {}) => {
  const windows = [];
  const seen = new Set();

  const add = (slot, raw, prefix = null) => {
    if (isMissing(raw?.used_percent)) return;
    const used = Number(raw.used_percent);
    if (!Number.isFinite(used)) return;
    const seconds = Number(raw.limit_window_seconds) || null;
    const base = codexLabel(seconds, slot);
    const id = `codex:${prefix ?? 'codex'}:${slot}`;
    if (seen.has(id)) return;
    seen.add(id);
    const window = makeWindow({
      durationSec: seconds,
      id,
      label: prefix ? `${prefix} · ${base}` : base,
      resetsAt: raw.reset_at,
      scoped: Boolean(prefix),
      short: prefix ? `${prefix} ${CODEX_SHORT[base] ?? base}` : null,
      used,
    });
    if (window) windows.push(window);
  };

  const rate = body?.rate_limit ?? {};
  add('primary', rate.primary_window);
  add('secondary', rate.secondary_window);

  const extra = Array.isArray(body?.additional_rate_limits)
    ? body.additional_rate_limits
    : [];
  for (const entry of extra) {
    const limit = entry?.rate_limit ?? entry;
    const name = entry?.limit_name ?? entry?.metered_feature ?? 'Extra';
    add('primary', limit?.primary_window, name);
    add('secondary', limit?.secondary_window, name);
  }

  return {
    account: isText(body?.email) ? body.email : null,
    extras: lines(codexCredits(body), codexResets(body, resets)),
    note: codexNote(body),
    paysOn: codexCredits(body) !== null,
    plan: prettyPlan(body?.plan_type),
    windows,
  };
};

const COPILOT_LABELS = {
  chat: 'Chat',
  completions: 'Completions',
  premium_interactions: 'Premium requests',
};

// Agents run on premium requests, or AI credits on the plans billed by tokens
// (all but older annual ones); the other quotas are lanes beside them.
const COPILOT_LANES = new Set(['chat', 'completions']);

const COPILOT_SHORT = {
  chat: 'Chat',
  completions: 'Completions',
  premium_interactions: 'Premium',
};

const isTokenBilled = (body) =>
  [body, body?.quota_snapshots?.premium_interactions].some(
    (part) => part?.token_based_billing === true,
  );

// What the main limit and its unit are called.
const copilotWords = (body) => {
  if (!isTokenBilled(body)) {
    return {
      labels: COPILOT_LABELS,
      shorts: COPILOT_SHORT,
      unit: 'premium request',
    };
  }
  const main = { premium_interactions: 'AI credits' };
  return {
    labels: { ...COPILOT_LABELS, ...main },
    shorts: { ...COPILOT_SHORT, ...main },
    unit: 'AI credit',
  };
};

// GitHub also lists quotas the account has no share of (Copilot Free's AI
// credits, or a seat whose company shares one pool), as 0 of 0.
const hasNoShare = (quota) =>
  !isMissing(quota.entitlement) && Number(quota.entitlement) <= 0;

const copilotPercent = (quota) => {
  if (!isMissing(quota.percent_remaining)) {
    const percent = Number(quota.percent_remaining);
    if (Number.isFinite(percent)) return percent;
  }
  const entitlement = Number(quota.entitlement);
  const remaining = Number(quota.remaining);
  return entitlement > 0 && Number.isFinite(remaining)
    ? (remaining / entitlement) * 100
    : null;
};

// The requests left under a window's bar; past the quota, by how many,
// unless they are billed as extra usage (shown on its own line).
const copilotLeft = (quota) => {
  const entitlement = Number(quota.entitlement);
  const remaining = Number(quota.remaining);
  const known =
    positive(entitlement) &&
    !isMissing(quota.remaining) &&
    Number.isFinite(remaining);
  if (!known) return null;
  if (remaining < 0 && quota.overage_permitted !== true) {
    return `Over quota by ${Math.round(-remaining)}`;
  }
  return `${Math.max(0, Math.round(remaining))} of ${Math.round(entitlement)} left`;
};

// What is billed beyond the plan, when the account allows it.
const copilotCredits = (snapshots, unit) => {
  const extra = Object.values(snapshots)
    .filter((quota) => quota?.overage_permitted === true)
    .reduce((sum, quota) => sum + (Number(quota.overage_count) || 0), 0);
  return positive(extra)
    ? credit('Extra usage', plural(Math.round(extra), unit))
    : null;
};

// The note at the bottom of a card with no bars: an ended subscription, the
// AI credits used where the account has no limit of its own, or all-unlimited
// lanes; otherwise GitHub sent no quotas at all.
const copilotNote = (body, snapshots) => {
  if (body?.access_type_sku === 'subscription_ended') {
    return 'Subscription ended';
  }
  const used = Number(snapshots.premium_interactions?.credits_used);
  if (isTokenBilled(body) && positive(used)) {
    return `${plural(Math.round(used), 'AI credit')} used`;
  }
  const quotas = Object.values(snapshots).filter(Boolean);
  return quotas.length > 0 && quotas.every((quota) => quota.unlimited === true)
    ? 'Unlimited'
    : 'No usage data';
};

// Copilot Free may report its lanes the older way: what is left in
// `limited_user_quotas`, of the month's `monthly_quotas`.
const copilotFreeQuotas = (body) => {
  const left = body?.limited_user_quotas ?? {};
  const monthly = body?.monthly_quotas ?? {};
  return Object.fromEntries(
    Object.keys(monthly)
      .filter((key) => !isMissing(left[key]))
      .map((key) => [key, { entitlement: monthly[key], remaining: left[key] }]),
  );
};

const FREE_SKU = /^free_limited/u;
const copilotPlan = (body) =>
  FREE_SKU.test(asText(body?.access_type_sku))
    ? 'Free'
    : prettyPlan(body?.copilot_plan);

export const parseCopilot = (body) => {
  const windows = [];
  const { labels, shorts, unit } = copilotWords(body);
  const free = copilotFreeQuotas(body);
  const isFree = Object.keys(free).length > 0;
  const resetsAt =
    body?.quota_reset_date_utc ??
    (isFree ? body.limited_user_reset_date : null);
  const snapshots = { ...free, ...body?.quota_snapshots };
  for (const [key, quota] of Object.entries(snapshots)) {
    if (!quota || quota.unlimited || hasNoShare(quota)) continue;
    const percent = copilotPercent(quota);
    if (percent === null) continue;
    const window = makeWindow({
      durationSec: monthLength(resetsAt),
      id: `copilot:${key}`,
      label: labels[key] ?? title(key),
      lane: COPILOT_LANES.has(key) ? key : null,
      note: copilotLeft(quota),
      remaining: percent,
      resetsAt,
      short: shorts[key] ?? null,
    });
    if (window) windows.push(window);
  }
  return {
    account: isText(body?.login) ? body.login : null,
    extras: lines(copilotCredits(snapshots, unit)),
    note: windows.length > 0 ? null : copilotNote(body, snapshots),
    openLane: Object.values(snapshots).some(
      (quota) => quota?.unlimited === true,
    ),
    paysOn: snapshots.premium_interactions?.overage_permitted === true,
    plan: isFree ? 'Free' : copilotPlan(body),
    windows,
  };
};

const OPENCODE_LIMITS = [
  ['rolling', '5-hour', 5 * HOUR],
  ['weekly', 'Weekly', WEEK],
  ['monthly', 'Monthly', MONTH],
];

export const parseOpenCode = (body) => {
  const usage = body?.usage ?? body ?? {};
  const windows = [];
  let note = null;
  for (const [key, label, durationSec] of OPENCODE_LIMITS) {
    const meter = usage?.[key];
    if (typeof meter?.percent !== 'number') continue;
    if (meter.status && meter.status !== 'ok') {
      note =
        meter.status === 'rate-limited' ? 'Rate limited' : String(meter.status);
    }
    const window = makeWindow({
      durationSec:
        key === 'monthly' ? monthLength(meter.resetsAt) : durationSec,
      id: `opencode:${key}`,
      label,
      resetsAt: meter.resetsAt,
      used: meter.percent,
    });
    if (window) windows.push(window);
  }
  return { note, plan: null, windows };
};

// The billing cycle's length, when Cursor gives both ends; else the month
// before its end.
const cursorCycle = (body) => {
  const start = epochMs(body?.billingCycleStart ?? body?.billing_cycle_start);
  const end = epochMs(body?.billingCycleEnd ?? body?.billing_cycle_end);
  return start !== null && end !== null && end > start
    ? (end - start) / 1_000
    : monthLength(end);
};

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

// The included usage spent in dollars, at API prices, as its own line. Without
// Cursor's `limit` (the plan's $20): that is for other companies' models, while
// the spend also counts Cursor's own (Auto), which have a bigger allowance, so
// "$0.49 of $20.00" would contradict the bars. Cursor counts it in cents.
const CURSOR_SPEND_TIP =
  "Included usage so far, at API prices. The bars show how much of the plan is left; Cursor's own models have a bigger allowance than others.";

// What Cursor says was spent, else what is gone of the limit, which stops at
// the limit though the usage goes on.
const cursorSpent = ({ limit, remaining, totalSpend }) => {
  if (!isMissing(totalSpend)) return Number(totalSpend);
  return isMissing(limit) || isMissing(remaining)
    ? NaN
    : Math.max(0, Number(limit) - Number(remaining));
};

const cursorSpend = (usage) => {
  const spent = cursorSpent(usage);
  return Number(usage?.limit) > 0 && Number.isFinite(spent)
    ? credit('Spent', dollars(spent), CURSOR_SPEND_TIP)
    : null;
};

const cursorPlan = (body) =>
  prettyPlan(
    body?.planInfo?.planName ??
      body?.planInfo?.name ??
      body?.planName ??
      body?.plan?.name ??
      null,
  );

// On-demand spending (paid beyond the plan): what is left of the person's
// limit, else the team's pooled one; with no limit, what it has spent.
// Cursor counts it in cents.
const cursorCredits = (body) => {
  const spend = body?.spendLimitUsage ?? body?.spend_limit_usage;
  if (!spend || typeof spend !== 'object') return null;
  const num = (key) => {
    const n = Number(spend[key]);
    return isMissing(spend[key]) || !Number.isFinite(n) ? null : n;
  };
  const own = num('individualLimit') > 0;
  const prefix = own ? 'individual' : 'pooled';
  const limit = num(`${prefix}Limit`);
  const used = num(`${prefix}Used`);
  if (limit > 0) {
    const left =
      num(`${prefix}Remaining`) ?? (used === null ? null : limit - used);
    if (left === null) return null;
    const value = `${dollars(Math.max(0, left))} of ${dollars(limit)} left`;
    return { paysOn: left > 0, row: credit('On-demand', value) };
  }
  const spent = num('totalSpend') ?? used;
  return spent > 0
    ? { paysOn: true, row: credit('On-demand', `${dollars(spent)} spent`) }
    : null;
};

export const parseCursor = (body) => {
  const usage =
    body?.planUsage ?? body?.plan_usage ?? body?.usage ?? body ?? {};
  const windows = [];
  const durationSec = cursorCycle(body);
  const resetsAt = body?.billingCycleEnd ?? body?.billing_cycle_end;
  const add = ({ id, label, lane = null, used }) => {
    const n = Number(used);
    if (!Number.isFinite(n)) return;
    const window = makeWindow({
      durationSec,
      id: `cursor:${id}`,
      label,
      lane,
      resetsAt,
      short: label,
      used: n,
    });
    if (window) windows.push(window);
  };

  add({
    id: 'total',
    label: 'Included',
    used: usage.totalPercentUsed ?? usage.total_percent_used,
  });
  const auto = Number(usage.autoPercentUsed ?? usage.auto_percent_used);
  const api = Number(usage.apiPercentUsed ?? usage.api_percent_used);
  if (auto > 0 || windows.length === 0) {
    add({ id: 'auto', label: 'Auto', lane: 'auto', used: auto });
  }
  if (api > 0 || windows.length === 0) {
    add({ id: 'api', label: 'API', lane: 'api', used: api });
  }

  const onDemand = cursorCredits(body);
  return {
    extras: lines(cursorSpend(usage), onDemand?.row),
    note: null,
    // An unused lane gets no window above.
    openLane: [auto, api].some((used) => used <= 0),
    paysOn: onDemand?.paysOn === true,
    plan: cursorPlan(body),
    windows,
  };
};

const groupLabel = (name) => {
  const text = asText(name, 'Antigravity');
  if (GEMINI_GROUP.test(text)) return 'Gemini';
  if (CLAUDE_GPT_GROUP.test(text)) return 'Claude/GPT';
  return text;
};

const GROUP_SHORT = { 'Claude/GPT': 'C/GPT' };

const BUCKET_WINDOWS = {
  '5h': { durationSec: 5 * HOUR, label: '5-hour', short: '5h' },
  weekly: { durationSec: WEEK, label: 'Weekly', short: 'wk' },
};

const isDeadReset = (value) => {
  if (!value) return true;
  const text = String(value);
  return text.startsWith('1970-01-01') || text.startsWith('1970-01-02');
};

// The JSON object a CLI or helper printed, skipping any banner before it.
export const parseJsonReply = (stdout) => {
  const text = asText(stdout);
  const start = text.indexOf('{');
  if (start === -1) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
};

const antigravityWindow = (group, bucket) => {
  const fraction = Number(bucket?.remaining_fraction);
  if (isMissing(bucket?.remaining_fraction) || !Number.isFinite(fraction)) {
    return null;
  }
  const known = BUCKET_WINDOWS[bucket.window];
  const windowName = known?.label ?? title(bucket.name ?? 'Limit');
  const groupName = groupLabel(group?.name);
  const label = `${groupName} · ${windowName}`;
  return makeWindow({
    durationSec: known?.durationSec ?? null,
    id: `agy:${group?.name ?? 'group'}:${bucket?.id ?? label}`,
    label,
    lane: groupName,
    remaining: fraction * 100,
    resetsAt: isDeadReset(bucket?.reset_time) ? null : bucket.reset_time,
    short: `${GROUP_SHORT[groupName] ?? groupName} ${known?.short ?? windowName}`,
  });
};

export const parseAntigravity = (stdout) => {
  const text = asText(stdout);
  if (!text.includes('{')) {
    return { error: 'No usage reply', note: null, plan: null, windows: [] };
  }
  const data = parseJsonReply(text);
  if (!data) {
    return {
      error: 'Invalid usage reply',
      note: null,
      plan: null,
      windows: [],
    };
  }
  if (data.status && data.status !== 'SUCCESS') {
    return { error: String(data.status), note: null, plan: null, windows: [] };
  }

  const groups = data.command?.data?.groups ?? data.data?.groups ?? [];
  const windows = [];
  for (const group of groups) {
    const buckets = group?.buckets ?? [];
    for (const bucket of buckets) {
      const window = antigravityWindow(group, bucket);
      if (window) windows.push(window);
    }
  }

  return { note: null, plan: null, windows };
};

// Google AI credits, which Antigravity spends once a limit runs out; the tier
// helpers print only their amount and the least a request needs.
export const antigravityCredits = (reply) => {
  const amount = Number(reply?.credits?.amount);
  if (isMissing(reply?.credits?.amount) || !positive(amount)) return null;
  const minimum = Number(reply.credits.minimum);
  const short = minimum > 0 && amount < minimum;
  return credit(
    'Credits',
    `${count(amount)} AI credits${short ? ' (too few to use)' : ''}`,
    minimum > 0 ? `Requests need at least ${count(minimum)} credits` : null,
  );
};

// Whether those credits are enough to take over from an empty limit.
export const antigravityPaysOn = (reply) => {
  const amount = Number(reply?.credits?.amount);
  return positive(amount) && amount >= (Number(reply.credits.minimum) || 0);
};

export const antigravityTier = (reply) => {
  const known = ANTIGRAVITY_TIERS.get(asText(reply?.tierId));
  if (known) return known;
  const name = asText(reply?.tierName).replace(GOOGLE_AI_PREFIX, '');
  return name || null;
};
