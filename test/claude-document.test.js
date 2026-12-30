import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { CLAUDE_URL, claudeLogin, claudeUsage } from './claude-fixtures.js';
import { fakeHost, json } from './fake-host.js';

const HELPER = path.join(
  import.meta.dirname,
  '../mods/sandglass/claude-document.js',
);

const print = (file) =>
  spawnSync(process.execPath, [HELPER, '--home', os.homedir(), file], {
    encoding: 'utf8',
    timeout: 30_000,
  });

test('claude-document prints only the account and the cached usage', () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'claude-document-'));
  const file = path.join(folder, '.claude.json');
  const cachedUsageUtilization = { fetchedAtMs: 1 };
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A file in a fresh temporary folder.
    writeFileSync(
      file,
      JSON.stringify({
        cachedUsageUtilization,
        history: 'x'.repeat(1_100_000),
        oauthAccount: { emailAddress: 'me@example.com', secret: 'hidden' },
      }),
    );
    assert.deepEqual(JSON.parse(print(file).stdout), {
      cachedUsageUtilization,
      oauthAccount: { emailAddress: 'me@example.com' },
    });
    assert.deepEqual(
      JSON.parse(print(path.join(folder, 'missing')).stdout),
      {},
    );
    // Caught mid-write: a failure, not an empty file.
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- The same file.
    writeFileSync(file, '{"oauthAccount":');
    assert.equal(print(file).status, 1);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});

test('an account comes from the helper when Herdr cannot read the file', async () => {
  const host = fakeHost({
    commands: {
      node: (args) =>
        args[0].endsWith('claude-document.js')
          ? {
              code: 0,
              stdout: '{"oauthAccount":{"emailAddress":"me@example.com"}}',
            }
          : { code: 2, stdout: '' },
    },
    files: claudeLogin(),
    replies: { [CLAUDE_URL]: json(200, claudeUsage) },
  });
  const [card] = await createCollectors(host).collectClaude();
  assert.equal(card.account, 'me@example.com');
});
