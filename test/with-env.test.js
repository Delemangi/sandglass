import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

const SCRIPT = path.join(import.meta.dirname, '../mods/sandglass/with-env.ps1');
const PRINT =
  'console.log(JSON.stringify([process.env.CLAUDE_CONFIG_DIR, process.env.PSExecutionPolicyPreference ?? null, process.argv.slice(1)])); process.exit(3)';

test(
  'with-env.ps1 sets the variable and passes the arguments on unchanged',
  { skip: process.platform !== 'win32' },
  () => {
    const args = ['Say "hi" first', '"b c"', '', 'a b\\', 'a&b', 'x'];
    const result = spawnSync(
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- Found as Herdr finds it.
      'powershell',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        SCRIPT,
        'CLAUDE_CONFIG_DIR=C:/a b/.claude-2',
        'node',
        '-e',
        PRINT,
        '--',
        ...args,
      ],
      { encoding: 'utf8', timeout: 30_000 },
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
