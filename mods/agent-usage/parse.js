// Pure parsers for the providers' usage responses. No Herdr or network imports,
// so they can be tested with plain Node.

const PLAN_NAMES = {
  pro: "Pro",
  max: "Max",
  max20x: "Max 20x",
  prolite: "Pro Lite",
  plus: "Plus",
  free: "Free",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  individual: "Individual",
  ultra: "Ultra",
};

export function clampPercent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

/** Epoch milliseconds from an ISO timestamp or epoch seconds/milliseconds. */
export function epochMs(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value < 1e12 ? value * 1000 : value;
  }
  const text = String(value);
  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return n < 1e12 ? n * 1000 : n;
  }
  const t = Date.parse(text);
  return Number.isFinite(t) ? t : null;
}

export function prettyPlan(plan) {
  if (plan == null || plan === "") return null;
  const key = String(plan).toLowerCase().replace(/[\s_-]+/g, "");
  if (PLAN_NAMES[key]) return PLAN_NAMES[key];
  return String(plan)
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function title(text) {
  return String(text ?? "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function makeWindow({ id, label, short, used, remaining, resetsAt, durationSec, note }) {
  let left = clampPercent(remaining);
  if (left == null) {
    const u = clampPercent(used);
    if (u == null) return null;
    left = 100 - u;
  }
  return {
    id,
    label,
    short: short ?? null,
    remaining: left,
    resetsAt: epochMs(resetsAt),
    durationSec: Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? Number(durationSec) : null,
    note: note ?? null,
  };
}

const HOUR = 3600;
const WEEK = 7 * 24 * HOUR;
const MONTH = 30 * 24 * HOUR;

export function parseClaude(body, meta = {}) {
  const windows = [];
  const seen = new Set();
  const limits = Array.isArray(body?.limits) ? body.limits : [];

  for (let i = 0; i < limits.length; i++) {
    const limit = limits[i];
    if (!limit || typeof limit.percent !== "number") continue;
    const kind = String(limit.kind ?? "limit");
    const scope = limit.scope?.model?.display_name ?? limit.scope?.surface ?? null;
    let label;
    let durationSec = null;
    if (kind === "session") {
      label = "5-hour";
      durationSec = 5 * HOUR;
    } else if (kind === "weekly_all") {
      label = "Weekly";
      durationSec = WEEK;
    } else if (kind === "weekly_scoped") {
      label = scope ? `Weekly · ${scope}` : "Weekly (scoped)";
      durationSec = WEEK;
    } else {
      label = scope ? `${title(kind)} · ${scope}` : title(kind);
    }
    const id = `claude:${kind}:${scope ?? i}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const window = makeWindow({
      id,
      label,
      short: kind === "weekly_scoped" && scope ? `Wk · ${scope}` : null,
      used: limit.percent,
      resetsAt: limit.resets_at,
      durationSec,
    });
    if (window) windows.push(window);
  }

  // Older responses had no limits array: fall back to the flat fields.
  if (!windows.length) {
    const legacy = [
      ["five_hour", "5-hour", 5 * HOUR],
      ["seven_day", "Weekly", WEEK],
      ["seven_day_opus", "Weekly · Opus", WEEK],
      ["seven_day_sonnet", "Weekly · Sonnet", WEEK],
    ];
    for (const [key, label, durationSec] of legacy) {
      const raw = body?.[key];
      if (!raw || typeof raw.utilization !== "number") continue;
      const window = makeWindow({
        id: `claude:${key}`,
        label,
        used: raw.utilization,
        resetsAt: raw.resets_at,
        durationSec,
      });
      if (window) windows.push(window);
    }
  }

  return {
    windows,
    plan: prettyPlan(body?.subscription_type ?? meta.plan),
    note: null,
  };
}

function codexLabel(seconds, slot) {
  const s = Number(seconds);
  if (s === 5 * HOUR) return "5-hour";
  if (s === WEEK) return "Weekly";
  if (s === MONTH) return "Monthly";
  if (Number.isFinite(s) && s > 0) return `${Math.round(s / HOUR)}-hour`;
  return slot === "primary" ? "Primary" : "Secondary";
}

export function parseCodex(body) {
  const windows = [];
  const seen = new Set();

  const add = (slot, raw, prefix = null) => {
    if (!raw || raw.used_percent == null) return;
    const used = Number(raw.used_percent);
    if (!Number.isFinite(used)) return;
    const seconds = Number(raw.limit_window_seconds) || null;
    const base = codexLabel(seconds, slot);
    const label = prefix ? `${prefix} · ${base}` : base;
    const id = `codex:${prefix ?? "codex"}:${slot}`;
    if (seen.has(id)) return;
    seen.add(id);
    const window = makeWindow({
      id,
      label,
      short: prefix ? `${prefix} ${base === "Weekly" ? "wk" : base === "5-hour" ? "5h" : base}` : null,
      used,
      resetsAt: raw.reset_at,
      durationSec: seconds,
    });
    if (window) windows.push(window);
  };

  const rate = body?.rate_limit ?? {};
  add("primary", rate.primary_window);
  add("secondary", rate.secondary_window);

  const extra = Array.isArray(body?.additional_rate_limits) ? body.additional_rate_limits : [];
  for (const entry of extra) {
    const limit = entry?.rate_limit ?? entry;
    const name = entry?.limit_name ?? entry?.metered_feature ?? "Extra";
    add("primary", limit?.primary_window, name);
    add("secondary", limit?.secondary_window, name);
  }

  let note = null;
  const resetCredits = Number(body?.rate_limit_reset_credits?.available_count) || 0;
  if (resetCredits > 0) note = `${resetCredits} reset credit${resetCredits === 1 ? "" : "s"} available`;
  else if (body?.credits?.has_credits && Number(body.credits.balance) > 0) note = `$${body.credits.balance} credits`;
  if (rate.limit_reached) note = "Limit reached";

  return {
    windows,
    plan: prettyPlan(body?.plan_type),
    note,
  };
}

const COPILOT_LABELS = {
  premium_interactions: "Premium requests",
  chat: "Chat",
  completions: "Completions",
};

const COPILOT_SHORT = {
  premium_interactions: "Premium",
  chat: "Chat",
  completions: "Completions",
};

export function parseCopilot(body) {
  const windows = [];
  let over = 0;
  const snapshots = body?.quota_snapshots ?? {};
  for (const [key, q] of Object.entries(snapshots)) {
    if (!q || q.unlimited) continue;
    const entitlement = Number(q.entitlement);
    const remaining = Number(q.remaining);
    let percent = Number(q.percent_remaining);
    if (!Number.isFinite(percent)) {
      percent = Number.isFinite(entitlement) && entitlement > 0 && Number.isFinite(remaining)
        ? (remaining / entitlement) * 100
        : null;
    }
    if (percent == null || !Number.isFinite(percent)) continue;
    if (Number.isFinite(remaining) && remaining < 0) over = Math.max(over, -remaining);
    const window = makeWindow({
      id: `copilot:${key}`,
      label: COPILOT_LABELS[key] ?? title(key),
      short: COPILOT_SHORT[key] ?? null,
      remaining: percent,
      resetsAt: body?.quota_reset_date_utc,
      durationSec: MONTH,
    });
    if (window) windows.push(window);
  }
  return {
    windows,
    plan: prettyPlan(body?.copilot_plan),
    note: over > 0 ? `Over quota by ${over}` : windows.length ? null : "Unlimited",
  };
}

const OPENCODE_LIMITS = [
  ["rolling", "5-hour", 5 * HOUR],
  ["weekly", "Weekly", WEEK],
  ["monthly", "Monthly", MONTH],
];

export function parseOpenCode(body) {
  const usage = body?.usage ?? body ?? {};
  const windows = [];
  let note = null;
  for (const [key, label, durationSec] of OPENCODE_LIMITS) {
    const meter = usage?.[key];
    if (!meter || typeof meter.percent !== "number") continue;
    if (meter.status && meter.status !== "ok") {
      note = meter.status === "rate-limited" ? "Rate limited" : String(meter.status);
    }
    const window = makeWindow({
      id: `opencode:${key}`,
      label,
      used: meter.percent,
      resetsAt: meter.resetsAt,
      durationSec,
    });
    if (window) windows.push(window);
  }
  return { windows, plan: "Go", note };
}

export function parseCursor(body) {
  const usage = body?.planUsage ?? body?.plan_usage ?? body?.usage ?? body ?? {};
  const windows = [];
  const add = (id, label, used) => {
    const n = Number(used);
    if (!Number.isFinite(n)) return;
    const window = makeWindow({
      id: `cursor:${id}`,
      label,
      short: label,
      used: n,
      resetsAt: body?.billingCycleEnd ?? body?.billing_cycle_end,
      durationSec: MONTH,
    });
    if (window) windows.push(window);
  };

  add("total", "Included", usage.totalPercentUsed ?? usage.total_percent_used);
  const auto = Number(usage.autoPercentUsed ?? usage.auto_percent_used);
  const api = Number(usage.apiPercentUsed ?? usage.api_percent_used);
  if (Number.isFinite(auto) && (auto > 0 || !windows.length)) add("auto", "Auto", auto);
  if (Number.isFinite(api) && (api > 0 || !windows.length)) add("api", "API", api);

  const plan = body?.planInfo?.planName ?? body?.planInfo?.name ?? body?.planName ?? body?.plan?.name ?? null;
  return { windows, plan: prettyPlan(plan), note: null };
}

function groupLabel(name) {
  const text = String(name ?? "Antigravity");
  if (/^gemini/i.test(text)) return "Gemini";
  if (/claude.*gpt/i.test(text)) return "Claude/GPT";
  return text;
}

function isDeadReset(value) {
  if (!value) return true;
  const text = String(value);
  return text.startsWith("1970-01-01") || text.startsWith("1970-01-02");
}

export function parseAntigravity(stdout) {
  const text = String(stdout ?? "");
  const start = text.indexOf("{");
  if (start < 0) return { windows: [], plan: null, note: null, error: "No usage reply" };

  let data;
  try {
    data = JSON.parse(text.slice(start));
  } catch {
    return { windows: [], plan: null, note: null, error: "Invalid usage reply" };
  }
  if (data?.status && data.status !== "SUCCESS") {
    return { windows: [], plan: null, note: null, error: String(data.status) };
  }

  const groups = data?.command?.data?.groups ?? data?.data?.groups ?? [];
  const windows = [];
  for (const group of groups) {
    for (const bucket of group?.buckets ?? []) {
      const fraction = Number(bucket?.remaining_fraction);
      if (!Number.isFinite(fraction)) continue;
      const windowName = bucket.window === "weekly"
        ? "Weekly"
        : bucket.window === "5h"
          ? "5-hour"
          : title(bucket.name ?? "Limit");
      const groupName = groupLabel(group?.name);
      const label = `${groupName} · ${windowName}`;
      const short = `${groupName === "Claude/GPT" ? "C/GPT" : groupName} ${bucket.window === "weekly" ? "wk" : bucket.window === "5h" ? "5h" : windowName}`;
      const window = makeWindow({
        id: `agy:${group?.name ?? "group"}:${bucket?.id ?? label}`,
        label,
        short,
        remaining: fraction * 100,
        resetsAt: isDeadReset(bucket?.reset_time) ? null : bucket.reset_time,
        durationSec: bucket.window === "weekly" ? WEEK : bucket.window === "5h" ? 5 * HOUR : null,
      });
      if (window) windows.push(window);
    }
  }

  const allFull = windows.length > 0 && windows.every((w) => w.remaining >= 99.9);
  return { windows, plan: null, note: allFull ? "All limits full" : null };
}
