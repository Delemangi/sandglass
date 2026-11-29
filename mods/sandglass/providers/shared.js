import { isAuthError } from '../context.js';

export const USER_AGENT = 'herdr-sandglass/1';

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
