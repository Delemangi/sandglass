const HOUR = 3_600;
const WEEK = 7 * 24 * HOUR;
const MONTH = 30 * 24 * HOUR;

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
  note = null,
  remaining,
  resetsAt,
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
    note,
    remaining: left,
    resetsAt: epochMs(resetsAt),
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
        short: scope ? `Wk · ${scope}` : null,
      };
    default:
      return {
        durationSec: null,
        label: scope ? `${title(kind)} · ${scope}` : title(kind),
      };
  }
};

const CLAUDE_LEGACY = [
  ['five_hour', '5-hour', 5 * HOUR],
  ['seven_day', 'Weekly', WEEK],
  ['seven_day_opus', 'Weekly · Opus', WEEK],
  ['seven_day_sonnet', 'Weekly · Sonnet', WEEK],
];

// Older responses had no limits array, only these flat fields.
const claudeLegacyWindows = (body) => {
  const windows = [];
  for (const [key, label, durationSec] of CLAUDE_LEGACY) {
    const raw = body?.[key];
    if (typeof raw?.utilization !== 'number') continue;
    const window = makeWindow({
      durationSec,
      id: `claude:${key}`,
      label,
      resetsAt: raw.resets_at,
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

const money = (value) => {
  const minor = Number(value?.amount_minor);
  const exponent = Number(value?.exponent ?? 2);
  if (
    isMissing(value?.amount_minor) ||
    !Number.isFinite(minor) ||
    !Number.isSafeInteger(exponent) ||
    exponent < 0
  ) {
    return null;
  }
  const amount = (minor / 10 ** exponent).toFixed(exponent);
  const currency = asText(value.currency, 'USD');
  return currency === 'USD' ? `$${amount}` : `${amount} ${currency}`;
};

// Extra usage (paid beyond the plan), only when it is turned on.
const claudeNote = (body) => {
  const spend = body?.spend;
  if (!spend?.enabled && !body?.extra_usage?.is_enabled) return null;
  if (body?.extra_usage?.spend_limit_reached) {
    return 'Extra usage spend limit reached';
  }
  const used = money(spend?.used);
  if (!used) return null;
  const sameCurrency =
    asText(spend.limit?.currency, 'USD') === asText(spend.used.currency, 'USD');
  const limit = sameCurrency ? money(spend.limit) : null;
  return limit
    ? `Extra usage: ${used} of ${limit} spent`
    : `Extra usage: ${used} spent`;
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
    note: claudeNote(body),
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

const creditsNote = (body) => {
  const resetCredits =
    Number(body?.rate_limit_reset_credits?.available_count) || 0;
  if (resetCredits > 0) {
    return `${resetCredits} reset credit${resetCredits === 1 ? '' : 's'} available`;
  }
  if (body?.credits?.has_credits && Number(body.credits.balance) > 0) {
    return `$${body.credits.balance} credits`;
  }
  return null;
};

const codexNote = (body) => {
  if (body?.rate_limit?.limit_reached) return 'Limit reached';
  const blocked = unavailableModels(body);
  const notes = [
    blocked.length > 0 ? `${blocked.join(', ')} unavailable` : null,
    creditsNote(body),
  ].filter(Boolean);
  return notes.length > 0 ? notes.join(' · ') : null;
};

export const parseCodex = (body) => {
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
    note: codexNote(body),
    plan: prettyPlan(body?.plan_type),
    windows,
  };
};

const COPILOT_LABELS = {
  chat: 'Chat',
  completions: 'Completions',
  premium_interactions: 'Premium requests',
};

const COPILOT_SHORT = {
  chat: 'Chat',
  completions: 'Completions',
  premium_interactions: 'Premium',
};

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

const copilotNote = (over, windows) => {
  if (over > 0) return `Over quota by ${over}`;
  return windows.length > 0 ? null : 'Unlimited';
};

export const parseCopilot = (body) => {
  const windows = [];
  let over = 0;
  const snapshots = body?.quota_snapshots ?? {};
  for (const [key, quota] of Object.entries(snapshots)) {
    if (!quota || quota.unlimited) continue;
    const percent = copilotPercent(quota);
    if (percent === null) continue;
    const remaining = Number(quota.remaining);
    if (remaining < 0) over = Math.max(over, -remaining);
    const entitlement = Number(quota.entitlement);
    const window = makeWindow({
      durationSec: MONTH,
      id: `copilot:${key}`,
      label: COPILOT_LABELS[key] ?? title(key),
      note:
        entitlement > 0 &&
        !isMissing(quota.remaining) &&
        Number.isFinite(remaining)
          ? `${Math.max(0, Math.round(remaining))} of ${Math.round(entitlement)} left`
          : null,
      remaining: percent,
      resetsAt: body?.quota_reset_date_utc,
      short: COPILOT_SHORT[key] ?? null,
    });
    if (window) windows.push(window);
  }
  return {
    account: isText(body?.login) ? body.login : null,
    note: copilotNote(over, windows),
    plan: prettyPlan(body?.copilot_plan),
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
      durationSec,
      id: `opencode:${key}`,
      label,
      resetsAt: meter.resetsAt,
      used: meter.percent,
    });
    if (window) windows.push(window);
  }
  return { note, plan: null, windows };
};

// The billing cycle's length, when Cursor gives both ends; else a month.
const cursorCycle = (body) => {
  const start = epochMs(body?.billingCycleStart ?? body?.billing_cycle_start);
  const end = epochMs(body?.billingCycleEnd ?? body?.billing_cycle_end);
  return start !== null && end !== null && end > start
    ? (end - start) / 1_000
    : MONTH;
};

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

// The included usage left in dollars; Cursor counts it in cents.
const cursorNote = (usage) => {
  if (isMissing(usage?.limit) || isMissing(usage?.remaining)) return null;
  const limit = Number(usage.limit);
  const remaining = Number(usage.remaining);
  return Number.isFinite(limit) && Number.isFinite(remaining) && limit > 0
    ? `${dollars(Math.max(0, remaining))} of ${dollars(limit)} left`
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

export const parseCursor = (body) => {
  const usage =
    body?.planUsage ?? body?.plan_usage ?? body?.usage ?? body ?? {};
  const windows = [];
  const durationSec = cursorCycle(body);
  const resetsAt = body?.billingCycleEnd ?? body?.billing_cycle_end;
  const add = (id, label, used) => {
    const n = Number(used);
    if (!Number.isFinite(n)) return;
    const window = makeWindow({
      durationSec,
      id: `cursor:${id}`,
      label,
      resetsAt,
      short: label,
      used: n,
    });
    if (window) windows.push(window);
  };

  add('total', 'Included', usage.totalPercentUsed ?? usage.total_percent_used);
  const auto = Number(usage.autoPercentUsed ?? usage.auto_percent_used);
  const api = Number(usage.apiPercentUsed ?? usage.api_percent_used);
  if (auto > 0 || windows.length === 0) add('auto', 'Auto', auto);
  if (api > 0 || windows.length === 0) add('api', 'API', api);

  return { note: cursorNote(usage), plan: cursorPlan(body), windows };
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
  if (!Number.isFinite(fraction)) return null;
  const known = BUCKET_WINDOWS[bucket.window];
  const windowName = known?.label ?? title(bucket.name ?? 'Limit');
  const groupName = groupLabel(group?.name);
  const label = `${groupName} · ${windowName}`;
  return makeWindow({
    durationSec: known?.durationSec ?? null,
    id: `agy:${group?.name ?? 'group'}:${bucket?.id ?? label}`,
    label,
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

export const antigravityTier = (reply) => {
  const known = ANTIGRAVITY_TIERS.get(asText(reply?.tierId));
  if (known) return known;
  const name = asText(reply?.tierName).replace(GOOGLE_AI_PREFIX, '');
  return name || null;
};
