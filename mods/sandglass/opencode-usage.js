// Reads the OpenCode Go usage endpoint using the login OpenCode already stored.
// Prints only the usage reply (or { error }); never prints the credential.
// Exits with code 2 when this machine has no OpenCode login. `--home` reads a
// WSL distribution's login instead, from its Linux folders.
// Usage: node opencode-usage.js [--home <folder>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const homeArg = process.argv[2] === '--home' ? process.argv[3] : null;
const HOME = homeArg || os.homedir();
// The documented Go usage endpoint (opencode.ai/docs/console/go).
const URL = 'https://opencode.ai/inference/go/v1/usage';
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

// This machine's variables don't describe a WSL distribution's folders.
const env = homeArg ? {} : process.env;
const dataHome = env.XDG_DATA_HOME || path.join(HOME, '.local', 'share');
const dbPaths = [
  env.OPENCODE_DB,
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

// Windows can't lock a file in a WSL distribution, so SQLite refuses to read it
// ("database is locked") unless told that it won't change. It then takes no
// lock and skips the write-ahead log: a new login shows once OpenCode has moved
// it into the database, at the latest when it closes.
const unlocked = (file) => {
  const name = file.split(path.sep).map(encodeURIComponent).join('/');
  return `file://${name.startsWith('/') ? '' : '/'}${name}?immutable=1`;
};

const readDatabase = (file) => {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- Paths are OpenCode's own data locations.
  if (!DatabaseSync || !fs.existsSync(file)) return;
  let db;
  try {
    db = new DatabaseSync(homeArg ? unlocked(file) : file, {
      readOnly: true,
      timeout: 3_000,
    });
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

const readBody = async (response) => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};

// A reply body, or the HTTP status (0: offline).
const tryToken = async (token) => {
  try {
    const response = await fetch(URL, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'herdr-sandglass/1',
      },
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok
      ? { body: (await readBody(response)) ?? {} }
      : { lastStatus: response.status };
  } catch {
    return { lastStatus: 0 };
  }
};

// The first usage reply any token gets, or the last HTTP status.
const fetchUsage = async () => {
  let lastStatus = null;
  for (const token of [...tokens].slice(0, MAX_TOKENS)) {
    const result = await tryToken(token);
    if (result.body) return result;
    lastStatus = result.lastStatus;
    // Rate limits, outages and a network that is down are not about the key; the
    // next one would fail too.
    if (lastStatus === 0 || lastStatus === 429 || lastStatus >= 500) break;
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
  const reply = body ?? {
    error: errorMessage(lastStatus),
    offline: lastStatus === 0,
  };
  process.stdout.write(`${JSON.stringify(reply)}\n`);
}
