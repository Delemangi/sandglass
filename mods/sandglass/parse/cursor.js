// Cursor's usage reply as a card's windows, plan and extra lines.
import {
  credit,
  epochMs,
  isMissing,
  isText,
  lines,
  makeWindow,
  modelName,
  monthLength,
  prettyPlan,
} from './common.js';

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

// Cursor lists each model once per effort and speed ("grok-4.7-high-fast"), and
// some also under its own name ("cursor-grok-4.7").
const NOT_THE_MODEL = new Set([
  'cursor',
  'fast',
  'high',
  'low',
  'max',
  'medium',
  'xhigh',
]);
const withoutVariant = (model) =>
  model
    .split('-')
    .filter((word) => !NOT_THE_MODEL.has(word))
    .join('-');

// The models that count as Auto, with its bigger allowance.
const autoModels = (body) => {
  const list = Array.isArray(body?.autoBucketModels)
    ? body.autoBucketModels
    : [];
  const names = list
    .filter((model) => isText(model))
    .map((model) => modelName(withoutVariant(model)))
    .map((name) => (name === 'Default' ? 'Auto' : name))
    .filter(Boolean);
  return names.length > 0 ? [`Covers ${[...new Set(names)].join(', ')}`] : [];
};

export const parseCursor = (body) => {
  const usage =
    body?.planUsage ?? body?.plan_usage ?? body?.usage ?? body ?? {};
  const windows = [];
  const durationSec = cursorCycle(body);
  const resetsAt = body?.billingCycleEnd ?? body?.billing_cycle_end;
  const add = ({ details = [], id, label, lane = null, used }) => {
    const n = Number(used);
    if (!Number.isFinite(n)) return;
    const window = makeWindow({
      details,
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
    add({
      details: autoModels(body),
      id: 'auto',
      label: 'Auto',
      lane: 'auto',
      used: auto,
    });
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
