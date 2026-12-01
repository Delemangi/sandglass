// Windows only: runs a program with the given environment variables, which
// Herdr's exec can't set, and a hidden console that its children share.
// Usage: run-hidden.js [--env NAME=value]... <program> [args...]
// Exits 127 when the program cannot start.
import { spawn } from 'node:child_process';

const NOT_STARTED = 127;

const argv = process.argv.slice(2);
const env = { ...process.env };
while (argv[0] === '--env' && argv[1]?.includes('=')) {
  const [name, ...value] = argv[1].split('=');
  env[name] = value.join('=');
  argv.splice(0, 2);
}
const [command, ...args] = argv;

const child = spawn(command, args, {
  env,
  stdio: ['ignore', 'inherit', 'inherit'],
  windowsHide: true,
});

child.on('error', () => {
  process.exitCode = NOT_STARTED;
});

child.on('exit', (code) => {
  // A null code means the program was killed.
  process.exitCode = code === null ? 1 : code;
});
