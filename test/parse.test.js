import assert from 'node:assert/strict';
import test from 'node:test';

import {
  antigravityTier,
  epochMs,
  parseAntigravity,
  parseClaude,
  parseCodex,
  parseCopilot,
  parseCursor,
  parseJsonReply,
  parseOpenCode,
  prettyPlan,
  seatPlan,
} from '../mods/sandglass/parse.js';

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
});

test('Claude legacy fields still parse', () => {
  const parsed = parseClaude({
    five_hour: { resets_at: '2026-11-30T00:00:00Z', utilization: 10 },
    seven_day: { resets_at: '2026-12-04T00:00:00Z', utilization: 30 },
  });
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [
      ['5-hour', 90],
      ['Weekly', 70],
    ],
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
  assert.equal(parsed.note, '3 reset credits available');
  assert.deepEqual(
    parsed.windows.map((w) => [w.label, Math.round(w.remaining)]),
    [
      ['Weekly', 51],
      ['spark · 5-hour', 90],
    ],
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
  assert.equal(parsed.note, 'Over quota by 102');
  assert.equal(parsed.windows.length, 1);
  assert.equal(parsed.windows[0].label, 'Premium requests');
  assert.equal(parsed.windows[0].note, '0 of 300 left');
  assert.equal(parsed.windows[0].remaining, 0);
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

test('Cursor shows the dollars left and paces over its real cycle', () => {
  const parsed = parseCursor({
    billingCycleEnd: '1798281902000',
    billingCycleStart: '1795689902000',
    planUsage: { limit: 2_000, remaining: 1_250, totalPercentUsed: 37.5 },
  });
  assert.equal(parsed.note, '$12.50 of $20.00 left');
  assert.equal(parsed.windows[0].durationSec, 30 * 24 * 60 * 60);
});

test('Cursor leaves the dollar note out without a limit', () => {
  const parsed = parseCursor({
    planUsage: { remaining: 0, totalPercentUsed: 10 },
  });
  assert.equal(parsed.note, null);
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
  assert.equal(parseClaude({ limits, spend: spend(false) }).note, null);
  assert.equal(
    parseClaude({ limits, spend: spend(true) }).note,
    'Extra usage: $4.20 spent',
  );
  assert.equal(
    parseClaude({
      limits,
      spend: spend(true, { amount_minor: 2_000, currency: 'USD', exponent: 2 }),
    }).note,
    'Extra usage: $4.20 of $20.00 spent',
  );
  assert.equal(
    parseClaude({
      limits,
      spend: spend(true, { amount_minor: 2_000, currency: 'EUR', exponent: 2 }),
    }).note,
    'Extra usage: $4.20 spent',
  );
  assert.equal(
    parseClaude({
      extra_usage: { is_enabled: true, spend_limit_reached: true },
      limits,
    }).note,
    'Extra usage spend limit reached',
  );
  assert.equal(
    parseClaude({ extra_usage: { spend_limit_reached: true }, limits }).note,
    null,
  );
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

test('Codex shows unavailable models and reset credits together', () => {
  const parsed = parseCodex({
    model_usage: { 'gpt-6-astra': { available: false } },
    rate_limit: {},
    rate_limit_reset_credits: { available_count: 2 },
  });
  assert.equal(
    parsed.note,
    'GPT-6 Astra unavailable · 2 reset credits available',
  );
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
