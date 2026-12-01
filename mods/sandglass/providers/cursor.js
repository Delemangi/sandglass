import { isAuthError } from '../context.js';
import { parseCursor, parseJsonReply } from '../parse.js';
import { uniqueLogins, USER_AGENT } from './shared.js';

export const provider = {
  icon: 'icons/cursor.svg',
  id: 'cursor',
  name: 'Cursor',
  program: 'cursor',
  tint: true,
  usageUrl: 'https://cursor.com/dashboard',
};

const USAGE_URL =
  'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage';

// The Cursor CLI's names for its login in the OS secret store.
const KEYCHAIN_SERVICE = 'cursor-access-token';
const SECRET_SERVICE = 'cursor-credentials';
const STORE_ACCOUNT = 'cursor-user';

// What auth.json holds once the CLI has moved the login to the secret store.
const IN_SECRET_STORE = 'os-secret-store';

const loginFiles = (ctx) => [
  ctx.inHome('AppData/Roaming/Cursor/auth.json'),
  ctx.inHome('.config/Cursor/auth.json'),
  ctx.inHome('.config/cursor/auth.json'),
  ctx.inHome('Library/Application Support/Cursor/auth.json'),
  ctx.inHome('.cursor/auth.json'),
];

const keychainLogin = async (ctx) => {
  const result = await ctx.run(
    '/usr/bin/security',
    [
      'find-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      STORE_ACCOUNT,
      '-w',
    ],
    { timeout: 10_000 },
  );
  const token = result?.code === 0 ? String(result.stdout).trim() : '';
  return token ? { source: 'keychain', token } : null;
};

const secretServiceLogin = async (ctx) => {
  const result = await ctx.run(
    'secret-tool',
    ['lookup', 'service', SECRET_SERVICE, 'account', STORE_ACCOUNT],
    { timeout: 10_000 },
  );
  const token =
    result?.code === 0 ? parseJsonReply(result.stdout)?.accessToken : null;
  return token ? { source: 'secret-service', token: String(token) } : null;
};

const cursorLogins = async (ctx) => {
  const files = loginFiles(ctx);
  const auths = await Promise.all(files.map((file) => ctx.readJson(file)));
  const logins = [];
  for (const [index, auth] of auths.entries()) {
    const token = auth?.accessToken ?? auth?.access_token;
    if (token) logins.push({ source: files[index], token: String(token) });
  }
  // The CLI keeps its login in the macOS Keychain, and on Linux in the
  // Secret Service when it moved it there. On Windows the login is
  // encrypted for the user; see collectFromDpapi.
  const platform = ctx.platform();
  const moved = auths.some((auth) => auth?.storedIn === IN_SECRET_STORE);
  let stored = null;
  if (platform === 'macos') stored = await keychainLogin(ctx);
  else if (platform === 'linux' && moved)
    stored = await secretServiceLogin(ctx);
  if (stored) logins.push(stored);
  return { logins: uniqueLogins(logins), moved };
};

const report = (ctx, body) => {
  const parsed = parseCursor(body);
  return parsed.windows.length === 0
    ? ctx.unavailable(provider, 'No Cursor limits reported')
    : ctx.report(provider, parsed);
};

const failure = (ctx, error) =>
  error?.status === 404
    ? ctx.unavailable(provider, 'No Cursor plan found')
    : ctx.failed(provider, error, 'Sign in to Cursor');

// Windows: cursor-usage.ps1 decrypts the CLI's login and asks for the usage
// itself, so the token stays in that process.
const collectFromDpapi = async (ctx) => {
  const result = await ctx.run(
    'powershell',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      ctx.helper('cursor-usage.ps1'),
    ],
    { timeout: 30_000 },
  );
  const reply = result?.code === 0 ? parseJsonReply(result.stdout) : null;
  if (!reply || reply.error) return null;
  if (reply.status >= 200 && reply.status < 300) {
    return reply.usage ? report(ctx, reply.usage) : null;
  }
  return failure(ctx, { status: reply.status });
};

const collectCursor = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const found = await cursorLogins(ctx);
  const logins = ctx.tryOrder(provider.id, found.logins);
  if (logins.length === 0) {
    return found.moved && ctx.isWindows() ? collectFromDpapi(ctx) : null;
  }

  let last = null;
  for (const { source, token } of logins) {
    try {
      const body = await ctx.getJson(
        USAGE_URL,
        {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
        },
        { body: '{}', method: 'POST' },
      );
      ctx.worked(provider.id, source);
      return report(ctx, body);
    } catch (error) {
      last = error;
      if (!isAuthError(error)) break;
    }
  }
  return failure(ctx, last);
};

export const collect = collectCursor;
