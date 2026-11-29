import test from "node:test";
import assert from "node:assert/strict";
import {
  epochMs,
  parseAntigravity,
  parseClaude,
  parseCodex,
  parseCopilot,
  parseCursor,
  parseOpenCode,
  prettyPlan,
} from "../parse.js";

test("epochMs accepts ISO, epoch seconds and epoch milliseconds", () => {
  assert.equal(epochMs("2026-11-30T00:20:00.37033+01:00"), Date.parse("2026-11-30T00:20:00.37033+01:00"));
  assert.equal(epochMs(1796161175), 1796161175000);
  assert.equal(epochMs(1796161175000), 1796161175000);
  assert.equal(epochMs("1796161175000"), 1796161175000);
  assert.equal(epochMs("1796161175"), 1796161175000);
  assert.equal(epochMs(null), null);
});

test("prettyPlan keeps plan names readable", () => {
  assert.equal(prettyPlan("prolite"), "Pro Lite");
  assert.equal(prettyPlan("individual"), "Individual");
  assert.equal(prettyPlan("max_20x"), "Max 20x");
  assert.equal(prettyPlan(null), null);
});

test("Claude limits array becomes remaining windows", () => {
  const body = {
    subscription_type: "pro",
    limits: [
      { kind: "session", percent: 52, resets_at: "2026-11-30T00:20:00+01:00", scope: null },
      { kind: "weekly_all", percent: 21, resets_at: "2026-12-04T20:00:00+01:00", scope: null },
      { kind: "weekly_scoped", percent: 5, resets_at: "2026-12-04T20:00:00+01:00", scope: { model: { display_name: "Fable" } } },
    ],
  };
  const parsed = parseClaude(body);
  assert.equal(parsed.plan, "Pro");
  assert.deepEqual(parsed.windows.map((w) => [w.label, Math.round(w.remaining)]), [
    ["5-hour", 48],
    ["Weekly", 79],
    ["Weekly · Fable", 95],
  ]);
  assert.equal(parsed.windows[0].durationSec, 18000);
  assert.equal(parsed.windows[1].durationSec, 604800);
});

test("Claude legacy fields still parse", () => {
  const parsed = parseClaude({
    five_hour: { utilization: 10, resets_at: "2026-11-30T00:00:00Z" },
    seven_day: { utilization: 30, resets_at: "2026-12-04T00:00:00Z" },
  });
  assert.deepEqual(parsed.windows.map((w) => [w.label, Math.round(w.remaining)]), [
    ["5-hour", 90],
    ["Weekly", 70],
  ]);
});

test("Codex windows, additional limits and reset credits", () => {
  const parsed = parseCodex({
    plan_type: "prolite",
    rate_limit: {
      limit_reached: false,
      primary_window: { used_percent: 49, limit_window_seconds: 604800, reset_at: 1796161175 },
      secondary_window: null,
    },
    additional_rate_limits: [
      {
        limit_name: "spark",
        rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: 1796161175 } },
      },
    ],
    credits: { has_credits: false, balance: "0" },
    rate_limit_reset_credits: { available_count: 3 },
  });
  assert.equal(parsed.plan, "Pro Lite");
  assert.equal(parsed.note, "3 reset credits available");
  assert.deepEqual(parsed.windows.map((w) => [w.label, Math.round(w.remaining)]), [
    ["Weekly", 51],
    ["spark · 5-hour", 90],
  ]);
});

test("Codex 5-hour and weekly slots use the window length", () => {
  const parsed = parseCodex({
    rate_limit: {
      primary_window: { used_percent: 20, limit_window_seconds: 18000, reset_at: 1796161175 },
      secondary_window: { used_percent: 40, limit_window_seconds: 604800, reset_at: 1796161175 },
    },
  });
  assert.deepEqual(parsed.windows.map((w) => [w.label, Math.round(w.remaining)]), [
    ["5-hour", 80],
    ["Weekly", 60],
  ]);
});

test("Copilot keeps premium requests and skips unlimited lanes", () => {
  const parsed = parseCopilot({
    copilot_plan: "individual",
    quota_reset_date_utc: "2026-12-01T00:00:00.000Z",
    quota_snapshots: {
      premium_interactions: { entitlement: 300, remaining: -102, percent_remaining: 0, unlimited: false },
      chat: { entitlement: 0, remaining: 0, percent_remaining: 100, unlimited: true },
      completions: { entitlement: 0, remaining: 0, percent_remaining: 100, unlimited: true },
    },
  });
  assert.equal(parsed.plan, "Individual");
  assert.equal(parsed.note, "Over quota by 102");
  assert.equal(parsed.windows.length, 1);
  assert.equal(parsed.windows[0].label, "Premium requests");
  assert.equal(parsed.windows[0].note, null);
  assert.equal(parsed.windows[0].remaining, 0);
});

test("Cursor plan usage becomes Included, Auto and API windows", () => {
  const parsed = parseCursor({
    planInfo: { planName: "pro" },
    billingCycleEnd: "1796161175000",
    planUsage: {
      totalPercentUsed: 62,
      autoPercentUsed: 70,
      apiPercentUsed: 40,
    },
  });
  assert.equal(parsed.plan, "Pro");
  assert.deepEqual(parsed.windows.map((w) => [w.label, Math.round(w.remaining)]), [
    ["Included", 38],
    ["Auto", 30],
    ["API", 60],
  ]);
  assert.equal(parsed.windows[0].resetsAt, 1796161175000);
});

test("Cursor keeps a single row when Auto and API are unused", () => {
  const parsed = parseCursor({
    planUsage: { totalPercentUsed: 10, autoPercentUsed: 0, apiPercentUsed: 0 },
    billingCycleEnd: "1796161175000",
  });
  assert.deepEqual(parsed.windows.map((w) => [w.label, Math.round(w.remaining)]), [["Included", 90]]);
});

test("OpenCode Go meters become remaining windows", () => {
  const parsed = parseOpenCode({
    usage: {
      rolling: { status: "ok", percent: 1, resetsAt: "2026-11-29T22:29:10.000Z" },
      weekly: { status: "ok", percent: 36, resetsAt: "2026-11-30T00:00:00.000Z" },
      monthly: { status: "rate-limited", percent: 80, resetsAt: "2026-12-13T07:45:32.000Z" },
    },
  });
  assert.equal(parsed.plan, "Go");
  assert.equal(parsed.note, "Rate limited");
  assert.deepEqual(parsed.windows.map((w) => [w.label, Math.round(w.remaining)]), [
    ["5-hour", 99],
    ["Weekly", 64],
    ["Monthly", 20],
  ]);
  assert.equal(parsed.windows[2].durationSec, 2592000);
});

test("Antigravity groups and dead reset times", () => {
  const stdout = JSON.stringify({
    status: "SUCCESS",
    command: {
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", window: "weekly", remaining_fraction: 1, reset_time: "2026-12-06T19:07:17Z" },
              { id: "gemini-5h", window: "5h", remaining_fraction: 0.5, reset_time: "2026-11-30T00:07:17Z" },
            ],
          },
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "3p-weekly", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
            ],
          },
        ],
      },
    },
  });
  const parsed = parseAntigravity(`banner\n${stdout}`);
  assert.deepEqual(parsed.windows.map((w) => [w.label, Math.round(w.remaining), w.resetsAt]), [
    ["Gemini · Weekly", 100, Date.parse("2026-12-06T19:07:17Z")],
    ["Gemini · 5-hour", 50, Date.parse("2026-11-30T00:07:17Z")],
    ["Claude/GPT · Weekly", 100, null],
  ]);
  assert.equal(parsed.note, null);
});

test("Antigravity all-full state is summarized", () => {
  const stdout = JSON.stringify({
    status: "SUCCESS",
    command: { data: { groups: [{ name: "Gemini Models", buckets: [{ id: "w", window: "weekly", remaining_fraction: 1 }] }] } },
  });
  assert.equal(parseAntigravity(stdout).note, "All limits full");
});
