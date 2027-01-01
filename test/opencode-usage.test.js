/* eslint-disable security/detect-non-literal-fs-filename -- Paths are in a temporary folder. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const HELPER = path.join(
  import.meta.dirname,
  '../mods/sandglass/opencode-usage.js',
);
// Answers only the made-up key, without the network.
const FETCH = `globalThis.fetch = async (url, { headers }) =>
  headers.Authorization === 'Bearer made-up'
    ? Response.json({ usage: { weekly: { percent: 30 } } })
    : new Response('', { status: 401 });`;

// Windows can't lock a file in a WSL distribution; here someone else holds it.
test("a WSL home's database is read without locking it", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sandglass-opencode-'));
  const home = path.join(dir, 'a #home 100%');
  const data = path.join(home, '.local', 'share', 'opencode');
  const stub = path.join(dir, 'fetch.mjs');
  mkdirSync(data, { recursive: true });
  writeFileSync(stub, FETCH);
  const db = new DatabaseSync(path.join(data, 'opencode.db'));
  try {
    db.exec(
      'create table credential (integration_id, value, active, time_updated)',
    );
    db.prepare('insert into credential values (?, ?, 1, 1)').run(
      'opencode-go',
      JSON.stringify({ key: 'made-up', type: 'api' }),
    );
    db.exec('begin exclusive');
    const { status, stdout } = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(stub).href, HELPER, '--home', home],
      { encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(status, 0);
    assert.deepEqual(JSON.parse(stdout), {
      usage: { weekly: { percent: 30 } },
    });
  } finally {
    db.close();
    rmSync(dir, { force: true, recursive: true });
  }
});
