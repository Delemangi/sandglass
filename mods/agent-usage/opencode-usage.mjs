// Reads the OpenCode Go usage endpoint using the login OpenCode already stored.
// Prints only the usage reply (or { error }); never prints the credential.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  // Older Node releases may not expose node:sqlite without a flag; auth.json still works.
}

const HOME = os.homedir();
const URLS = [
  "https://opencode.ai/zen/go/v1/usage",
  "https://opencode.ai/inference/go/v1/usage",
];

const dataHome = process.env.XDG_DATA_HOME || path.join(HOME, ".local", "share");
const dbPaths = [
  process.env.OPENCODE_DB,
  path.join(dataHome, "opencode", "opencode.db"),
  path.join(HOME, "AppData", "Local", "opencode", "opencode.db"),
  path.join(HOME, "Library", "Application Support", "opencode", "opencode.db"),
  path.join(HOME, ".config", "opencode", "opencode.db"),
].filter(Boolean);

const authPaths = [
  path.join(dataHome, "opencode", "auth.json"),
  path.join(HOME, ".config", "opencode", "auth.json"),
  path.join(HOME, "AppData", "Local", "opencode", "auth.json"),
  path.join(HOME, "Library", "Application Support", "opencode", "auth.json"),
];

const tokens = [];
const seen = new Set();

function addToken(value) {
  const token = typeof value === "string" ? value.trim() : "";
  if (!token || seen.has(token)) return;
  seen.add(token);
  tokens.push(token);
}

function tokenFromValue(raw) {
  if (!raw) return;
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return;
    }
  }
  if (!value || typeof value !== "object") return;
  addToken(value.access);
  addToken(value.key);
  addToken(value.metadata?.access);
  addToken(value.metadata?.key);
}

function readDatabase(file) {
  if (!DatabaseSync || !fs.existsSync(file)) return;
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 3000 });
    const rows = db.prepare(
      "select integration_id, value from credential " +
      "where integration_id in ('opencode-go','opencode') " +
      "order by case integration_id when 'opencode' then 0 else 1 end, active desc, time_updated desc limit 8"
    ).all();
    for (const row of rows) tokenFromValue(row.value);
  } catch {
    // A locked or migrated database is not fatal: auth.json may still have a key.
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

function readAuthFile(file) {
  if (!fs.existsSync(file)) return;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    tokenFromValue(data?.["opencode-go"]);
    tokenFromValue(data?.opencode);
  } catch {
    // ignore unreadable or malformed auth files
  }
}

for (const file of dbPaths) readDatabase(file);
for (const file of authPaths) readAuthFile(file);

if (!tokens.length) {
  process.exit(2);
}

let lastStatus = null;
for (const token of tokens.slice(0, 8)) {
  for (const url of URLS) {
    let response;
    try {
      response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "User-Agent": "herdr-agent-usage/1",
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      lastStatus = 0;
      continue;
    }
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (response.ok) {
      console.log(JSON.stringify(body ?? {}));
      process.exit(0);
    }
    lastStatus = response.status;
    if (response.status !== 401 && response.status !== 403 && response.status !== 404) break;
  }
}

const message = lastStatus === 401 || lastStatus === 403
  ? "OpenCode Go rejected the saved key"
  : lastStatus
    ? `OpenCode Go answered HTTP ${lastStatus}`
    : "OpenCode Go is unreachable";
console.log(JSON.stringify({ error: message }));
