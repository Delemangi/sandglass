import assert from 'node:assert/strict';
import test from 'node:test';

import {
  antigravityCredits,
  antigravityPaysOn,
  antigravityTier,
  parseAntigravity,
} from '../mods/sandglass/parse/antigravity.js';
import { parseClaude, seatPlan } from '../mods/sandglass/parse/claude.js';
import { parseCodex } from '../mods/sandglass/parse/codex.js';
import {
  epochMs,
  parseJsonReply,
  prettyPlan,
} from '../mods/sandglass/parse/common.js';
import { parseCopilot } from '../mods/sandglass/parse/copilot.js';
import { parseCursor } from '../mods/sandglass/parse/cursor.js';
import { parseOpenCode } from '../mods/sandglass/parse/opencode.js';
import { isSpent } from '../mods/sandglass/state.js';

test('epochMs accepts ISO, epoch seconds and epoch milliseconds', () => {
  assert.equal(
    epochMs('2026-11-30T00:20:00.37033+01:00'),
    Date.parse('2026-11-30T00:20:00.37033+01:00'),
  );
  assert.equal(epochMs(1_796_161_175), 1_796_161_175_000);
  assert.equal(epochMs(1_796_161_175_000), 1_796_161_175_000);
  assert.equal(epochMs('1796161175000'), 1_796_161_175_000);
  assert.equal(epochMs('1796161175'), 1_796_161_175_000);
  assert.equal(epochMs(null), null);
});

test('prettyPlan keeps plan names readable', () => {
  assert.equal(prettyPlan('prolite'), 'Pro Lite');
  assert.equal(prettyPlan('individual'), 'Individual');
  assert.equal(prettyPlan('max_20x'), 'Max 20x');
  assert.equal(prettyPlan(null), null);
});

test('Claude limits array becomes remaining windows', () => {
  const body = {
    limits: [
      {
        kind: 'session',
        percent: 52,
        resets_at: '2026-11-30T00:20:00+01:00',
        scope: null,
      },
      {
        kind: 'weekly_all',
        percent: 21,
        resets_at: '2026-12-04T20:00:00+01:00',
        scope: null,
      },
      {
        kind: 'weekly_scoped',
        percent: 5,
        resets_at: '2026-12-04T20:00:00+01:00',
        scope: { model: { display_name: 'Fable' } },
      },
    ],
    subscription_type: 'pro',
  };
  const parsed = parseClaude(body);
  assert.equal(parsed.plan, 'Pro');
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [
      ['5-hour', 48],
      ['Weekly', 79],
      ['Weekly · Fable', 95],
    ],
  );
  assert.equal(parsed.windows[0].durationSec, 18_000);
  assert.equal(parsed.windows[1].durationSec, 604_800);
  assert.deepEqual(
    parsed.windows.map((w) => Boolean(w.scoped)),
    [false, false, true],
  );
});

test('Claude legacy fields still parse', () => {
  const parsed = parseClaude({
    five_hour: { resets_at: '2026-11-30T00:00:00Z', utilization: 10 },
    seven_day: { resets_at: '2026-12-04T00:00:00Z', utilization: 30 },
    seven_day_opus: { resets_at: '2026-12-04T00:00:00Z', utilization: 50 },
  });
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [
      ['5-hour', 90],
      ['Weekly', 70],
      ['Weekly · Opus', 50],
    ],
  );
  assert.deepEqual(
    parsed.windows.map((w) => Boolean(w.scoped)),
    [false, false, true],
  );
});

test('Codex windows, additional limits and reset credits', () => {
  const parsed = parseCodex({
    additional_rate_limits: [
      {
        limit_name: 'spark',
        rate_limit: {
          primary_window: {
            limit_window_seconds: 18_000,
            reset_at: 1_796_161_175,
            used_percent: 10,
          },
        },
      },
    ],
    credits: { balance: '0', has_credits: false },
    plan_type: 'prolite',
    rate_limit: {
      limit_reached: false,
      primary_window: {
        limit_window_seconds: 604_800,
        reset_at: 1_796_161_175,
        used_percent: 49,
      },
      secondary_window: null,
    },
    rate_limit_reset_credits: { available_count: 3 },
  });
  assert.equal(parsed.plan, 'Pro Lite');
  assert.equal(parsed.note, null);
  assert.deepEqual(parsed.extras, [
    {
      label: 'Usage resets',
      tip: 'Each one refills the limits at once.',
      value: '3 available',
    },
  ]);
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [
      ['Weekly', 51],
      ['spark · 5-hour', 90],
    ],
  );
  assert.deepEqual(
    parsed.windows.map((w) => Boolean(w.scoped)),
    [false, true],
  );
});

test('Codex 5-hour and weekly slots use the window length', () => {
  const parsed = parseCodex({
    rate_limit: {
      primary_window: {
        limit_window_seconds: 18_000,
        reset_at: 1_796_161_175,
        used_percent: 20,
      },
      secondary_window: {
        limit_window_seconds: 604_800,
        reset_at: 1_796_161_175,
        used_percent: 40,
      },
    },
  });
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [
      ['5-hour', 80],
      ['Weekly', 60],
    ],
  );
});

test('Copilot keeps premium requests and skips unlimited lanes', () => {
  const parsed = parseCopilot({
    copilot_plan: 'individual',
    quota_reset_date_utc: '2026-12-01T00:00:00.000Z',
    quota_snapshots: {
      chat: {
        entitlement: 0,
        percent_remaining: 100,
        remaining: 0,
        unlimited: true,
      },
      completions: {
        entitlement: 0,
        percent_remaining: 100,
        remaining: 0,
        unlimited: true,
      },
      premium_interactions: {
        entitlement: 300,
        percent_remaining: 0,
        remaining: -102,
        unlimited: false,
      },
    },
  });
  assert.equal(parsed.plan, 'Individual');
  assert.equal(parsed.note, null);
  assert.equal(parsed.windows.length, 1);
  assert.equal(parsed.windows[0].note, 'Over quota by 102');
  assert.equal(parsed.windows[0].label, 'Premium requests');
  assert.equal(parsed.windows[0].remaining, 0);
});

test("Copilot's note tells unlimited lanes from an ended subscription", () => {
  const unlimited = { entitlement: 0, remaining: 0, unlimited: true };
  assert.equal(
    parseCopilot({ quota_snapshots: { chat: unlimited } }).note,
    'Unlimited',
  );
  assert.equal(
    parseCopilot({
      access_type_sku: 'subscription_ended',
      copilot_plan: 'individual',
      quota_snapshots: null,
    }).note,
    'Subscription ended',
  );
  assert.equal(parseCopilot({ quota_snapshots: null }).note, 'No usage data');
});

test('Copilot falls back to remaining over entitlement', () => {
  const parsed = parseCopilot({
    quota_snapshots: {
      premium_interactions: {
        entitlement: 300,
        percent_remaining: null,
        remaining: 75,
        unlimited: false,
      },
    },
  });
  assert.equal(parsed.windows[0].remaining, 25);
});

test('Cursor plan usage becomes Included, Auto and API windows', () => {
  const parsed = parseCursor({
    billingCycleEnd: '1796161175000',
    planInfo: { planName: 'pro' },
    planUsage: {
      apiPercentUsed: 40,
      autoPercentUsed: 70,
      totalPercentUsed: 62,
    },
  });
  assert.equal(parsed.plan, 'Pro');
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [
      ['Included', 38],
      ['Auto', 30],
      ['API', 60],
    ],
  );
  assert.equal(parsed.windows[0].resetsAt, 1_796_161_175_000);
});

test('Cursor shows its spend on its own line and paces over its real cycle', () => {
  const parsed = parseCursor({
    billingCycleEnd: '1798281902000',
    billingCycleStart: '1795689902000',
    planUsage: { limit: 2_000, remaining: 1_971, totalPercentUsed: 0.06 },
  });
  assert.equal(parsed.note, null);
  assert.equal(parsed.windows[0].note, null);
  assert.deepEqual(
    parsed.extras.map((row) => [row.label, row.value]),
    [['Spent', '$0.29']],
  );
  assert.equal(parsed.windows[0].durationSec, 30 * 24 * 60 * 60);
});

const cursorSpent = (planUsage) => parseCursor({ planUsage }).extras[0]?.value;

test('Cursor shows a spend past the limit', () => {
  const used = { limit: 2_000, remaining: 0, totalPercentUsed: 6 };
  assert.equal(cursorSpent({ ...used, totalSpend: 3_512 }), '$35.12');
  assert.equal(cursorSpent(used), '$20.00');
  assert.equal(cursorSpent({ ...used, totalSpend: 'x' }), undefined);
});

test('Cursor leaves its spend out without a limit', () => {
  const parsed = parseCursor({
    planUsage: { remaining: 0, totalPercentUsed: 10 },
  });
  assert.deepEqual(parsed.extras, []);
});

test('Cursor keeps a single row when Auto and API are unused', () => {
  const parsed = parseCursor({
    billingCycleEnd: '1796161175000',
    planUsage: { apiPercentUsed: 0, autoPercentUsed: 0, totalPercentUsed: 10 },
  });
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [['Included', 90]],
  );
});

test('OpenCode Go meters become remaining windows', () => {
  const parsed = parseOpenCode({
    usage: {
      monthly: {
        percent: 80,
        resetsAt: '2026-12-13T07:45:32.000Z',
        status: 'rate-limited',
      },
      rolling: {
        percent: 1,
        resetsAt: '2026-11-29T22:29:10.000Z',
        status: 'ok',
      },
      weekly: {
        percent: 36,
        resetsAt: '2026-11-30T00:00:00.000Z',
        status: 'ok',
      },
    },
  });
  assert.equal(parsed.plan, null);
  assert.equal(parsed.note, 'Rate limited');
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [
      ['5-hour', 99],
      ['Weekly', 64],
      ['Monthly', 20],
    ],
  );
  assert.equal(parsed.windows[2].durationSec, 2_592_000);
});

test('Antigravity groups and dead reset times', () => {
  const stdout = JSON.stringify({
    command: {
      data: {
        groups: [
          {
            buckets: [
              {
                id: 'gemini-weekly',
                remaining_fraction: 1,
                reset_time: '2026-12-06T19:07:17Z',
                window: 'weekly',
              },
              {
                id: 'gemini-5h',
                remaining_fraction: 0.5,
                reset_time: '2026-11-30T00:07:17Z',
                window: '5h',
              },
            ],
            name: 'Gemini Models',
          },
          {
            buckets: [
              {
                id: '3p-weekly',
                remaining_fraction: 1,
                reset_time: '1970-01-01T00:00:00Z',
                window: 'weekly',
              },
            ],
            name: 'Claude and GPT models',
          },
        ],
      },
    },
    status: 'SUCCESS',
  });
  const parsed = parseAntigravity(`banner\n${stdout}`);
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining), w.resetsAt]),
    [
      ['Gemini · Weekly', 100, Date.parse('2026-12-06T19:07:17Z')],
      ['Gemini · 5-hour', 50, Date.parse('2026-11-30T00:07:17Z')],
      ['Claude/GPT · Weekly', 100, null],
    ],
  );
  assert.equal(parsed.note, null);
});

test('parseJsonReply skips banners and rejects garbage', () => {
  assert.deepEqual(parseJsonReply('banner\n{"a":1}'), { a: 1 });
  assert.equal(parseJsonReply('no json here'), null);
  assert.equal(parseJsonReply('{broken'), null);
  assert.equal(parseJsonReply(null), null);
});

test('antigravityTier maps known tiers and falls back to the name', () => {
  assert.equal(antigravityTier({ tierId: 'g1-pro-tier' }), 'Pro');
  assert.equal(antigravityTier({ tierId: 'free-tier' }), 'Free');
  assert.equal(
    antigravityTier({ tierId: 'new-tier', tierName: 'Google AI Max' }),
    'Max',
  );
  assert.equal(antigravityTier({ error: 'no Antigravity login' }), null);
  assert.equal(antigravityTier(null), null);
});

test('Codex limit reached wins over credits', () => {
  const parsed = parseCodex({
    rate_limit: { limit_reached: true },
    rate_limit_reset_credits: { available_count: 1 },
  });
  assert.equal(parsed.note, 'Limit reached');
});

test('Claude shows a model limit share and the weekly breakdown on hover', () => {
  const parsed = parseClaude({
    limits: [
      { kind: 'session', percent: 43, resets_at: null },
      {
        kind: 'weekly_all',
        percent: 49,
        resets_at: null,
      },
      {
        kind: 'weekly_scoped',
        percent: 10,
        resets_at: null,
        scope: { model: { display_name: 'Fable' } },
      },
    ],
    seven_day_breakdown: {
      rows: [
        { display_name: 'Chats', key: 'chat', percent_of_limit: 4 },
        {
          display_name: 'Claude Code',
          key: 'claude_code',
          percent_of_limit: 45,
        },
        { display_name: 'Cowork', key: 'cowork', percent_of_limit: 0 },
      ],
    },
    weekly_scoped_shares: [
      {
        allowance_percent_of_weekly: 50,
        limit_index: 2,
        used_percent_of_weekly: 5,
      },
    ],
  });
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, w.details]),
    [
      ['5-hour', []],
      ['Weekly', ['Claude Code: 45% of the limit', 'Chats: 4% of the limit']],
      [
        'Weekly · Fable',
        ['Fable can use up to 50% of the weekly limit, 5% used so far'],
      ],
    ],
  );
  assert.equal(parsed.note, null);
});

const spend = (enabled, limit = null) => ({
  enabled,
  limit,
  used: { amount_minor: 420, currency: 'USD', exponent: 2 },
});

test('Claude shows extra usage only when it is on', () => {
  const limits = [{ kind: 'session', percent: 10, resets_at: null }];
  const value = (body) => parseClaude({ limits, ...body }).extras[0]?.value;
  assert.deepEqual(parseClaude({ limits, spend: spend(false) }).extras, []);
  assert.deepEqual(parseClaude({ limits, spend: spend(true) }).extras[0], {
    label: 'Extra usage',
    tip: null,
    value: '$4.20 spent',
  });
  assert.equal(
    value({
      spend: spend(true, { amount_minor: 2_000, currency: 'USD', exponent: 2 }),
    }),
    '$15.80 of $20.00 left',
  );
  assert.equal(
    value({
      spend: spend(true, { amount_minor: 2_000, currency: 'EUR', exponent: 2 }),
    }),
    '$4.20 spent',
  );
  assert.equal(
    value({ extra_usage: { is_enabled: true, spend_limit_reached: true } }),
    'Limit reached',
  );
  assert.equal(
    value({ extra_usage: { spend_limit_reached: true } }),
    undefined,
  );
  assert.equal(parseClaude({ limits, spend: spend(true) }).note, null);
});

test('Claude adds a prepaid balance, and shows nothing when out of credits', () => {
  const limits = [{ kind: 'session', percent: 10, resets_at: null }];
  assert.equal(
    parseClaude({
      limits,
      spend: {
        ...spend(true),
        balance: { amount_minor: 1_250, currency: 'USD', exponent: 2 },
      },
    }).extras[0].value,
    '$4.20 spent · $12.50 balance',
  );
  assert.deepEqual(
    parseClaude({
      extra_usage: { disabled_reason: 'out_of_credits', is_enabled: false },
      limits,
      spend: { ...spend(false), balance: null },
    }).extras,
    [],
  );
});

test('Codex shows purchased credits only when there are some', () => {
  const credits = (value) => ({
    credits: parseCodex({ credits: value, rate_limit: {} }).extras[0] ?? null,
  });
  assert.equal(credits({ balance: '0', has_credits: false }).credits, null);
  assert.equal(credits({ balance: '12', has_credits: false }).credits, null);
  assert.deepEqual(
    credits({
      approx_cloud_messages: [5, 8],
      approx_local_messages: [20, 30],
      balance: '125.5',
      has_credits: true,
    }).credits,
    {
      label: 'Credits',
      tip: 'About 20–30 local messages, or about 5–8 cloud tasks',
      value: '125.5 left',
    },
  );
  assert.equal(
    credits({ balance: '0', has_credits: false, unlimited: true }).credits
      .value,
    'Unlimited',
  );
  const both = parseCodex({
    credits: { balance: '40', has_credits: true },
    rate_limit: {},
    rate_limit_reset_credits: { available_count: 1 },
  });
  assert.deepEqual(
    both.extras.map((row) => [row.label, row.value]),
    [
      ['Credits', '40 left'],
      ['Usage resets', '1 available'],
    ],
  );
  assert.equal(both.note, null);
});

const premium = (quota) =>
  parseCopilot({
    quota_snapshots: {
      premium_interactions: {
        entitlement: 300,
        percent_remaining: 0,
        remaining: 0,
        unlimited: false,
        ...quota,
      },
    },
  }).extras[0] ?? null;

test('Copilot shows premium requests billed beyond the plan', () => {
  assert.equal(premium({ overage_count: 0, overage_permitted: true }), null);
  assert.equal(premium({ overage_count: 7, overage_permitted: false }), null);
  assert.deepEqual(premium({ overage_count: 7, overage_permitted: true }), {
    label: 'Extra usage',
    tip: null,
    value: '7 premium requests',
  });
});

const onDemand = (spendLimitUsage) =>
  parseCursor({ planUsage: { totalPercentUsed: 0 }, spendLimitUsage })
    .extras[0] ?? null;

test('Cursor shows on-demand spending only when it is set up', () => {
  assert.equal(onDemand({ limitType: 'user' }), null);
  assert.equal(onDemand(), null);
  assert.deepEqual(
    onDemand({ individualLimit: 5_000, individualRemaining: 1_250 }),
    { label: 'On-demand', tip: null, value: '$12.50 of $50.00 left' },
  );
  assert.equal(
    onDemand({ individualLimit: 5_000, individualUsed: 6_000 }).value,
    '$0.00 of $50.00 left',
  );
  assert.equal(
    onDemand({ pooledLimit: 20_000, pooledRemaining: 15_000 }).value,
    '$150.00 of $200.00 left',
  );
  assert.equal(onDemand({ totalSpend: 320 }).value, '$3.20 spent');
});

test('Antigravity shows Google AI credits only when there are some', () => {
  assert.equal(antigravityCredits({ tierId: 'g1-pro-tier' }), null);
  assert.equal(antigravityCredits({ credits: null }), null);
  assert.equal(
    antigravityCredits({ credits: { amount: 0, minimum: 50 } }),
    null,
  );
  assert.deepEqual(
    antigravityCredits({ credits: { amount: 25, minimum: 50 } }),
    {
      label: 'Credits',
      tip: 'Requests need at least 50 credits',
      value: '25 AI credits (too few to use)',
    },
  );
  assert.equal(
    antigravityCredits({ credits: { amount: 300, minimum: 0 } }).tip,
    null,
  );
});

const claudePaysOn = (body) => parseClaude(body).paysOn;
const limitUsd = (minor) => ({
  amount_minor: minor,
  currency: 'USD',
  exponent: 2,
});
test('Codex says when a model is back', () => {
  const now = new Date(2_026, 10, 29, 12, 0).getTime();
  const noteOf = (usage) => parseCodex({ model_usage: usage }, { now }).note;
  const back = new Date(2_026, 10, 29, 14, 30).getTime();
  assert.equal(
    noteOf({
      'gpt-6-astra': { available: false, available_at: back / 1_000 },
      'gpt-6-luna': { available: true, available_at: null },
      'gpt-6-sol': {
        available: false,
        available_at: new Date(back).toISOString(),
      },
    }),
    'GPT-6 Astra, GPT-6 Sol unavailable until 14:30',
  );
  assert.equal(
    noteOf({
      'gpt-6-astra': { available: false, available_at: back / 1_000 },
      'gpt-6-sol': { available: false, available_at: null },
    }),
    'GPT-6 Astra unavailable until 14:30; GPT-6 Sol unavailable',
  );
  // A time already past says nothing.
  assert.equal(
    noteOf({
      'gpt-6-astra': { available: false, available_at: (now - 1_000) / 1_000 },
    }),
    'GPT-6 Astra unavailable',
  );
});

test("Codex shows the spending limit a workspace set, and that it's reached", () => {
  const resetAt = Date.parse('2026-12-01T00:00:00Z') / 1_000;
  const cardOf = (limit, { reached = false, ...body } = {}) =>
    parseCodex({
      credits: { balance: '50', has_credits: true },
      spend_control: {
        individual_limit: limit && { reset_at: resetAt, ...limit },
        reached,
      },
      ...body,
    });
  const [own] = cardOf({ limit: '100', unit: 'usd', used: '32' }).windows;
  assert.equal(own.short, 'Spend');
  assert.equal(own.remaining, 68);
  assert.equal(own.resetsAt, resetAt * 1_000);
  assert.equal(own.durationSec, 30 * 86_400);
  assert.equal(own.note, '$68.00 of $100.00 left');
  const [inCredits] = cardOf({ limit: '25000', used: '8000' }).windows;
  assert.equal(inCredits.note, '17000 of 25000 credits left');

  // Credits don't help once it is reached.
  const full = { limit: '100', unit: 'usd', used: '100' };
  const spent = cardOf(full, { reached: true });
  assert.equal(spent.windows[0].remaining, 0);
  assert.equal(spent.note, 'Spending limit reached');
  assert.equal(spent.paysOn, false);
  assert.ok(cardOf(full).windows[0].remaining > 0);

  for (const none of [
    null,
    { limit: 'unlimited', unit: 'usd', used: '5' },
    { limit: '100', unit: 'eur', used: '5' },
  ]) {
    assert.deepEqual(cardOf(none).windows, []);
  }
  // Reached without saying which limit: still used up.
  const unnamed = cardOf(null, { reached: true });
  assert.equal(unnamed.note, 'Spending limit reached');
  assert.equal(unnamed.windows[0].remaining, 0);
  assert.equal(unnamed.windows[0].note, null);
});

const groupOf = (description) =>
  parseAntigravity(
    JSON.stringify({
      command: {
        data: {
          groups: [
            {
              buckets: [{ id: 'w', remaining_fraction: 1, window: 'weekly' }],
              description,
              name: 'Gemini Models',
            },
          ],
        },
      },
    }),
  ).windows[0].details;

test('hovering a limit says which models it covers', () => {
  const [, auto] = parseCursor({
    autoBucketModels: [
      'default',
      'composer-2.5',
      'composer-2.5-fast',
      'grok-4.7-xhigh-fast',
      'cursor-grok-4.7-low',
    ],
    planUsage: { autoPercentUsed: 5, totalPercentUsed: 4 },
  }).windows;
  assert.deepEqual(auto.details, ['Covers Auto, Composer 2.5, Grok 4.7']);

  assert.deepEqual(
    groupOf('Models within this group: Gemini Neon, Gemini Carbon'),
    ['Covers Gemini Neon, Gemini Carbon'],
  );
  assert.deepEqual(groupOf('Shared by everyone'), []);
  assert.deepEqual(groupOf(), []);
});

const codexPaysOn = (credits) => parseCodex({ credits }).paysOn;
const copilotPaysOn = (allowed) =>
  parseCopilot({
    quota_snapshots: { premium_interactions: { overage_permitted: allowed } },
  }).paysOn;
const cursorPaysOn = (spendLimitUsage) =>
  parseCursor({ spendLimitUsage }).paysOn;
const googlePaysOn = (amount) =>
  antigravityPaysOn({ credits: { amount, minimum: 50 } });

test('paysOn says when credits or extra usage take over', () => {
  assert.equal(claudePaysOn({}), false);
  assert.equal(claudePaysOn({ spend: spend(false) }), false);
  assert.equal(claudePaysOn({ spend: spend(true) }), true);
  assert.equal(claudePaysOn({ spend: spend(true, limitUsd(5_000)) }), true);
  assert.equal(claudePaysOn({ spend: spend(true, limitUsd(420)) }), false);
  assert.equal(
    claudePaysOn({
      extra_usage: { is_enabled: true, spend_limit_reached: true },
    }),
    false,
  );

  assert.equal(codexPaysOn({ balance: '40', has_credits: true }), true);
  assert.equal(codexPaysOn({ balance: '0', has_credits: false }), false);

  assert.equal(copilotPaysOn(true), true);
  assert.equal(copilotPaysOn(false), false);

  assert.equal(cursorPaysOn(), false);
  assert.equal(
    cursorPaysOn({ individualLimit: 5_000, individualRemaining: 1_250 }),
    true,
  );
  assert.equal(
    cursorPaysOn({ individualLimit: 5_000, individualUsed: 6_000 }),
    false,
  );

  assert.equal(antigravityPaysOn(null), false);
  assert.equal(googlePaysOn(300), true);
  assert.equal(googlePaysOn(25), false);
});

test('a lane without a window keeps the card usable', () => {
  const now = Date.now();
  const cursor = (planUsage) => isSpent(parseCursor({ planUsage }), now);
  assert.equal(cursor({ apiPercentUsed: 0, autoPercentUsed: 100 }), false);
  assert.equal(cursor({ apiPercentUsed: 100, autoPercentUsed: 100 }), true);
  assert.equal(
    cursor({ apiPercentUsed: 0, autoPercentUsed: 100, totalPercentUsed: 100 }),
    true,
  );

  const empty = { percent_remaining: 0, unlimited: false };
  const unlimited = { unlimited: true };
  const copilot = (snapshots) =>
    isSpent(parseCopilot({ quota_snapshots: snapshots }), now);
  assert.equal(
    copilot({ chat: empty, premium_interactions: unlimited }),
    false,
  );
  assert.equal(copilot({ chat: unlimited, premium_interactions: empty }), true);
});

test('OpenCode reports no credits', () => {
  assert.equal(parseOpenCode({ usage: {} }).extras, undefined);
});

test('Codex names models that are not available', () => {
  const parsed = parseCodex({
    model_usage: {
      'gpt-6-astra': { available: false },
      'gpt-6-mini': { available: true },
    },
    rate_limit: {},
  });
  assert.equal(parsed.note, 'GPT-6 Astra unavailable');
});

// The expiry is shown by the local clock, so either day may be it.
const NEXT_EXPIRY = /The next one expires Dec 1[23]\.$/u;

test('Codex keeps unavailable models in the note and resets on their line', () => {
  const parsed = parseCodex(
    {
      model_usage: { 'gpt-6-astra': { available: false } },
      rate_limit: {},
      rate_limit_reset_credits: { available_count: 2 },
    },
    {
      resets: {
        credits: [
          { expires_at: '2026-12-26T06:19:58Z', status: 'available' },
          { expires_at: '2026-12-12T22:51:34Z', status: 'available' },
          { expires_at: '2026-12-01T00:00:00Z', status: 'redeemed' },
        ],
      },
    },
  );
  assert.equal(parsed.note, 'GPT-6 Astra unavailable');
  const [resets] = parsed.extras;
  assert.equal(resets.value, '2 available');
  assert.match(resets.tip, NEXT_EXPIRY);
});

test('Copilot shows no count when the reply has none', () => {
  const parsed = parseCopilot({
    quota_snapshots: {
      premium_interactions: {
        entitlement: 300,
        percent_remaining: 70,
        remaining: null,
        unlimited: false,
      },
    },
  });
  assert.equal(parsed.windows[0].note, null);
  assert.equal(parsed.windows[0].remaining, 70);
});

test('seatPlan tells premium team seats apart', () => {
  assert.equal(seatPlan('Team', 'team_standard'), 'Team');
  assert.equal(seatPlan('Team', 'team_tier_1'), 'Team Premium');
  assert.equal(
    seatPlan('Enterprise', 'enterprise_premium'),
    'Enterprise Premium',
  );
  assert.equal(seatPlan('Team', null), 'Team');
  assert.equal(seatPlan('Max', 'team_tier_1'), 'Max');
  assert.equal(seatPlan('Enterprise', 'enterprise_tier_2'), 'Enterprise');
  assert.equal(
    parseClaude({ subscription_type: 'team' }, { seatTier: 'team_tier_1' })
      .plan,
    'Team Premium',
  );
});

test('Codex and Copilot name the account they belong to', () => {
  assert.equal(parseCodex({ email: 'a@b.c', rate_limit: {} }).account, 'a@b.c');
  assert.equal(parseCodex({ rate_limit: {} }).account, null);
  assert.equal(parseCopilot({ login: 'octo' }).account, 'octo');
});

test('an Antigravity limit without a value is not an empty one', () => {
  const buckets = [
    { remaining_fraction: null, window: '5h' },
    { remaining_fraction: 0, window: 'weekly' },
  ];
  const { windows } = parseAntigravity(
    JSON.stringify({ data: { groups: [{ buckets, name: 'Gemini' }] } }),
  );
  assert.deepEqual(
    windows.map((w) => w.remaining),
    [0],
  );
});

const codexLimitName = (seconds) =>
  parseCodex({
    rate_limit: {
      primary_window: { limit_window_seconds: seconds, used_percent: 1 },
    },
  }).windows[0].label;

test('odd Codex limit lengths get a readable name', () => {
  assert.deepEqual([900, 7_200, 86_400, 259_200].map(codexLimitName), [
    '15-minute',
    '2-hour',
    'Daily',
    '3-day',
  ]);
});

test('Copilot Free reports what is left of the month another way', () => {
  const free = parseCopilot({
    copilot_plan: 'individual',
    limited_user_quotas: { chat: 125, completions: 0 },
    limited_user_reset_date: '2026-12-20',
    login: 'me',
    monthly_quotas: { chat: 500, completions: 2_000 },
  });
  assert.equal(free.plan, 'Free');
  assert.equal(free.note, null);
  assert.deepEqual(
    free.windows.map((w) => [w.label, w.remaining, w.note, w.resetsAt]),
    [
      ['Chat', 25, '125 of 500 left', Date.parse('2026-12-20')],
      ['Completions', 0, '0 of 2000 left', Date.parse('2026-12-20')],
    ],
  );
});

const monthlyDays = (reset) =>
  parseCopilot({
    quota_reset_date_utc: reset,
    quota_snapshots: { premium_interactions: { percent_remaining: 50 } },
  }).windows[0].durationSec / 86_400;

test('a monthly limit is as long as the month before its reset', () => {
  assert.equal(monthlyDays('2027-02-01T00:00:00.000Z'), 31);
  assert.equal(monthlyDays('2027-03-01T00:00:00.000Z'), 28);
  // From the last day of February.
  assert.equal(monthlyDays('2027-03-31T00:00:00.000Z'), 31);
  assert.equal(monthlyDays('2027-05-31T00:00:00.000Z'), 31);
  assert.equal(monthlyDays(), 30);
});

test('Copilot counts AI credits when billed by tokens', () => {
  const parsed = parseCopilot({
    copilot_plan: 'business',
    quota_snapshots: {
      premium_interactions: {
        entitlement: 15_000,
        overage_count: 7,
        overage_permitted: true,
        percent_remaining: 0,
        remaining: 0,
      },
    },
    token_based_billing: true,
  });
  assert.equal(parsed.windows[0].label, 'AI credits');
  assert.equal(parsed.extras[0].value, '7 AI credits');
});

test("Copilot skips a limit of 0, which isn't used up", () => {
  const none = { entitlement: 0, percent_remaining: 0, remaining: 0 };
  const free = parseCopilot({
    access_type_sku: 'free_limited_copilot',
    copilot_plan: 'individual',
    quota_snapshots: {
      chat: { entitlement: 200, percent_remaining: 91, remaining: 182 },
      premium_interactions: none,
    },
    token_based_billing: true,
  });
  assert.equal(free.plan, 'Free');
  assert.deepEqual(
    free.windows.map((w) => w.label),
    ['Chat'],
  );
  assert.equal(isSpent(free, Date.now()), false);

  const seat = (used) =>
    parseCopilot({
      copilot_plan: 'business',
      quota_snapshots: {
        premium_interactions: {
          ...none,
          credits_used: used,
          percent_remaining: 100,
        },
      },
      token_based_billing: true,
    });
  assert.deepEqual(seat(2_111).windows, []);
  assert.equal(seat(2_111).note, '2111 AI credits used');
  assert.equal(seat(0).note, 'No usage data');
});
