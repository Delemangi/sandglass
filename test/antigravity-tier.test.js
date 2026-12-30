import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const HELPER = path.join(
  import.meta.dirname,
  '../mods/sandglass/antigravity-tier.js',
);

// The helper's reply on a machine with no login, where secret-tool runs
// `script`.
const replyWith = (script, ...args) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'antigravity-tier-'));
  try {
    const tool = path.join(dir, 'secret-tool');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A file in a fresh temporary folder.
    writeFileSync(tool, `#!/bin/sh\n${script}\n`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- The same file.
    chmodSync(tool, 0o700);
    const result = spawnSync(process.execPath, [HELPER, '1.5.20', ...args], {
      encoding: 'utf8',
      env: { ...process.env, HOME: dir, PATH: `${dir}:${process.env.PATH}` },
      timeout: 30_000,
    });
    return JSON.parse(result.stdout);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
};

const NO_LOGIN = 'no Antigravity login';
const DISMISSED = 'sleep 2.2; exit 1';

test(
  'antigravity-tier.js tells a refused keyring from a missing login',
  { skip: process.platform !== 'linux' },
  () => {
    assert.deepEqual(replyWith('exit 1'), { error: NO_LOGIN });
    assert.deepEqual(replyWith(DISMISSED), {
      error: NO_LOGIN,
      storeRefused: true,
    });
    assert.deepEqual(replyWith(DISMISSED, '--no-store'), { error: NO_LOGIN });
  },
);
