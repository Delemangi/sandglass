import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/* eslint-disable security/detect-non-literal-fs-filename -- Files in a fresh temporary folder. */

const HELPER = path.join(
  import.meta.dirname,
  '..',
  'mods',
  'sandglass',
  'find-profiles.js',
);

test('find-profiles lists folders holding any of the given files', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'find-profiles-'));
  try {
    for (const [folder, file] of [
      ['.claude', '.credentials.json'],
      ['.claude-2', '.claude.json'],
      ['.claude-3', 'other.txt'],
      ['.claudette', '.credentials.json'],
    ]) {
      mkdirSync(path.join(home, folder));
      writeFileSync(path.join(home, folder, file), '{}');
    }
    const run = (...files) =>
      JSON.parse(
        spawnSync(process.execPath, [HELPER, '.claude', ...files], {
          encoding: 'utf8',
          env: { ...process.env, HOME: home, USERPROFILE: home },
          timeout: 30_000,
        }).stdout,
      ).profiles;
    assert.deepEqual(run('.credentials.json'), ['.claude']);
    assert.deepEqual(run('.credentials.json', '.claude.json'), [
      '.claude',
      '.claude-2',
    ]);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

/* eslint-enable security/detect-non-literal-fs-filename -- End of the temporary-folder test. */
