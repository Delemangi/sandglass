/* eslint-disable security/detect-non-literal-fs-filename -- Paths are this repo and a temporary folder. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

const NAME = 'sandglass';
const ROOT = path.join(import.meta.dirname, '..');
const LINKED = /is a link to this repo/u;

// A copy of this repo's mod and scripts, and an empty Herdr folder.
const place = { app: '', repo: '', source: '', target: '' };
beforeEach(() => {
  const dir = mkdtempSync(path.join(os.tmpdir(), `${NAME}-install-`));
  place.app = path.join(dir, 'app');
  place.repo = path.join(dir, 'repo');
  place.source = path.join(place.repo, 'mods', NAME);
  place.target = path.join(place.app, 'mods', NAME);
  mkdirSync(path.dirname(place.target), { recursive: true });
  for (const entry of ['mods', 'scripts', 'package.json']) {
    cpSync(path.join(ROOT, entry), path.join(place.repo, entry), {
      recursive: true,
    });
  }
});
afterEach(() => {
  rmSync(path.dirname(place.app), { force: true, recursive: true });
});

const install = () =>
  spawnSync(
    process.execPath,
    [path.join(place.repo, 'scripts', 'install.js'), '--no-keys'],
    {
      encoding: 'utf8',
      env: { ...process.env, HERDR_APP_HOME: place.app },
      timeout: 60_000,
    },
  );

test('installing copies the mod', () => {
  assert.equal(install().status, 0);
  assert.ok(existsSync(path.join(place.target, 'main.js')));
});

test('a folder linked to the repo loses nothing', () => {
  symlinkSync(place.source, place.target, 'junction');
  const before = readdirSync(place.source);
  const { status, stdout } = install();
  assert.equal(status, 0);
  assert.match(stdout, LINKED);
  assert.deepEqual(readdirSync(place.source), before);
});
