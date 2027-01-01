// Reads the Antigravity CLI login from the macOS Keychain or Linux Secret
// Service and asks Code Assist which paid tier it belongs to. Prints only
// { tierId, tierName, credits } (or { error }), credits being the Google AI
// credits' { amount, minimum } or null; the access token never leaves this
// process. `--home` reads a WSL distribution's login from its token file, and
// `--no-store` this machine's, leaving the Keychain or keyring alone. A reply
// with `storeRefused` means the store asked the person and got no yes.
// Usage: node antigravity-tier.js [--home <folder>] [version] [--no-store]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { decodeKeychainLogin } from './go-keyring.js';
import { isLockedAway } from './keyring.js';

const NO_STORE = process.argv.includes('--no-store');
const argv = process.argv.slice(2).filter((arg) => arg !== '--no-store');
const homeArg = argv[0] === '--home' ? argv.splice(0, 2)[1] : null;
const HOME = homeArg || os.homedir();
const CLI_DIR = path.join(HOME, '.gemini', 'antigravity-cli');
const TOKEN_FILE = path.join(CLI_DIR, 'antigravity-oauth-token');
const PROJECT_FILE = path.join(CLI_DIR, 'cache', 'default_project_id.txt');
const URL =
  'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const CLI_VERSION = argv[0] || '1.5.20';

// Long enough to answer the store's prompt.
const STORE_TIMEOUT_MS = 25_000;
// `security`'s exit code for an item that isn't there.
const KEYCHAIN_NO_ITEM = 44;
// secret-tool says the same for a missing item and a dismissed prompt, but
// only a prompt (or a locked keyring) takes this long.
const PROMPT_MS = 2_000;
const store = { refused: false };

const print = (reply) => {
  process.stdout.write(`${JSON.stringify(reply)}\n`);
};

const readTokenFile = () => {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A fixed path under the Antigravity CLI's folder.
    return JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
  } catch {
    return null;
  }
};

const readKeychain = () => {
  try {
    const text = execFileSync(
      '/usr/bin/security',
      ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w'],
      { encoding: 'utf8', timeout: STORE_TIMEOUT_MS },
    );
    return JSON.parse(decodeKeychainLogin(text));
  } catch (error) {
    // A JSON error has no `status`; a timeout's is null.
    store.refused =
      error.status !== undefined && error.status !== KEYCHAIN_NO_ITEM;
    return readTokenFile();
  }
};

const readSecretService = () => {
  const lookups = [
    ['lookup', 'service', 'gemini', 'username', 'antigravity'],
    ['lookup', 'service', 'gemini', 'account', 'antigravity'],
  ];
  for (const lookup of lookups) {
    const started = Date.now();
    try {
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- secret-tool lives wherever the distribution installs it.
      const text = execFileSync('secret-tool', lookup, {
        encoding: 'utf8',
        timeout: STORE_TIMEOUT_MS,
      });
      return JSON.parse(text.trim());
    } catch {
      // A locked keyring never answers, and a dismissed prompt would only come
      // back. Otherwise try the next attribute spelling.
      store.refused =
        Date.now() - started >= PROMPT_MS || isLockedAway(lookup.slice(1));
      if (store.refused) break;
    }
  }
  return readTokenFile();
};

const readCredential = () => {
  // A WSL distribution has no secret store Windows could reach.
  if (homeArg || NO_STORE) return readTokenFile();
  if (process.platform === 'darwin') return readKeychain();
  if (process.platform === 'linux') return readSecretService();
  return null;
};

const readProject = () => {
  const fromEnvironment = homeArg
    ? null
    : (process.env.AGY_AUTH_PROJECT_ID ??
      process.env.ANTIGRAVITY_PROJECT_ID ??
      process.env.GEMINI_DEFAULT_PROJECT);
  if (fromEnvironment) return fromEnvironment;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A fixed path under the Antigravity CLI's folder.
    return fs.readFileSync(PROJECT_FILE, 'utf8').trim() || null;
  } catch {
    return null;
  }
};

// The Google AI credits on the tier: their amount and the least a request
// needs, or null. Code Assist leaves the amount out when there are none.
const googleCredits = (tier) => {
  const list = tier?.availableCredits;
  const entries = Array.isArray(list) ? list : [list];
  const entry = entries.find(
    (item) => String(item?.creditType ?? '').toUpperCase() === 'GOOGLE_ONE_AI',
  );
  if (!entry || entry.creditAmount === undefined) return null;
  return {
    amount: Number(entry.creditAmount),
    minimum: Number(entry.minimumCreditAmountForUsage ?? 0),
  };
};

const lookupTier = async () => {
  if (!homeArg && process.platform === 'win32') {
    return { error: 'unsupported platform' };
  }

  const token = readCredential()?.token?.access_token;
  if (!token) return { error: 'no Antigravity login' };

  const project = readProject() || 'default-cli-project';
  const osType = !homeArg && process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const response = await fetch(URL, {
    body: JSON.stringify({ cloudaicompanionProject: project }),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': `antigravity/cli/${CLI_VERSION} (os_type=${osType}; arch=${arch}; auth_method=consumer)`,
    },
    method: 'POST',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    return { error: `Code Assist answered HTTP ${response.status}` };

  let body;
  try {
    body = await response.json();
  } catch {
    return { error: 'invalid reply' };
  }
  const tier = body?.paidTier ?? body?.currentTier;
  return tier
    ? {
        credits: googleCredits(tier),
        tierId: String(tier.id ?? ''),
        tierName: String(tier.name ?? ''),
      }
    : { error: 'no tier reported' };
};

try {
  const reply = await lookupTier();
  print(store.refused ? { ...reply, storeRefused: true } : reply);
} catch {
  print({
    error: 'tier unavailable',
    ...(store.refused && { storeRefused: true }),
  });
}
