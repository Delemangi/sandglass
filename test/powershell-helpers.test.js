import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';

const MOD_DIR = path.join(import.meta.dirname, '../mods/sandglass');

// A helper's reply under Windows PowerShell 5.1, as Herdr runs it.
const replyOf = (script, { args = [], env = {} } = {}) => {
  const result = spawnSync(
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- Found as Herdr finds it.
    'powershell',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(MOD_DIR, script),
      ...args,
    ],
    { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

// Without a login, so nothing is asked of a provider.
describe(
  'the PowerShell helpers without a login',
  { skip: process.platform !== 'win32' },
  () => {
    test('copilot-usage.ps1 answers for each account', () => {
      const logins = ['sandglass-nobody', 'sandglass-no-one'];
      const { accounts } = replyOf('copilot-usage.ps1', {
        args: logins.map(
          (login) => `https://github.com|${login}|0123456789abcdef`,
        ),
      });
      assert.deepEqual(
        accounts,
        logins.map((login) => ({ login, status: 0, usage: null })),
      );
    });

    test('cursor-usage.ps1 says there is no login', () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'cursor-usage-'));
      try {
        for (const ask of ['usage', 'plan']) {
          const reply = replyOf('cursor-usage.ps1', {
            args: [ask],
            env: { APPDATA: dir },
          });
          assert.deepEqual(reply, { error: 'no Cursor login' });
        }
      } finally {
        rmSync(dir, { force: true, recursive: true });
      }
    });

    test('cursor-usage.ps1 tells a failed connection from an answer', () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'cursor-usage-'));
      try {
        // A made-up login; the proxy is a closed port, so nothing is sent.
        const seal = [
          'Add-Type -AssemblyName System.Security',
          `$b = [Text.Encoding]::UTF8.GetBytes('{"accessToken":"made-up"}')`,
          `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser'))`,
        ].join('; ');
        const sealed = spawnSync(
          // eslint-disable-next-line sonarjs/no-os-command-from-path -- Found as Herdr finds it.
          'powershell',
          ['-NoProfile', '-Command', seal],
          { encoding: 'utf8', timeout: 60_000 },
        ).stdout.trim();
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- In this test's own folder.
        mkdirSync(path.join(dir, 'Cursor'));
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- In this test's own folder.
        writeFileSync(
          path.join(dir, 'Cursor', 'auth.dpapi'),
          JSON.stringify({ dpapi: sealed }),
        );
        const env = { APPDATA: dir, HTTPS_PROXY: 'http://127.0.0.1:9' };
        assert.deepEqual(
          replyOf('cursor-usage.ps1', { args: ['usage'], env }),
          {
            status: 0,
            usage: null,
          },
        );
      } finally {
        rmSync(dir, { force: true, recursive: true });
      }
    });

    // Only in CI: it would use a developer's own login.
    test(
      'antigravity-tier.ps1 says there is no login',
      { skip: !process.env.CI },
      () => {
        assert.deepEqual(replyOf('antigravity-tier.ps1'), {
          error: 'no Antigravity login',
        });
      },
    );
  },
);
