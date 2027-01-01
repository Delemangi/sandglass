// Codex's usage reply as a card's windows, plan and extra lines.
import { backAt, shortDate } from '../format.js';
import {
  count,
  credit,
  DAY,
  epochMs,
  HOUR,
  isMissing,
  isText,
  lines,
  makeWindow,
  modelName,
  MONTH,
  monthLength,
  positive,
  prettyPlan,
  WEEK,
} from './common.js';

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

// "GPT-6 Astra unavailable until 14:30": the models the account can't use now,
// those back at the same time together.
const unavailableModels = (body, now) => {
  const blocked = Object.entries(body?.model_usage ?? {})
    .filter(([, usage]) => usage?.available === false)
    .map(([key, usage]) => {
      const at = epochMs(usage.available_at);
      return {
        name: modelName(key),
        until: at !== null && at > now ? ` until ${backAt(at, now)}` : '',
      };
    });
  return Object.entries(Object.groupBy(blocked, ({ until }) => until))
    .map(
      ([until, models]) =>
        `${models.map(({ name }) => name).join(', ')} unavailable${until}`,
    )
    .join('; ');
};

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

const isSpendReached = (body) => body?.spend_control?.reached === true;

const codexNote = (body, now) => {
  if (isSpendReached(body)) return 'Spending limit reached';
  if (body?.rate_limit?.limit_reached) return 'Limit reached';
  return unavailableModels(body, now) || null;
};

const SPEND_UNITS = {
  credit: (left, limit) => `${count(left)} of ${count(limit)} credits left`,
  usd: (left, limit) => `$${left.toFixed(2)} of $${limit.toFixed(2)} left`,
};

// The person's own monthly spending limit, which a workspace can set. Once it
// is reached Codex stops, whatever the other limits have left. Null when there
// is none; one in a unit not known here shows only once it is reached.
const spendWindow = (body) => {
  const own = body?.spend_control?.individual_limit;
  const describe = SPEND_UNITS[own?.unit ?? 'credit'];
  const limit = Number(own?.limit);
  const used = Number(own?.used);
  const isReached = isSpendReached(body);
  const isKnown = describe && positive(limit) && Number.isFinite(used);
  if (!isKnown && !isReached) return null;
  const left = Math.max(0, limit - used);
  // Until Codex says it is reached, a last bit is left.
  const share = Math.max((left / limit) * 100, 0.1);
  return makeWindow({
    durationSec: monthLength(own?.reset_at),
    id: 'codex:spend',
    label: 'Spending limit',
    note: isKnown ? describe(left, limit) : null,
    remaining: isReached ? 0 : share,
    resetsAt: own?.reset_at,
    short: 'Spend',
  });
};

// Whether credits take over once the plan's limits are empty.
const codexPaysOn = (body) =>
  codexCredits(body) !== null && !isSpendReached(body);

export const parseCodex = (body, { now = Date.now(), resets = null } = {}) => {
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
  windows.push(...lines(spendWindow(body)));

  return {
    account: isText(body?.email) ? body.email : null,
    extras: lines(codexCredits(body), codexResets(body, resets)),
    note: codexNote(body, now),
    paysOn: codexPaysOn(body),
    plan: prettyPlan(body?.plan_type),
    windows,
  };
};
