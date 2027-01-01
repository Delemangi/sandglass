// Where Herdr keeps its mods: $HERDR_APP_HOME, or ~/.config/herdr-app. Herdr on
// Windows can work in a WSL distribution (its WSL mode); its terminals are
// then Linux, but its folder stays in the Windows home folder.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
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
// answer in UTF-16, so a name outside its code page survives.
const windowsHome = () => {
  for (const command of CMD) {
    const answer = run(command, ['/d', '/u', '/c', 'echo %USERPROFILE%']);
    const home = answer?.toString('utf16le').trim();
    if (home) return wslPath('-u', home);
  }
  return null;
};

const machine = {
  env: process.env,
  exists: existsSync,
  home: os.homedir(),
  platform: process.platform,
  release: os.release(),
  windowsHome,
};

// `{ appHome, platform }`, `platform` being the one Herdr's window is on. In WSL
// the Windows folder is taken only when Herdr uses it and not one here.
export const findAppHome = ({
  env,
  exists,
  home,
  platform,
  release,
  windowsHome: askWindows,
} = machine) => {
  if (env.HERDR_APP_HOME) return { appHome: env.HERDR_APP_HOME, platform };
  const own = inHome(home);
  const isWsl = platform === 'linux' && WSL_KERNEL.test(release);
  if (isWsl && !exists(path.join(own, MARKER))) {
    const there = askWindows();
    const appHome = there && inHome(there);
    if (appHome && exists(path.join(appHome, MARKER))) {
      return { appHome, platform: 'win32' };
    }
  }
  return { appHome: own, platform };
};

// How to check the installed copy. From WSL it is Windows' herdr-app that loads
// it, by the folder's Windows name.
export const checkHint = (target, platform) =>
  platform === process.platform
    ? `Run: herdr-app check "${target}"`
    : `Run in a Windows terminal: herdr-app check "${wslPath('-w', target) ?? target}"`;
