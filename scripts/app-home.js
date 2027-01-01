// Where Herdr keeps its mods: $HERDR_APP_HOME, or ~/.config/herdr-app. Herdr on
// Windows can work in a WSL distribution (its WSL mode); its terminals are
// then Linux, but its folder stays in the Windows home folder.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Herdr writes this file into its folder, so a folder with it is in use.
const MARKER = 'herdr.d.ts';
const WSL_KERNEL = /microsoft/iu;
const CMD = ['cmd.exe', '/mnt/c/Windows/System32/cmd.exe'];

const inHome = (home) => path.join(home, '.config', 'herdr-app');

const run = (command, args) => {
  try {
    return execFileSync(command, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15_000,
    });
  } catch {
    return null;
  }
};

const wslPath = (flag, file) =>
  run('wslpath', [flag, file])?.toString('utf8').trim() || null;

// The Windows home folder as this distribution sees it, or null. `/u` has cmd
// answer in UTF-16, so a name outside its code page survives, and `set` prints
// one with an "&" whole.
const PROFILE = /^userprofile=(?<home>.+)$/imu;
const windowsHome = () => {
  for (const command of CMD) {
    const answer = run(command, ['/d', '/u', '/c', 'set USERPROFILE']);
    const home = PROFILE.exec(
      answer?.toString('utf16le') ?? '',
    )?.groups.home.trim();
    if (home) return wslPath('-u', home);
  }
  return null;
};

// The distribution Herdr in `appHome` works in (its `wsl` setting), or null.
const guestOf = (appHome) => {
  try {
    const file = path.join(appHome, 'settings.json');
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- A fixed file in Herdr's folder.
    return JSON.parse(readFileSync(file, 'utf8')).wsl ?? null;
  } catch {
    return null;
  }
};

const WINDOWS_PATH = /^[a-z]:/iu;
const isOnWindows = (folder) => WINDOWS_PATH.test(wslPath('-w', folder) ?? '');

const machine = {
  env: process.env,
  exists: existsSync,
  guestOf,
  home: os.homedir(),
  isOnWindows,
  platform: process.platform,
  release: os.release(),
  windowsHome,
};

// `{ appHome, platform }`, `platform` being the one Herdr's window is on. In WSL
// the Windows folder is taken when Herdr there works in this distribution, or
// when no Herdr uses the one here.
export const findAppHome = ({
  env,
  exists,
  guestOf: askGuest,
  home,
  isOnWindows: askPlace,
  platform,
  release,
  windowsHome: askWindows,
} = machine) => {
  const isWsl = platform === 'linux' && WSL_KERNEL.test(release);
  const given = env.HERDR_APP_HOME;
  if (given) {
    const isThere = isWsl && askPlace(given);
    return { appHome: given, platform: isThere ? 'win32' : platform };
  }
  const own = { appHome: inHome(home), platform };
  const windows = isWsl ? askWindows() : null;
  if (!windows) return own;
  const appHome = inHome(windows);
  const isUsed = exists(path.join(appHome, MARKER));
  const worksHere =
    Boolean(env.WSL_DISTRO_NAME) && askGuest(appHome) === env.WSL_DISTRO_NAME;
  return isUsed && (worksHere || !exists(path.join(own.appHome, MARKER)))
    ? { appHome, platform: 'win32' }
    : own;
};

// How to check the installed copy. From WSL it is Windows' herdr-app that loads
// it, by the folder's Windows name.
export const checkHint = (target, platform) =>
  platform === process.platform
    ? `Run: herdr-app check "${target}"`
    : `Run in a Windows terminal: herdr-app check "${wslPath('-w', target) ?? target}"`;
