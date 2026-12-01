import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

const HELPER = path.join(
  import.meta.dirname,
  '..',
  'mods',
  'sandglass',
  'run-hidden.js',
);

// Runs the helper with Node itself standing in for the program.
const runHelper = (...args) =>
  spawnSync(process.execPath, [HELPER, ...args], { encoding: 'utf8' });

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
