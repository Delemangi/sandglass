// Reads the Claude desktop app's login, which the app keeps encrypted with
// Electron's safeStorage in its config.json, and asks Anthropic for that
// account's usage, or with "profile" for the account's names. Prints only
// { status, usage, plan }, { status, profile } or { error }; the token never
// leaves this process. Usage: node claude-desktop-usage.js [usage|profile]
import { execFileSync } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pickLogin } from './desktop-login.js';
import { isLockedAway } from './keyring.js';

const HOME = os.homedir();
const ASK = process.argv[2] === 'profile' ? 'profile' : 'usage';
const API = 'https://api.anthropic.com/api/oauth';
// What a sealed login starts with: on Linux "v10" would mean a fixed key, which
// the app doesn't use.
const PREFIX = process.platform === 'linux' ? 'v11' : 'v10';
// Long enough to answer the Keychain's or keyring's prompt.
const STORE_TIMEOUT_MS = 25_000;
// secret-tool says the same for a missing item and a dismissed prompt, but
// only a prompt (or a locked keyring) takes this long.
const PROMPT_MS = 2_000;
const KDE = /\bkde\b/iu;

const print = (reply) => {
  process.stdout.write(`${JSON.stringify(reply)}\n`);
};

// The app's folder: %APPDATA%\Claude on Windows (the Store build writes
// there too), Application Support on macOS, ~/.config on Linux.
const appDir = () => {
  if (process.platform === 'darwin') {
    return path.join(HOME, 'Library', 'Application Support', 'Claude');
  }
  if (process.platform === 'linux') return path.join(HOME, '.config', 'Claude');
  return path.join(
    process.env.APPDATA ?? path.join(HOME, 'AppData', 'Roaming'),
    'Claude',
  );
};

const readJson = (file) => {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A fixed file in the Claude app's folder.
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// Windows: Chromium's key, sealed with DPAPI for this user in "Local State".
// PowerShell unseals it; the key comes back on stdout, not a command line.
const windowsKey = (dir) => {
  const sealed = readJson(path.join(dir, 'Local State'))?.os_crypt
    ?.encrypted_key;
  if (!sealed) return null;
  const script =
    'Add-Type -AssemblyName System.Security;' +
    '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());' +
    "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b[5..($b.Length-1)],$null,'CurrentUser'))";
  const powershell = path.join(
    process.env.SystemRoot ?? String.raw`C:\Windows`,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
  const out = execFileSync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', input: sealed, timeout: 15_000, windowsHide: true },
  );
  // eslint-disable-next-line unicorn/prefer-uint8array-base64 -- Uint8Array.fromBase64 needs a newer Node than 24.
  return Buffer.from(out.trim(), 'base64');
};

const windowsDecrypt = (blob, key) => {
  const nonce = blob.subarray(3, 15);
  const tag = blob.subarray(-16);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(blob.subarray(15, -16)),
    decipher.final(),
  ]).toString('utf8');
};

// macOS: the password in the "Claude Safe Storage" Keychain item, stretched
// the way Chromium does it. macOS may ask once whether to allow this.
// A refused or locked Keychain (or Linux keyring) is reported apart, so the card
// can say so, as is a missing program to read the keyring with.
class StoreError extends Error {
  name = 'StoreError';
}

const chromiumKey = (password, rounds) =>
  pbkdf2Sync(password, 'saltysalt', rounds, 16, 'sha1');

const macKey = () => {
  let password;
  try {
    password = execFileSync(
      '/usr/bin/security',
      ['find-generic-password', '-s', 'Claude Safe Storage', '-w'],
      { encoding: 'utf8', timeout: STORE_TIMEOUT_MS },
    ).trim();
  } catch {
    throw new StoreError('keychain');
  }
  return chromiumKey(password, 1_003);
};

// macOS and Linux.
const cbcDecrypt = (blob, key) => {
  const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
  return Buffer.concat([
    decipher.update(blob.subarray(3)),
    decipher.final(),
  ]).toString('utf8');
};

// KDE's wallet for such passwords: "Default Wallet" in kwalletrc's [Wallet].
const WALLET = /^\[Wallet\]\n(?:(?!\[).*\n)*?Default Wallet=(?<name>.+)$/mu;
const walletName = () => {
  const file = path.join(HOME, '.config', 'kwalletrc');
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A fixed file in the home folder.
    const text = fs.readFileSync(file, 'utf8');
    return WALLET.exec(text)?.groups.name.trim() || 'kdewallet';
  } catch {
    return 'kdewallet';
  }
};

// Linux: the same password in the keyring, or in KDE's wallet, the desktop's own
// one first. Electron names it after Chromium in the wallet, and in the keyring
// only its label.
const linuxStores = () => {
  const keyring = ['secret-tool', ['lookup', 'application', 'Claude']];
  const wallet = [
    'kwallet-query',
    ['-f', 'Chromium Keys', '-r', 'Chromium Safe Storage', walletName()],
  ];
  return KDE.test(process.env.XDG_CURRENT_DESKTOP ?? '')
    ? [wallet, keyring]
    : [keyring, wallet];
};

// What a store holds: '' for nothing, null when its program isn't installed, and
// LOCKED when it may hold the password but didn't hand it over. KDE's wallet
// doesn't say which, so its no counts as locked.
const LOCKED = Symbol('locked');
const storedPassword = ([command, args]) => {
  const started = Date.now();
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: STORE_TIMEOUT_MS,
    }).trim();
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (Date.now() - started >= PROMPT_MS) throw new StoreError('keychain');
    return command !== 'secret-tool' || isLockedAway(args.slice(1))
      ? LOCKED
      : '';
  }
};

// The first password that opens the login: one desktop's store can still hold
// an old one from before the person moved to the other.
const linuxDecrypt = (blob) => {
  const answers = [];
  for (const store of linuxStores()) {
    const password = storedPassword(store);
    answers.push(password);
    if (!password || password === LOCKED) continue;
    try {
      const text = cbcDecrypt(blob, chromiumKey(password, 1));
      JSON.parse(text);
      return text;
    } catch {
      // Not this one.
    }
  }
  if (answers.includes(LOCKED)) throw new StoreError('keychain');
  if (answers.every((answer) => answer === null)) {
    throw new StoreError('no secret-tool');
  }
  throw new Error('no key');
};

const decrypt = (blob, dir) => {
  if (process.platform === 'darwin') return cbcDecrypt(blob, macKey());
  if (process.platform === 'linux') return linuxDecrypt(blob);
  return windowsDecrypt(blob, windowsKey(dir));
};

const readCache = () => {
  const dir = appDir();
  const config = readJson(path.join(dir, 'config.json'));
  const sealed = config?.['oauth:tokenCacheV2'] ?? config?.['oauth:tokenCache'];
  if (typeof sealed !== 'string' || !sealed) return {};
  // eslint-disable-next-line unicorn/prefer-uint8array-base64 -- Uint8Array.fromBase64 needs a newer Node than 24.
  const blob = Buffer.from(sealed, 'base64');
  if (blob.subarray(0, 3).toString('latin1') !== PREFIX) return {};
  const text = decrypt(blob, dir);
  const account = config?.lastKnownAccountUuid;
  return {
    account: typeof account === 'string' ? account : '',
    cache: JSON.parse(text),
  };
};

const ask = async (url, token) => {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'anthropic-beta': 'oauth-2025-04-20',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'herdr-sandglass/1',
    },
    signal: AbortSignal.timeout(15_000),
  });
  let body = null;
  if (response.ok) {
    try {
      body = await response.json();
    } catch {
      body = null;
    }
  }
  return { body, status: response.status };
};

// Only the names the card shows; the reply also holds ids and settings.
const profileOf = (body) => ({
  displayName: body?.account?.display_name ?? null,
  email: body?.account?.email ?? body?.account?.email_address ?? null,
  organization: body?.organization?.name ?? null,
  organizationType: body?.organization?.organization_type ?? null,
});

const main = async () => {
  if (!['darwin', 'linux', 'win32'].includes(process.platform)) {
    return { error: 'unsupported platform' };
  }
  let read;
  try {
    read = readCache();
  } catch (error) {
    return {
      error: error instanceof StoreError ? error.message : 'login unreadable',
    };
  }
  const login = pickLogin(read.cache, Date.now(), read.account);
  if (!login) return { error: 'no login' };
  if (login.expired) return { error: 'expired', plan: login.plan };

  if (ASK === 'profile') {
    const reply = await ask(`${API}/profile`, login.token);
    return reply.body
      ? { profile: profileOf(reply.body), status: reply.status }
      : { status: reply.status };
  }
  const { body, status } = await ask(`${API}/usage`, login.token);
  return { plan: login.plan, status, usage: body };
};

try {
  print(await main());
} catch {
  print({ error: 'usage unavailable' });
}
