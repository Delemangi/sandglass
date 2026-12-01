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
// The Windows file the CLI keeps its encrypted login in.
const DPAPI_FILE = 'AppData/Roaming/Cursor/auth.dpapi';
// cursor-usage.ps1's reply when there is no login to read.
const NO_LOGIN = 'no Cursor login';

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

const fileLogins = async (ctx) => {
  const files = loginFiles(ctx);
  const auths = await Promise.all(files.map((file) => ctx.readJson(file)));
  const logins = [];
  for (const [index, auth] of auths.entries()) {
    const token = auth?.accessToken ?? auth?.access_token;
    if (token) logins.push({ source: files[index], token: String(token) });
  }
  const moved = auths.some((auth) => auth?.storedIn === IN_SECRET_STORE);
  return { logins: uniqueLogins(logins), moved };
};

// The CLI keeps its login in the macOS Keychain, and on Linux in the Secret
// Service when it moved it there. On Windows it is encrypted for the user;
// see collectFromDpapi.
const storedLogin = (ctx, moved) => {
  const platform = ctx.platform();
  if (platform === 'macos') return keychainLogin(ctx);
  if (platform === 'linux' && moved) return secretServiceLogin(ctx);
  return null;
};

const report = (ctx, body) => {
  const parsed = parseCursor(body);
  return parsed.windows.length === 0
    ? ctx.unavailable(provider, 'No Cursor limits reported')
    : ctx.report(provider, parsed);
};

// Who the Cursor CLI is signed in as; ~/.cursor/cli-config.json holds no
// token.
const cursorAccount = async (ctx) => {
  const config = await ctx.readJson(ctx.inHome('.cursor/cli-config.json'));
  const { displayName, email } = config?.authInfo ?? {};
  if (typeof email === 'string' && email.trim()) return email.trim();
  return typeof displayName === 'string' && displayName.trim()
    ? displayName.trim()
    : null;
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
  if (reply?.error === NO_LOGIN) {
    return ctx.unavailable(provider, 'Sign in to Cursor');
  }
  if (!reply || reply.error) {
    return ctx.unavailable(
      provider,
      `Usage unavailable (${reply?.error ?? 'helper failed'})`,
    );
  }
  if (reply.status >= 200 && reply.status < 300 && reply.usage) {
    return report(ctx, reply.usage);
  }
  return failure(ctx, { status: reply.status });
};

// The first login Cursor accepts gives the usage; otherwise the last error.
const askUsage = async (ctx, logins) => {
  let error = null;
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
      return { body };
    } catch (error_) {
      error = error_;
      if (!isAuthError(error_)) break;
    }
  }
  return { error };
};

// No login file, or every one was rejected (an old file can outlive the CLI
// moving its login): ask with the CLI's own login. `last` is the file
// logins' error.
const collectWithCliLogin = async (ctx, moved, last) => {
  if (ctx.isWindows()) {
    const sealed = moved || Boolean(await ctx.readText(ctx.inHome(DPAPI_FILE)));
    if (sealed) return collectFromDpapi(ctx);
    return last ? failure(ctx, last) : null;
  }
  const stored = await storedLogin(ctx, moved);
  if (!stored) return last ? failure(ctx, last) : null;
  const asked = await askUsage(ctx, [stored]);
  return asked.body ? report(ctx, asked.body) : failure(ctx, asked.error);
};

const collectCursor = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const { logins, moved } = await fileLogins(ctx);
  if (logins.length === 0) return collectWithCliLogin(ctx, moved, null);
  const asked = await askUsage(ctx, ctx.tryOrder(provider.id, logins));
  if (asked.body) return report(ctx, asked.body);
  return isAuthError(asked.error)
    ? collectWithCliLogin(ctx, moved, asked.error)
    : failure(ctx, asked.error);
};

export const collect = async (ctx) => {
  const card = await collectCursor(ctx);
  return card ? { ...card, account: await cursorAccount(ctx) } : null;
};
