import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

/* eslint-disable security/detect-non-literal-fs-filename -- Files in a fresh temporary folder. */

const HELPER = path.join(
  import.meta.dirname,
  '..',
  'mods',
  'sandglass',
  'run-hidden.js',
);

// Runs the helper with Node itself standing in for the program.
const runHelper = (...args) =>
  spawnSync(process.execPath, [HELPER, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
  });

test('run-hidden passes the output and exit code through', () => {
  const result = runHelper(
    process.execPath,
    '-e',
    'process.stdout.write("usage"); process.exitCode = 3',
  );
  assert.equal(result.stdout, 'usage');
  assert.equal(result.status, 3);
});

test('run-hidden sets the --env variables for the program', () => {
  const result = runHelper(
    '--env',
    'SANDGLASS_TEST=a=b',
    process.execPath,
    '-e',
    'process.stdout.write(process.env.SANDGLASS_TEST)',
  );
  assert.equal(result.stdout, 'a=b');
  assert.equal(result.status, 0);
});

test('run-hidden exits 127 when the program cannot start', () => {
  const result = runHelper(path.join(import.meta.dirname, 'no-such-agy'));
  assert.equal(result.status, 127);
  assert.equal(result.stdout, '');
});

test('run-hidden exits 127 without a program to run', () => {
  assert.equal(runHelper('--env', 'A=b').status, 127);
});

test(
  'run-hidden exits 127 for a program Node cannot start directly',
  {
    skip: process.platform !== 'win32',
  },
  () => {
    // Node refuses .cmd files without a shell; that must not crash the helper.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'run-hidden-'));
    const script = path.join(dir, 'agy.cmd');
    writeFileSync(script, '@echo usage\r\n');
    try {
      assert.equal(runHelper(script).status, 127);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  },
);

test('run-hidden ends a program that outlives --timeout, children included', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'run-hidden-'));
  const marker = path.join(dir, 'child-survived');
  // The program starts a child that would write the marker after 2 seconds.
  const program = [
    "const { spawn } = require('node:child_process');",
    `spawn(process.execPath, ['-e', ${JSON.stringify(
      `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, ''), 2000)`,
    )}], { stdio: 'ignore' });`,
    'setTimeout(() => {}, 10000);',
  ].join('\n');
  try {
    const started = Date.now();
    const result = runHelper(
      '--timeout',
      '500',
      process.execPath,
      '-e',
      program,
    );
    assert.equal(result.status, 124);
    assert.ok(Date.now() - started < 5_000);
    if (process.platform === 'win32') {
      await new Promise((resolve) => {
        setTimeout(resolve, 2_500);
      });
      assert.equal(existsSync(marker), false);
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
/* eslint-enable security/detect-non-literal-fs-filename -- End of the temporary-folder tests. */
