// Copies the mod into Herdr's mods folder ($HERDR_APP_HOME, or
// ~/.config/herdr-app), replacing the installed copy's shipped files.
/* eslint-disable security/detect-non-literal-fs-filename -- Paths are this repo and the Herdr app folder. */
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NAME = 'agent-usage';
const SOURCE = path.join(import.meta.dirname, '..', 'mods', NAME);
const SKIPPED = new Set(['.error', 'gpui-kit.d.ts', 'jsconfig.json']);

const appHome =
  process.env.HERDR_APP_HOME || path.join(os.homedir(), '.config', 'herdr-app');
const target = path.join(appHome, 'mods', NAME);

const shipped = readdirSync(SOURCE).filter((entry) => !SKIPPED.has(entry));

mkdirSync(target, { recursive: true });
// Files an older version shipped (renamed helpers, the old test folder) go too.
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
