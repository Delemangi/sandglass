// Collects remaining plan usage from the agent CLIs' own local logins.
// Tokens stay in this process and are only sent to the provider's usage endpoint.
import { readTextFile, exec, home, appHome, window } from "herdr";
import {
  parseAntigravity,
  parseClaude,
  parseCodex,
  parseCopilot,
  parseCursor,
  parseOpenCode,
} from "./parse.js";

const USER_AGENT = "herdr-agent-usage/1";
const COOLDOWN_MS = 5 * 60 * 1000;

const cooling = new Map();

function isCooling(id) {
  const until = cooling.get(id) ?? 0;
  if (Date.now() < until) return true;
  cooling.delete(id);
  return false;
}

function cool(id) {
  cooling.set(id, Date.now() + COOLDOWN_MS);
}

const H = () => String(home()).replace(/\\/g, "/").replace(/\/+$/, "");
const path = (...parts) => parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/");

async function readText(file) {
  try {
    return await readTextFile(file);
  } catch {
    return null;
  }
}

async function readJson(file) {
  const text = await readText(file);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function readJsonAny(files) {
  for (const file of files) {
    const value = await readJson(file);
    if (value) return value;
  }
  return null;
}

async function getJson(url, headers, options = {}) {
  const response = await fetch(url, { ...options, headers });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body;
}

async function run(command, args, options) {
  try {
    return await exec(command, args, options);
  } catch {
    return null;
  }
}

function nodeCommands() {
  if (window()?.platform === "windows") {
    return [
      "node",
      "C:/Program Files/nodejs/node.exe",
      "C:/Program Files (x86)/nodejs/node.exe",
    ];
  }
  return [
    "node",
    path(H(), ".local/bin/node"),
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
  ];
}

function agyCommands() {
  if (window()?.platform === "windows") {
    return ["agy", path(H(), "AppData/Local/agy/bin/agy.exe")];
  }
  return [
    "agy",
    path(H(), ".local/bin/agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ];
}

function ghCommands() {
  if (window()?.platform === "windows") {
    return ["gh", "C:/Program Files/GitHub CLI/gh.exe"];
  }
  return [
    "gh",
    "/opt/homebrew/bin/gh",
    "/usr/local/bin/gh",
    path(H(), ".local/bin/gh"),
  ];
}

function report(id, name, icon, tint, parsed) {
  return {
    id,
    name,
    icon,
    tint,
    status: "ok",
    plan: parsed?.plan ?? null,
    windows: parsed?.windows ?? [],
    note: parsed?.note ?? null,
    message: null,
    stale: false,
    updatedAt: Date.now(),
  };
}

function unavailable(id, name, icon, tint, message) {
  return {
    id,
    name,
    icon,
    tint,
    status: "unavailable",
    plan: null,
    windows: [],
    note: null,
    message,
    stale: false,
    updatedAt: Date.now(),
  };
}

function rateLimited(id, name, icon, tint) {
  return unavailable(id, name, icon, tint, "Rate limited; retrying shortly");
}

function reason(error) {
  return error?.status ? `HTTP ${error.status}` : "network error";
}

// Claude Code keeps the OAuth login; the usage endpoint is the same one its
// /usage command uses. Never refresh or rewrite the rotating credentials.
// macOS stores the same JSON in Keychain instead of ~/.claude/.credentials.json.
async function claudeOauth() {
  const fromFile = (await readJson(path(H(), ".claude/.credentials.json")))?.claudeAiOauth;
  if (fromFile?.accessToken) return fromFile;
  if (window()?.platform !== "macos") return null;

  const result = await run(
    "/usr/bin/security",
    ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
    { timeout: 10000 },
  );
  if (!result || result.code !== 0) return null;
  try {
    const document = JSON.parse(String(result.stdout).trim());
    return document?.claudeAiOauth ?? null;
  } catch {
    return null;
  }
}

async function claudeCache(plan, maxAgeMs) {
  const doc = await readJson(path(H(), ".claude.json"));
  const cached = doc?.cachedUsageUtilization;
  if (!cached?.utilization || !cached?.fetchedAtMs) return null;
  const at = Number(cached.fetchedAtMs);
  if (!Number.isFinite(at) || Date.now() - at > maxAgeMs) return null;
  const parsed = parseClaude(cached.utilization, { plan });
  if (!parsed.windows.length) return null;
  const result = report("claude", "Claude", "icons/claude.svg", false, parsed);
  result.updatedAt = at;
  result.note = "Cached by Claude Code";
  return result;
}

export async function collectClaude(force = false) {
  if (!force && isCooling("claude")) return rateLimited("claude", "Claude", "icons/claude.svg", false);
  const oauth = await claudeOauth();
  if (!oauth?.accessToken) return claudeCache(null, 2 * 60 * 60 * 1000);
  const plan = oauth.subscriptionType ?? null;
  const expiresAt = Number(oauth.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt <= Date.now() + 30000) {
    return (await claudeCache(plan, 2 * 60 * 60 * 1000))
      ?? unavailable("claude", "Claude", "icons/claude.svg", false, "Run Claude Code to refresh the login");
  }

  try {
    const body = await getJson("https://api.anthropic.com/api/oauth/usage", {
      Authorization: `Bearer ${oauth.accessToken}`,
      "anthropic-beta": "oauth-2025-04-20",
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    });
    return report("claude", "Claude", "icons/claude.svg", false, parseClaude(body, { plan }));
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) {
      return (await claudeCache(plan, 2 * 60 * 60 * 1000))
        ?? unavailable("claude", "Claude", "icons/claude.svg", false, "Run Claude Code to sign in");
    }
    if (error?.status === 429) {
      cool("claude");
      return rateLimited("claude", "Claude", "icons/claude.svg", false);
    }
    return unavailable("claude", "Claude", "icons/claude.svg", false, `Usage unavailable (${reason(error)})`);
  }
}

export async function collectCodex(force = false) {
  if (!force && isCooling("codex")) return rateLimited("codex", "Codex", "icons/codex.svg", false);
  const auth = await readJson(path(H(), ".codex/auth.json"));
  const tokens = auth?.tokens;
  if (!tokens?.access_token) return null;

  const headers = {
    Authorization: `Bearer ${tokens.access_token}`,
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
  if (tokens.account_id) headers["ChatGPT-Account-Id"] = String(tokens.account_id);

  try {
    const body = await getJson("https://chatgpt.com/backend-api/wham/usage", headers);
    return report("codex", "Codex", "icons/codex.svg", false, parseCodex(body));
  } catch (error) {
    if (error?.status === 401 || error?.status === 403) {
      return unavailable("codex", "Codex", "icons/codex.svg", false, "Run codex login");
    }
    if (error?.status === 429) {
      cool("codex");
      return rateLimited("codex", "Codex", "icons/codex.svg", false);
    }
    return unavailable("codex", "Codex", "icons/codex.svg", false, `Usage unavailable (${reason(error)})`);
  }
}

function copilotFiles() {
  return [
    path(H(), "AppData/Local/github-copilot/apps.json"),
    path(H(), ".config/github-copilot/apps.json"),
    path(H(), "Library/Application Support/github-copilot/apps.json"),
  ];
}

function ghHostsFiles() {
  return [
    path(H(), "AppData/Roaming/GitHub CLI/hosts.yml"),
    path(H(), ".config/gh/hosts.yml"),
  ];
}

export async function collectCopilot(force = false) {
  if (!force && isCooling("copilot")) return rateLimited("copilot", "Copilot", "icons/copilot.svg", true);
  const tokens = [];
  const apps = await readJsonAny(copilotFiles());
  if (apps && typeof apps === "object") {
    for (const entry of Object.values(apps)) {
      if (entry?.oauth_token) tokens.push(String(entry.oauth_token));
    }
  }
  for (const file of ghHostsFiles()) {
    const text = await readText(file);
    if (!text) continue;
    for (const match of text.matchAll(/oauth_token:\s*([^\s#]+)/g)) tokens.push(match[1]);
  }

  const unique = [...new Set(tokens)];
  let last = null;

  const tryToken = async (token) => {
    try {
      return await getJson("https://api.github.com/copilot_internal/user", {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "X-GitHub-Api-Version": "2025-05-01",
        "User-Agent": USER_AGENT,
      });
    } catch (error) {
      last = error;
      return null;
    }
  };

  for (const token of unique) {
    const body = await tryToken(token);
    if (body) return report("copilot", "Copilot", "icons/copilot.svg", true, parseCopilot(body));
    if (last?.status !== 401 && last?.status !== 403 && last?.status !== 404) break;
  }

  // A standalone Copilot CLI may keep its token in the gh credential store
  // instead of apps.json. Only ask gh when the file tokens were absent or stale.
  if (!last || last.status === 401 || last.status === 403 || last.status === 404) {
    let gh = null;
    for (const command of ghCommands()) {
      gh = await run(command, ["auth", "token"], { timeout: 10000 });
      if (gh) break;
    }
    if (gh?.code === 0) {
      const token = String(gh.stdout).trim();
      if (token) {
        const body = await tryToken(token);
        if (body) return report("copilot", "Copilot", "icons/copilot.svg", true, parseCopilot(body));
      }
    }
  }

  if (!last) return null;
  if (last.status === 404) {
    return unavailable("copilot", "Copilot", "icons/copilot.svg", true, "No Copilot plan found");
  }
  if (last.status === 401 || last.status === 403) {
    return unavailable("copilot", "Copilot", "icons/copilot.svg", true, "Sign in to GitHub Copilot");
  }
  if (last.status === 429) {
    cool("copilot");
    return rateLimited("copilot", "Copilot", "icons/copilot.svg", true);
  }
  return unavailable("copilot", "Copilot", "icons/copilot.svg", true, `Usage unavailable (${reason(last)})`);
}

function cursorFiles() {
  return [
    path(H(), "AppData/Roaming/Cursor/auth.json"),
    path(H(), ".config/Cursor/auth.json"),
    path(H(), ".config/cursor/auth.json"),
    path(H(), "Library/Application Support/Cursor/auth.json"),
    path(H(), ".cursor/auth.json"),
  ];
}

export async function collectCursor(force = false) {
  if (!force && isCooling("cursor")) return rateLimited("cursor", "Cursor", "icons/cursor.svg", true);
  const tokens = [];
  for (const file of cursorFiles()) {
    const auth = await readJson(file);
    const token = auth?.accessToken ?? auth?.access_token;
    if (token) tokens.push(String(token));
  }
  const unique = [...new Set(tokens)];
  if (!unique.length) return null;

  let last = null;
  for (const token of unique) {
    try {
      const body = await getJson(
        "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
        {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        { method: "POST", body: "{}" },
      );
      const parsed = parseCursor(body);
      if (!parsed.windows.length) {
        return unavailable("cursor", "Cursor", "icons/cursor.svg", true, "No Cursor limits reported");
      }
      return report("cursor", "Cursor", "icons/cursor.svg", true, parsed);
    } catch (error) {
      last = error;
      if (error?.status !== 401 && error?.status !== 403) break;
    }
  }
  if (last?.status === 404) {
    return unavailable("cursor", "Cursor", "icons/cursor.svg", true, "No Cursor plan found");
  }
  if (last?.status === 401 || last?.status === 403) {
    return unavailable("cursor", "Cursor", "icons/cursor.svg", true, "Sign in to Cursor");
  }
  if (last?.status === 429) {
    cool("cursor");
    return rateLimited("cursor", "Cursor", "icons/cursor.svg", true);
  }
  return unavailable("cursor", "Cursor", "icons/cursor.svg", true, `Usage unavailable (${reason(last)})`);
}

export async function collectOpenCode(force = false) {
  if (!force && isCooling("opencode-go")) {
    return rateLimited("opencode-go", "OpenCode Go", "icons/opencode.svg", true);
  }
  const helper = path(appHome(), "mods/agent-usage/opencode-usage.mjs");
  let result = null;
  for (const command of nodeCommands()) {
    result = await run(command, [helper], { timeout: 30000 });
    if (result) break;
  }
  if (!result) return null;
  if (result.code === 2) return null;
  if (result.code !== 0) {
    return unavailable("opencode-go", "OpenCode Go", "icons/opencode.svg", true, "OpenCode usage unavailable");
  }
  let body;
  try {
    body = JSON.parse(String(result.stdout).trim());
  } catch {
    return unavailable("opencode-go", "OpenCode Go", "icons/opencode.svg", true, "OpenCode returned invalid usage");
  }
  if (body?.error) {
    if (String(body.error).includes("429")) {
      cool("opencode-go");
      return rateLimited("opencode-go", "OpenCode Go", "icons/opencode.svg", true);
    }
    return unavailable("opencode-go", "OpenCode Go", "icons/opencode.svg", true, String(body.error).slice(0, 120));
  }
  const parsed = parseOpenCode(body);
  if (!parsed.windows.length) {
    return unavailable("opencode-go", "OpenCode Go", "icons/opencode.svg", true, "No OpenCode Go limits reported");
  }
  return report("opencode-go", "OpenCode Go", "icons/opencode.svg", true, parsed);
}

function parsePlan(result) {
  if (!result || result.code !== 0) return null;
  const text = String(result.stdout ?? "");
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start))?.plan ?? null;
  } catch {
    return null;
  }
}

async function antigravityPlan() {
  if (window()?.platform === "windows") {
    const helper = path(appHome(), "mods/agent-usage/antigravity-tier.ps1");
    const result = await run(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helper],
      { timeout: 15000 },
    );
    return parsePlan(result);
  }

  const helper = path(appHome(), "mods/agent-usage/antigravity-tier.mjs");
  let result = null;
  for (const command of nodeCommands()) {
    result = await run(command, [helper], { timeout: 20000 });
    if (result) break;
  }
  return parsePlan(result);
}

export async function collectAntigravity() {
  const [result, plan] = await Promise.all([
    (async () => {
      for (const command of agyCommands()) {
        const found = await run(command, ["-p", "/usage", "--output-format", "json"], { timeout: 30000 });
        if (found) return found;
      }
      return null;
    })(),
    antigravityPlan(),
  ]);
  if (!result || result.code !== 0) return null;
  const parsed = parseAntigravity(result.stdout);
  if (parsed.error) {
    return unavailable("antigravity", "Antigravity", "icons/antigravity.svg", false, `Usage unavailable (${parsed.error})`);
  }
  if (!parsed.windows.length) return null;
  return report("antigravity", "Antigravity", "icons/antigravity.svg", false, { ...parsed, plan });
}

const QUICK = [collectClaude, collectCodex, collectCopilot, collectCursor, collectOpenCode];

export async function collectAll({ slow = true, force = false } = {}) {
  const jobs = QUICK.map((collect) => collect(force).catch(() => null));
  if (slow) jobs.push(collectAntigravity().catch(() => null));
  return (await Promise.all(jobs)).filter(Boolean);
}
