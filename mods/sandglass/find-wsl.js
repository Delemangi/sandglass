// Lists the user homes of the WSL distributions that are running now, so the
// panel can read the logins inside them. A stopped distribution is never
// started: `wsl.exe --list --running` doesn't start one, and only the
// running ones are looked into. Docker's and Podman's own distributions are
// skipped. Prints { homes: [{ distro, home, user }], installed }: `user` is
// whose home it is (null when /etc/passwd doesn't say), and `installed` is
// false when the PC has no distribution to read at all; never reads a login.
// Usage: node find-wsl.js
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const SKIPPED = /^(?:docker-desktop|podman-machine|podman-)/iu;
const NUL = /\0/gu;
const LINES = /\r?\n/u;

// The distributions `wsl.exe --list` names (with `--running`, the running
// ones); none when WSL is missing or has none.
const listed = (flags) => {
  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- wsl.exe is in System32.
    const text = execFileSync('wsl.exe', ['--list', ...flags, '--quiet'], {
      // Otherwise wsl.exe answers in UTF-16.
      env: { ...process.env, WSL_UTF8: '1' },
      timeout: 10_000,
      windowsHide: true,
    }).toString('utf8');
    return text
      .replaceAll(NUL, '')
      .split(LINES)
      .map((line) => line.trim())
      .filter((name) => name !== '' && !SKIPPED.test(name));
  } catch {
    // No WSL, or none of that kind.
    return [];
  }
};

const running = () => listed(['--running']);

// Each user's name by home folder, from the distribution's /etc/passwd: the
// first one's, as Fedora's "operator" also has /root.
const usersOf = (distro) => {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A running distribution's list of users.
    const text = fs.readFileSync(
      `//wsl.localhost/${distro}/etc/passwd`,
      'utf8',
    );
    const entries = text.split(LINES).map((line) => line.split(':'));
    return new Map(
      entries.toReversed().map((fields) => [fields[5], fields[0]]),
    );
  } catch {
    return new Map();
  }
};

// A folder's entries, or none when it isn't there or can't be read.
const entriesOf = (folder) => {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A running distribution's folder.
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
};

// The folders in /home, and /root, which Windows can read only where root is
// the default user.
const homesOf = (distro) => {
  const machine = `//wsl.localhost/${distro}`;
  const users = usersOf(distro);
  const folders = entriesOf(`${machine}/home`)
    .filter((entry) => entry.isDirectory())
    .map((entry) => `/home/${entry.name}`);
  if (entriesOf(`${machine}/root`).length > 0) folders.push('/root');
  return folders.map((folder) => ({
    distro,
    home: `${machine}${folder}`,
    user: users.get(folder) ?? null,
  }));
};

const onWindows = process.platform === 'win32';
const homes = onWindows ? running().flatMap(homesOf) : [];
// Asked only when none runs, so a PC with WSL pays for one call.
const installed = homes.length > 0 || (onWindows && listed([]).length > 0);
process.stdout.write(`${JSON.stringify({ homes, installed })}\n`);
