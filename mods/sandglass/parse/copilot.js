// Copilot's usage reply as a card's windows, plan and extra lines.
import {
  asText,
  credit,
  isMissing,
  isText,
  lines,
  makeWindow,
  monthLength,
  plural,
  positive,
  prettyPlan,
  title,
} from './common.js';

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
