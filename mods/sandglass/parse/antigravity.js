// Antigravity's usage reply as a card's windows, and its plan and credits.
import {
  asText,
  count,
  credit,
  HOUR,
  isMissing,
  makeWindow,
  parseJsonReply,
  positive,
  title,
  WEEK,
} from './common.js';

const ANTIGRAVITY_TIERS = new Map([
  ['free-tier', 'Free'],
  ['g1-pro-tier', 'Pro'],
  ['g1-ultra-tier', 'Ultra'],
  ['standard-tier', 'Standard'],
]);

const GOOGLE_AI_PREFIX = /^Google AI\s+/u;
const GEMINI_GROUP = /^gemini/iu;
const CLAUDE_GPT_GROUP = /claude.*gpt/iu;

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

// "Models within this group: Gemini Neon, Gemini Carbon" as a line for the
// group's limits; none when it says something else.
const GROUP_MODELS = /^models within this group:\s*(?<models>\S.*)$/iu;
const groupModels = (group) => {
  const models = GROUP_MODELS.exec(asText(group?.description).trim());
  return models ? [`Covers ${models.groups.models}`] : [];
};

const isDeadReset = (value) => {
  if (!value) return true;
  const text = String(value);
  return text.startsWith('1970-01-01') || text.startsWith('1970-01-02');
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
    details: groupModels(group),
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
