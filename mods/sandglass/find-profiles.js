// Lists the folders in the home folder named like a CLI's config folder
// (`.claude`, `.claude-2`, `.claude-work`) that hold its login file. Herdr mods
// cannot list folders, so the panel asks this helper. Prints only folder names.
// Usage: node find-profiles.js <prefix> <login file>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [prefix = '.claude', loginFile = '.credentials.json'] =
  process.argv.slice(2);
const home = os.homedir();

const isProfile = (entry) =>
  entry.isDirectory() &&
  (entry.name === prefix || entry.name.startsWith(`${prefix}-`)) &&
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- A login file inside the home folder.
  fs.existsSync(path.join(home, entry.name, loginFile));

let profiles = [];
try {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- The home folder.
  profiles = fs
    .readdirSync(home, { withFileTypes: true })
    .filter((entry) => isProfile(entry))
    .map((entry) => entry.name)
    .toSorted();
} catch {
  // An unreadable home folder means no profiles found.
}

process.stdout.write(`${JSON.stringify({ profiles })}\n`);
