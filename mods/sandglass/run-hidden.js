// Windows only: runs a program with the given environment variables, which
// Herdr's exec can't set, and a hidden console that its children share.
// Usage: run-hidden.js [--env NAME=value]... [--timeout ms] <program> [args...]
// Exits 127 when the program cannot start, and 124 when it outlives the
// timeout; the program and everything it started are then ended.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

const NOT_STARTED = 127;
const TIMED_OUT = 124;

const argv = process.argv.slice(2);
const env = { ...process.env };
let timeoutMs = 0;
for (;;) {
  if (argv[0] === '--env' && argv[1]?.includes('=')) {
    const [name, ...value] = argv[1].split('=');
    env[name] = value.join('=');
  } else if (argv[0] === '--timeout' && Number(argv[1]) > 0) {
    timeoutMs = Number(argv[1]);
  } else {
    break;
  }
  argv.splice(0, 2);
}
const [command, ...args] = argv;

// Ends the program with everything it started (agy's MCP servers), which
// killing the program alone would leave running on Windows.
const endTree = (child) => {
  if (process.platform === 'win32') {
    const taskkill = path.join(
      process.env.SystemRoot ?? String.raw`C:\Windows`,
      'System32',
      'taskkill.exe',
    );
    spawnSync(taskkill, ['/pid', String(child.pid), '/t', '/f'], {
      stdio: 'ignore',
      timeout: 10_000,
      windowsHide: true,
    });
  } else {
    child.kill('SIGKILL');
  }
};

const run = () => {
  let child;
  try {
    child = spawn(command, args, {
      env,
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true,
    });
  } catch {
    // Such as a .cmd file, which Node won't start without a shell.
    process.exitCode = NOT_STARTED;
    return;
  }

  let timedOut = false;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          endTree(child);
        }, timeoutMs)
      : null;

  child.on('error', () => {
    clearTimeout(timer);
    process.exitCode = NOT_STARTED;
  });

  child.on('exit', (code) => {
    clearTimeout(timer);
    if (timedOut) process.exitCode = TIMED_OUT;
    // A null code means the program was killed.
    else process.exitCode = code === null ? 1 : code;
  });
};

if (command) run();
else process.exitCode = NOT_STARTED;
