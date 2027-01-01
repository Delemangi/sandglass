// What the providers' parsers share: numbers, dates, plan names and windows.

export const HOUR = 3_600;
export const DAY = 24 * HOUR;
export const WEEK = 7 * DAY;
export const MONTH = 30 * DAY;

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

const PLAN_SEPARATORS = /[\s_-]+/gu;
const WORD_SEPARATORS = /[_-]+/gu;
const WORD_STARTS = /\b\w/gu;
const DIGITS_ONLY = /^\d+$/u;
export const isMissing = (value) => value === null || value === undefined;

export const isText = (value) =>
  typeof value === 'string' && value.trim() !== '';

export const asText = (value, fallback = '') =>
  isMissing(value) ? fallback : String(value);

export const title = (text) =>
  asText(text)
    .replaceAll(WORD_SEPARATORS, ' ')
    .replaceAll(WORD_STARTS, (c) => c.toUpperCase());

const MODEL_WORDS = /[\s_-]+/gu;
const GPT_VERSION = /^GPT (?<version>\d)/u;

// "gpt-6-astra" as "GPT-6 Astra".
export const modelName = (key) =>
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
export const monthLength = (resetsAt) => {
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

export const makeWindow = ({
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

// One of a card's extra lines under its limits: credits, extra usage or
// usage resets, i.e. what can still be used once a limit runs out. Providers
// add one only when there is something to show.
export const credit = (label, value, tip = null) => ({ label, tip, value });

export const lines = (...rows) => rows.filter(Boolean);

// A plain count: at most two decimals, none when whole.
export const count = (n) => String(Math.round(n * 100) / 100);

export const positive = (n) => Number.isFinite(n) && n > 0;

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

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
