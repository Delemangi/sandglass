// Copies the mod into Herdr's mods folder ($HERDR_APP_HOME, or
// ~/.config/herdr-app), replacing the installed copy's shipped files, and
// offers to bind a key that shows and hides the panel.
//   --keys     add the key without asking
//   --no-keys  never touch keys.json
/* eslint-disable security/detect-non-literal-fs-filename -- Paths are this repo and the Herdr app folder. */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';

import { toggleKey, withToggleKey } from './keys.js';

const NAME = 'sandglass';
const SOURCE = path.join(import.meta.dirname, '..', 'mods', NAME);
const SKIPPED = new Set(['.error', 'gpui-kit.d.ts', 'jsconfig.json']);

const appHome =
  process.env.HERDR_APP_HOME || path.join(os.homedir(), '.config', 'herdr-app');
const target = path.join(appHome, 'mods', NAME);

const copyMod = () => {
  const shipped = readdirSync(SOURCE).filter((entry) => !SKIPPED.has(entry));

  mkdirSync(target, { recursive: true });
  // The installed copy mirrors the mod: files it no longer ships are removed.
  for (const entry of readdirSync(target)) {
    if (!SKIPPED.has(entry) && !shipped.includes(entry)) {
      rmSync(path.join(target, entry), { force: true, recursive: true });
    }
  }
  for (const entry of shipped) {
    const to = path.join(target, entry);
    rmSync(to, { force: true, recursive: true });
    cpSync(path.join(SOURCE, entry), to, { recursive: true });
  }

  process.stdout.write(
    `Installed to ${target}\nRun: herdr-app check "${target}"\n`,
  );
};

// Replacing a linked folder's files would delete this repo's own.
if (existsSync(target) && realpathSync(target) === realpathSync(SOURCE)) {
  process.stdout.write(`${target} is a link to this repo: nothing to copy\n`);
} else {
  copyMod();
}

// The toggle key. Herdr stops adding its new default shortcuts to a keys.json
// once it has been edited, so this asks first.
const KEY = toggleKey(process.platform);
const YES = /^y(?:es)?$/iu;
const keysFile = path.join(appHome, 'keys.json');

const askToAdd = async () => {
  if (process.argv.includes('--no-keys')) return false;
  if (process.argv.includes('--keys')) return true;
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await prompt.question(
    `Bind ${KEY} to show and hide the panel? This edits keys.json, after which ` +
      'Herdr no longer adds its own new default shortcuts to it. [y/N] ',
  );
  prompt.close();
  return YES.test(answer.trim());
};

const addKey = () => {
  const text = existsSync(keysFile) ? readFileSync(keysFile, 'utf8') : null;
  const result = withToggleKey(text, KEY);
  if (result.status === 'added') {
    // Written beside it, then moved over it, so a failed write can't cut the
    // user's keys short.
    const temporary = `${keysFile}.sandglass-tmp`;
    writeFileSync(temporary, result.text);
    renameSync(temporary, keysFile);
    return `Bound ${KEY} to "Toggle Sandglass" in ${keysFile}.`;
  }
  if (result.status === 'present') return 'The toggle key is already bound.';
  if (result.status === 'blocked') {
    return `The toggle is bound to ctrl-shift-u, which IBus takes for typing Unicode characters; change it to ${KEY} in ${keysFile}.`;
  }
  if (result.status === 'missing') {
    return `No keys.json yet: start Herdr once so it writes its defaults, then run this again to bind ${KEY}.`;
  }
  if (result.status === 'taken') {
    return `${KEY} is already bound in keys.json; bind "layout.toggle" with id "sandglass" to another key.`;
  }
  return 'keys.json could not be read as JSON; add the key by hand (see the mod README).';
};

const keyResult = (await askToAdd())
  ? addKey()
  : `Toggle key not added: run "Toggle Sandglass" from the palette, or bind ${KEY} (see the mod README).`;
process.stdout.write(`${keyResult}\n`);
