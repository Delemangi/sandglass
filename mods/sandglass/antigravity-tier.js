// Reads the Antigravity CLI login from the macOS Keychain or Linux Secret
// Service and asks Code Assist which paid tier it belongs to. Prints only
// { tierId, tierName, credits } (or { error }), credits being the Google AI
// credits' { amount, minimum } or null; the access token never leaves this
// process. `--home` reads a WSL distribution's login from its token file.
// Usage: node antigravity-tier.js [--home <folder>] [antigravity-cli-version]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { decodeKeychainLogin } from './go-keyring.js';

const argv = process.argv.slice(2);
const homeArg = argv[0] === '--home' ? argv.splice(0, 2)[1] : null;
const HOME = homeArg || os.homedir();
const CLI_DIR = path.join(HOME, '.gemini', 'antigravity-cli');
const TOKEN_FILE = path.join(CLI_DIR, 'antigravity-oauth-token');
const PROJECT_FILE = path.join(CLI_DIR, 'cache', 'default_project_id.txt');
const URL =
  'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const CLI_VERSION = argv[0] || '1.5.20';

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
      { encoding: 'utf8', timeout: 10_000 },
    );
    return JSON.parse(decodeKeychainLogin(text));
  } catch {
    return readTokenFile();
  }
};

const readSecretService = () => {
  const lookups = [
    ['lookup', 'service', 'gemini', 'username', 'antigravity'],
    ['lookup', 'service', 'gemini', 'account', 'antigravity'],
  ];
  for (const lookup of lookups) {
    try {
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- secret-tool lives wherever the distribution installs it.
      const text = execFileSync('secret-tool', lookup, {
        encoding: 'utf8',
        timeout: 10_000,
      });
      return JSON.parse(text.trim());
    } catch (error) {
      // A locked keyring never answers; another try would only use up the time
      // the mod gives this helper. Otherwise try the next attribute spelling.
      if (error.code === 'ETIMEDOUT') break;
    }
  }
  return readTokenFile();
};

const readCredential = () => {
  // A WSL distribution has no secret store Windows could reach.
  if (homeArg) return readTokenFile();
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
  print(await lookupTier());
} catch {
  print({ error: 'tier unavailable' });
}
