// Claude's usage reply as a card's windows, plan and extra lines.
import {
  asText,
  credit,
  HOUR,
  isMissing,
  lines,
  makeWindow,
  prettyPlan,
  title,
  WEEK,
} from './common.js';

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
