// Copies the mod into Herdr's mods folder ($HERDR_APP_HOME, or
// ~/.config/herdr-app), replacing the installed copy's shipped files. An
// install under the mod's old name is moved over, layouts included.
/* eslint-disable security/detect-non-literal-fs-filename -- Paths are this repo and the Herdr app folder. */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NAME = 'sandglass';
const OLD_NAME = 'agent-usage';
const OLD_MOD_BLOCK = /(?<key>"mod"\s*:\s*)"agent-usage"/gu;
const SOURCE = path.join(import.meta.dirname, '..', 'mods', NAME);
const SKIPPED = new Set(['.error', 'gpui-kit.d.ts', 'jsconfig.json']);

const appHome =
  process.env.HERDR_APP_HOME || path.join(os.homedir(), '.config', 'herdr-app');
const target = path.join(appHome, 'mods', NAME);

// Layouts first, so Herdr sees the new folder already placed and does not dock
// a second panel.
const migrateOldInstall = () => {
  const oldTarget = path.join(appHome, 'mods', OLD_NAME);
  if (!existsSync(oldTarget)) return;
  const layouts = path.join(appHome, 'layouts');
  const files = existsSync(layouts)
    ? readdirSync(layouts).filter((name) => name.endsWith('.json'))
    : [];
  for (const name of files) {
    const file = path.join(layouts, name);
    const text = readFileSync(file, 'utf8');
    const updated = text.replaceAll(
      OLD_MOD_BLOCK,
      (_match, key) => `${key}"${NAME}"`,
    );
    if (updated === text) continue;
    writeFileSync(file, updated);
    process.stdout.write(`Updated layout ${file}\n`);
  }
  rmSync(oldTarget, { force: true, recursive: true });
  process.stdout.write(`Removed ${oldTarget}\n`);
};

migrateOldInstall();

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
