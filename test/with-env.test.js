import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '../mods/sandglass/with-env.ps1');
const PRINT =
  'console.log(JSON.stringify([process.env.CLAUDE_CONFIG_DIR, process.env.PSExecutionPolicyPreference ?? null, process.argv.slice(1)])); process.exit(3)';
const NOT_FOUND = /was not found/u;

const withEnv = (...args) =>
  spawnSync(
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- Found as Herdr finds it.
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args],
    { encoding: 'utf8', timeout: 30_000 },
  );

test(
  'with-env.ps1 sets the variable and passes the arguments on unchanged',
  { skip: process.platform !== 'win32' },
  () => {
    const args = ['Say "hi" first', '"b c"', '', 'a b\\', 'a&b', 'x'];
    const result = withEnv(
      'CLAUDE_CONFIG_DIR=C:/a b/.claude-2',
      'node',
      '-e',
      PRINT,
      '--',
      ...args,
    );
    assert.equal(result.status, 3, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [
      'C:/a b/.claude-2',
      // Its own Bypass must not reach what the program starts.
      null,
      args,
    ]);
  },
);

test(
  "with-env.ps1 starts npm's .cmd files, without a variable too",
  { skip: process.platform !== 'win32' },
  () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'with-env-'));
    try {
      const file = path.join(dir, 'claude.cmd');
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- A file in a fresh temporary folder.
      writeFileSync(file, '@echo off\r\necho %~1,%~2,%~3\r\nexit /b 4\r\n');
      const result = withEnv(file, '-p', 'Reply with OK.', '');
      assert.equal(result.status, 4, result.stderr);
      assert.equal(result.stdout.trim(), '-p,Reply with OK.,');
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  },
);

test(
  'with-env.ps1 exits 9009 when there is no such program',
  { skip: process.platform !== 'win32' },
  () => {
    const result = withEnv('A=b', 'sandglass-no-such-program');
    assert.equal(result.status, 9_009);
    assert.match(result.stderr, NOT_FOUND);
  },
);
