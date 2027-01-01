import { isAuthError } from '../context.js';
import { toWindowsPath } from '../wsl.js';

export const USER_AGENT = 'herdr-sandglass/1';

// How a PowerShell helper is started: no profile, no policy prompt.
export const POWERSHELL_ARGS = [
  '-NoProfile',
  '-ExecutionPolicy',
  'Bypass',
  '-File',
];

export const isRetryableTokenError = (error) =>
  isAuthError(error) || error?.status === 404;

export const nodeCommands = (ctx) =>
  ctx.isWindows()
    ? [
        'node',
        'C:/Program Files/nodejs/node.exe',
        'C:/Program Files (x86)/nodejs/node.exe',
      ]
    : [
        'node',
        ctx.inHome('.local/bin/node'),
        '/opt/homebrew/bin/node',
        '/usr/local/bin/node',
        '/usr/bin/node',
      ];

// Windows' Node, as a distribution starts it.
const WINDOWS_NODE = ['node.exe', '/mnt/c/Program Files/nodejs/node.exe'];

// Herdr itself works in a distribution: its own Node runs the helper, and
// Windows' one does, as for any distribution, when it has none or an old one
// (which can't read OpenCode's database, and says there is no login).
const runInGuest = async (ctx, [name, ...args], options) => {
  const own = await ctx.runFirst(
    nodeCommands(ctx),
    [ctx.helper(name), ...args],
    options,
  );
  if (own?.code === 0) return own;
  const [home, ...rest] = [ctx.inHome(), ...args].map((arg) =>
    toWindowsPath(arg, ctx.guest()),
  );
  const windows = await ctx.runFirst(
    WINDOWS_NODE,
    [ctx.windowsHelper(name), '--home', home, ...rest],
    options,
  );
  return windows ?? own;
};

// Runs one of the mod's Node helpers. For a WSL distribution it runs on
// Windows with `--home` set to the distribution's home folder, so the
// distribution needs no Node of its own.
// `call` is the helper's file name, then its arguments.
export const runHelper = (ctx, [name, ...args], options = {}) => {
  if (ctx.wsl) {
    return runHelper(
      ctx.wsl.host,
      [name, '--home', ctx.wsl.home, ...args],
      options,
    );
  }
  return ctx.guest()
    ? runInGuest(ctx, [name, ...args], options)
    : ctx.runFirst(nodeCommands(ctx), [ctx.helper(name), ...args], options);
};

// run-hidden.js exits with this when the program cannot start.
const NOT_STARTED = 127;
// Herdr waits this much longer than run-hidden.js, so the helper ends a slow
// program (and what it started) itself, and a null result means no Node.
const HELPER_MARGIN_MS = 5_000;
// Collectors whose Node helper has answered at least once: a later null is a
// failed run, not a missing Node, so the program is not run directly then.
const nodeAnswered = new WeakSet();

// Like ctx.runFirst: runs the first of `commands` that starts. On Windows it
// goes through run-hidden.js, which sets the `env` variables and gives it a
// hidden console. Without Node the command runs directly, without them.
export const runHidden =
  (ctx, { env = {} } = {}) =>
  async (commands, args, options = {}) => {
    if (!ctx.isWindows()) return ctx.runFirst(commands, args, options);
    const helperArgs = Object.entries(env).flatMap(([name, value]) => [
      '--env',
      `${name}=${value}`,
    ]);
    const helperOptions = { ...options };
    if (options.timeout) {
      helperArgs.push('--timeout', String(options.timeout));
      helperOptions.timeout = options.timeout + HELPER_MARGIN_MS;
    }
    for (const command of commands) {
      const result = await ctx.runFirst(
        nodeCommands(ctx),
        [ctx.helper('run-hidden.js'), ...helperArgs, command, ...args],
        helperOptions,
      );
      if (!result) {
        return nodeAnswered.has(ctx.memoryKey)
          ? null
          : ctx.runFirst(commands, args, options);
      }
      nodeAnswered.add(ctx.memoryKey);
      if (result.code !== NOT_STARTED) return result;
    }
    return null;
  };

export const agyCommands = (ctx) =>
  ctx.isWindows()
    ? ['agy', ctx.inHome('AppData/Local/agy/bin/agy.exe')]
    : [
        'agy',
        ctx.inHome('.local/bin/agy'),
        '/opt/homebrew/bin/agy',
        '/usr/local/bin/agy',
      ];

export const ghCommands = (ctx) =>
  ctx.isWindows()
    ? ['gh', 'C:/Program Files/GitHub CLI/gh.exe']
    : [
        'gh',
        '/opt/homebrew/bin/gh',
        '/usr/local/bin/gh',
        ctx.inHome('.local/bin/gh'),
      ];

export const uniqueLogins = (logins) => {
  const seen = new Set();
  return logins.filter(({ token }) => {
    if (seen.has(token)) return false;
    seen.add(token);
    return true;
  });
};
