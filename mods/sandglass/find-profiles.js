// Lists the folders in the home folder named like a CLI's config folder
// (`.claude`, `.claude-2`, `.claude-work`) that hold one of the given files
// (its login file, or on macOS Claude Code's `.claude.json`, as the login is
// in Keychain). Herdr mods cannot list folders, so the panel asks this
// helper. Prints only folder names.
// `--home` looks in another home folder (a WSL distribution's).
// Usage: node find-profiles.js [--home <folder>] <prefix> <file> [<file>...]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const homeArg = argv[0] === '--home' ? argv.splice(0, 2)[1] : null;
const [prefix = '.claude', ...given] = argv;
const markers = given.length > 0 ? given : ['.credentials.json'];
const home = homeArg || os.homedir();

const isProfile = (entry) =>
  // A link to a folder counts too; the login file inside is what is checked.
  (entry.isDirectory() || entry.isSymbolicLink()) &&
  (entry.name === prefix || entry.name.startsWith(`${prefix}-`)) &&
  markers.some((marker) =>
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A file inside the home folder.
    fs.existsSync(path.join(home, entry.name, marker)),
  );

const realFolder = (entry) =>
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- A folder in the home folder.
  fs.realpathSync(path.join(home, entry.name));

// A link to another profile's folder is that profile again.
const isCopy = (entry, folders) =>
  entry.isSymbolicLink() && folders.includes(realFolder(entry));

let profiles = [];
try {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- The home folder.
  const found = fs
    .readdirSync(home, { withFileTypes: true })
    .filter((entry) => isProfile(entry));
  const folders = found
    .filter((entry) => entry.isDirectory())
    .map((entry) => realFolder(entry));
  profiles = found
    .filter((entry) => !isCopy(entry, folders))
    .map((entry) => entry.name)
    .toSorted();
} catch {
  // An unreadable home folder means no profiles found.
}

process.stdout.write(`${JSON.stringify({ profiles })}\n`);
