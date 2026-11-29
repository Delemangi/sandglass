// Reads the OpenCode Go usage endpoint using the login OpenCode already stored.
// Prints only the usage reply (or { error }); never prints the credential.
// Exits with code 2 when this machine has no OpenCode login.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const URLS = [
  'https://opencode.ai/zen/go/v1/usage',
  'https://opencode.ai/inference/go/v1/usage',
];
const MAX_TOKENS = 8;

const loadSqlite = async () => {
  try {
    const sqlite = await import('node:sqlite');
    return sqlite.DatabaseSync;
  } catch {
    // Older Node releases may not expose the SQLite module without a flag; auth.json still works.
    return null;
  }
};

const DatabaseSync = await loadSqlite();

const dataHome =
  process.env.XDG_DATA_HOME || path.join(HOME, '.local', 'share');
const dbPaths = [
  process.env.OPENCODE_DB,
  path.join(dataHome, 'opencode', 'opencode.db'),
  path.join(HOME, 'AppData', 'Local', 'opencode', 'opencode.db'),
  path.join(HOME, 'Library', 'Application Support', 'opencode', 'opencode.db'),
  path.join(HOME, '.config', 'opencode', 'opencode.db'),
].filter(Boolean);

const authPaths = [
  path.join(dataHome, 'opencode', 'auth.json'),
  path.join(HOME, '.config', 'opencode', 'auth.json'),
  path.join(HOME, 'AppData', 'Local', 'opencode', 'auth.json'),
  path.join(HOME, 'Library', 'Application Support', 'opencode', 'auth.json'),
];

const tokens = new Set();

const addToken = (value) => {
  const token = typeof value === 'string' ? value.trim() : '';
  if (token) tokens.add(token);
};

const tokenFromValue = (raw) => {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return;
    }
  }
  if (!value || typeof value !== 'object') return;
  addToken(value.access);
  addToken(value.key);
  addToken(value.metadata?.access);
  addToken(value.metadata?.key);
};

const readDatabase = (file) => {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Paths are OpenCode's own data locations.
  if (!DatabaseSync || !fs.existsSync(file)) return;
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 3_000 });
    const rows = db
      .prepare(
        'select integration_id, value from credential ' +
          "where integration_id in ('opencode-go','opencode') " +
          "order by case integration_id when 'opencode' then 0 else 1 end, active desc, time_updated desc limit 8",
      )
      .all();
    for (const row of rows) tokenFromValue(row.value);
  } catch {
    // A locked or migrated database is not fatal: auth.json may still have a key.
  } finally {
    try {
      db?.close();
    } catch {
      // Closing a broken handle is not fatal either.
    }
  }
};

const readAuthFile = (file) => {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- Paths are OpenCode's own data locations.
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    tokenFromValue(data?.['opencode-go']);
    tokenFromValue(data?.opencode);
  } catch {
    // Missing, unreadable or malformed auth files are skipped.
  }
};

const RETRYABLE_STATUSES = new Set([401, 403, 404]);

const isRetryable = (status) => RETRYABLE_STATUSES.has(status);

const readBody = async (response) => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};

// Tries one token on each URL: a reply body, or the last HTTP status
// (0: offline). A status other than 401/403/404 means another URL will not
// help, so the caller moves on to the next token.
const tryToken = async (token) => {
  let lastStatus = null;
  for (const url of URLS) {
    let response;
    try {
      response = await fetch(url, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'herdr-agent-usage/1',
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      lastStatus = 0;
      continue;
    }
    if (response.ok) return { body: (await readBody(response)) ?? {} };
    lastStatus = response.status;
    if (!isRetryable(response.status)) break;
  }
  return { lastStatus };
};

// The first usage reply any token gets, or the last HTTP status.
const fetchUsage = async () => {
  let lastStatus = null;
  for (const token of [...tokens].slice(0, MAX_TOKENS)) {
    const result = await tryToken(token);
    if (result.body) return result;
    lastStatus = result.lastStatus;
  }
  return { lastStatus };
};

const errorMessage = (status) => {
  if (status === 401 || status === 403) {
    return 'OpenCode Go rejected the saved key';
  }
  return status
    ? `OpenCode Go answered HTTP ${status}`
    : 'OpenCode Go is unreachable';
};

for (const file of dbPaths) readDatabase(file);
for (const file of authPaths) readAuthFile(file);

if (tokens.size === 0) {
  process.exitCode = 2;
} else {
  const { body, lastStatus } = await fetchUsage();
  const reply = body ?? { error: errorMessage(lastStatus) };
  process.stdout.write(`${JSON.stringify(reply)}\n`);
}
