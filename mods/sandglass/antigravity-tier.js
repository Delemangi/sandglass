// Reads the Antigravity CLI login from the macOS Keychain or Linux Secret
// Service and asks Code Assist which paid tier it belongs to. Prints only
// { tierId, tierName } (or { error }); the access token never leaves this
// process. Usage: node antigravity-tier.js [antigravity-cli-version]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const CLI_DIR = path.join(HOME, '.gemini', 'antigravity-cli');
const TOKEN_FILE = path.join(CLI_DIR, 'antigravity-oauth-token');
const PROJECT_FILE = path.join(CLI_DIR, 'cache', 'default_project_id.txt');
const URL =
  'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const CLI_VERSION = process.argv[2] || '1.5.20';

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

const BASE64_PREFIX = 'go-keyring-base64:';
const HEX_PREFIX = 'go-keyring-encoded:';

// The CLI stores its macOS Keychain login through go-keyring, which saves it
// as "go-keyring-base64:<base64>" (older builds: "go-keyring-encoded:<hex>").
export const decodeKeychainLogin = (text) => {
  const value = text.trim();
  if (value.startsWith(BASE64_PREFIX)) {
    // eslint-disable-next-line unicorn/prefer-uint8array-base64 -- Uint8Array.fromBase64 needs a newer Node than 24.
    return Buffer.from(value.slice(BASE64_PREFIX.length), 'base64').toString(
      'utf8',
    );
  }
  if (value.startsWith(HEX_PREFIX)) {
    return Buffer.from(value.slice(HEX_PREFIX.length), 'hex').toString('utf8');
  }
  return value;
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
    } catch {
      // Try the next attribute spelling, then the plain-file fallback.
    }
  }
  return readTokenFile();
};

const readCredential = () => {
  if (process.platform === 'darwin') return readKeychain();
  if (process.platform === 'linux') return readSecretService();
  return null;
};

const readProject = () => {
  const fromEnvironment =
    process.env.AGY_AUTH_PROJECT_ID ??
    process.env.ANTIGRAVITY_PROJECT_ID ??
    process.env.GEMINI_DEFAULT_PROJECT;
  if (fromEnvironment) return fromEnvironment;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A fixed path under the Antigravity CLI's folder.
    return fs.readFileSync(PROJECT_FILE, 'utf8').trim() || null;
  } catch {
    return null;
  }
};

const lookupTier = async () => {
  if (process.platform === 'win32') return { error: 'unsupported platform' };

  const token = readCredential()?.token?.access_token;
  if (!token) return { error: 'no Antigravity login' };

  const project = readProject() || 'default-cli-project';
  const osType = process.platform === 'darwin' ? 'darwin' : 'linux';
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
    ? { tierId: String(tier.id ?? ''), tierName: String(tier.name ?? '') }
    : { error: 'no tier reported' };
};

// Run only as a script, so the tests can import the decoder. (Not
// import.meta.main: that needs Node 24.2.)
const realPath = (file) => {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- This script's own path.
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

const isScript =
  Boolean(process.argv[1]) &&
  realPath(process.argv[1]) === realPath(import.meta.filename);

if (isScript) {
  try {
    print(await lookupTier());
  } catch {
    print({ error: 'tier unavailable' });
  }
}
