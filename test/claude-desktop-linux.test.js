/* eslint-disable security/detect-non-literal-fs-filename -- Paths are this repo and a temporary folder. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createCipheriv, pbkdf2Sync, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

const HELPER = path.join(
  import.meta.dirname,
  '../mods/sandglass/claude-desktop-usage.js',
);
// What the stand-in stores hold, new each run.
const STORED = randomUUID();

// As Electron's safeStorage seals it on Linux.
const seal = (text, password) => {
  const key = pbkdf2Sync(password, 'saltysalt', 1, 16, 'sha1');
  // eslint-disable-next-line sonarjs/encryption-secure-mode -- What Electron uses.
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
  const parts = [Buffer.from('v11'), cipher.update(text), cipher.final()];
  // eslint-disable-next-line unicorn/prefer-uint8array-base64 -- Needs a newer Node than 24.
  return Buffer.concat(parts).toString('base64');
};

// Expired, so the helper asks nobody.
const CACHE = JSON.stringify({
  'acct:a|org:o:https://api.anthropic.com:user:inference user:profile': {
    expiresAt: 1,
    subscriptionType: 'max',
    token: 'made-up',
  },
});

const place = { bin: '', home: '' };

// A stand-in for a store's program, answering only for what the app saved.
const addProgram = (name, wanted, answer) => {
  const script = `#!/bin/sh\n[ "$*" = "${wanted}" ] && echo "${answer}"\n`;
  writeFileSync(path.join(place.bin, name), script, { mode: 0o755 });
};
const addSecretTool = (answer) =>
  addProgram('secret-tool', 'lookup application Claude', answer);
const addWallet = (name = 'kdewallet') =>
  addProgram(
    'kwallet-query',
    `-f Chromium Keys -r Chromium Safe Storage ${name}`,
    STORED,
  );

const ask = (desktop = 'GNOME') => {
  const { stdout } = spawnSync(process.execPath, [HELPER, 'usage'], {
    encoding: 'utf8',
    env: {
      HOME: place.home,
      PATH: place.bin,
      XDG_CURRENT_DESKTOP: desktop,
    },
    timeout: 30_000,
  });
  return JSON.parse(stdout);
};

describe(
  "the Claude desktop app's login on Linux",
  { skip: process.platform !== 'linux' },
  () => {
    beforeEach(() => {
      place.home = mkdtempSync(path.join(os.tmpdir(), 'sandglass-desktop-'));
      place.bin = path.join(place.home, 'bin');
      const app = path.join(place.home, '.config', 'Claude');
      mkdirSync(place.bin);
      mkdirSync(app, { recursive: true });
      writeFileSync(
        path.join(app, 'config.json'),
        JSON.stringify({
          lastKnownAccountUuid: 'a',
          'oauth:tokenCacheV2': seal(CACHE, STORED),
        }),
      );
    });
    afterEach(() => {
      rmSync(place.home, { force: true, recursive: true });
    });

    test('opens with the password in the keyring', () => {
      addSecretTool(STORED);
      assert.deepEqual(ask(), { error: 'expired', plan: 'max' });
    });

    test("opens with KDE's wallet when the keyring has none or an old one", () => {
      addWallet();
      assert.equal(ask().error, 'expired');
      addSecretTool('old');
      assert.equal(ask().error, 'expired');
    });

    test('says what is missing', () => {
      assert.equal(ask().error, 'no secret-tool');
      addSecretTool('old');
      assert.equal(ask().error, 'login unreadable');
      // Locked: found, but not handed over.
      addProgram('secret-tool', 'search application Claude', '[/1]');
      assert.equal(ask().error, 'keychain');
    });

    test("KDE's own wallet comes first, by the name it has there", () => {
      const folder = path.join(place.home, '.config');
      writeFileSync(
        path.join(folder, 'kwalletrc'),
        '[Other]\nDefault Wallet=no\n\n[Wallet]\nEnabled=true\nDefault Wallet=mine\n',
      );
      addWallet('mine');
      // A keyring that never answers in time.
      const script = '#!/bin/sh\n/bin/sleep 3\nexit 1\n';
      writeFileSync(path.join(place.bin, 'secret-tool'), script, {
        mode: 0o755,
      });
      assert.equal(ask('KDE').error, 'expired');
      assert.equal(ask().error, 'keychain');
    });
  },
);
