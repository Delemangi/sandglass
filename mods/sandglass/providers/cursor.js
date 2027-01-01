import { isAuthError } from '../context.js';
import { parseJsonReply, prettyPlan } from '../parse/common.js';
import { parseCursor } from '../parse/cursor.js';
import { POWERSHELL_ARGS, uniqueLogins, USER_AGENT } from './shared.js';

export const provider = {
  icon: 'icons/cursor.svg',
  id: 'cursor',
  name: 'Cursor',
  program: 'cursor',
  tint: true,
  usageUrl: 'https://cursor.com/dashboard',
};

const DASHBOARD = 'https://api2.cursor.sh/aiserver.v1.DashboardService';
const USAGE_URL = `${DASHBOARD}/GetCurrentPeriodUsage`;
const PLAN_URL = `${DASHBOARD}/GetPlanInfo`;
// The plan rarely changes; it is looked up every few hours.
const PLAN_TTL_MS = 6 * 60 * 60 * 1_000;
// A lookup that gave no plan is tried again after this long.
const PLAN_RETRY_MS = 30 * 60 * 1_000;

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
  const { refused, text } = await ctx.readStore([
    '/usr/bin/security',
    [
      'find-generic-password',
      '-s',
      KEYCHAIN_SERVICE,
      '-a',
      STORE_ACCOUNT,
      '-w',
    ],
  ]);
  return { refused, source: 'keychain', token: text };
};

const secretServiceLogin = async (ctx) => {
  const { refused, text } = await ctx.readStore([
    'secret-tool',
    ['lookup', 'service', SECRET_SERVICE, 'account', STORE_ACCOUNT],
  ]);
  const token = text ? parseJsonReply(text)?.accessToken : '';
  return { refused, source: 'secret-service', token: String(token ?? '') };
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

// `lookUp.load` gives the plan's name, or '' when Cursor gave none; it runs
// only when there is usage to show. The answer is kept per login and
// account, a missing one for a shorter time.
const report = async (ctx, body, lookUp) => {
  const parsed = parseCursor(body);
  if (parsed.windows.length === 0) {
    return ctx.noPlan(provider, 'No Cursor limits reported');
  }
  if (parsed.plan) return ctx.report(provider, parsed);
  const key = `cursor-plan:${lookUp.source}:${(await cursorAccount(ctx)) ?? ''}`;
  const name = await ctx.remember(
    key,
    (value) => (value ? PLAN_TTL_MS : PLAN_RETRY_MS),
    lookUp.load,
  );
  return ctx.report(provider, { ...parsed, plan: prettyPlan(name) });
};

const headers = (token) => ({
  Accept: 'application/json',
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  'User-Agent': USER_AGENT,
});

const post = (ctx, url, token) =>
  ctx.getJson(url, headers(token), { body: '{}', method: 'POST' });

// The plan's name from the same login; a failure only leaves the badge out.
const planWith = (ctx, { source, token }) => ({
  load: async () => {
    try {
      const body = await post(ctx, PLAN_URL, token);
      return String(body?.planInfo?.planName ?? '');
    } catch {
      return '';
    }
  },
  source,
});

const runHelper = async (ctx, ask) => {
  const result = await ctx.run(
    'powershell',
    [...POWERSHELL_ARGS, ctx.helper('cursor-usage.ps1'), ask],
    { timeout: 30_000 },
  );
  return result?.code === 0 ? parseJsonReply(result.stdout) : null;
};

const dpapiPlan = (ctx) => ({
  load: async () => {
    const reply = await runHelper(ctx, 'plan');
    return reply?.status >= 200 && reply.status < 300
      ? String(reply.plan ?? '')
      : '';
  },
  source: 'dpapi',
});

const failure = (ctx, error) =>
  error?.status === 404
    ? ctx.noPlan(provider, 'No Cursor plan found')
    : ctx.failed(provider, error, 'Sign in to Cursor');

// Windows: cursor-usage.ps1 decrypts the CLI's login and asks for the usage
// itself, so the token stays in that process.
const collectFromDpapi = async (ctx) => {
  const reply = await runHelper(ctx, 'usage');
  if (reply?.error === NO_LOGIN) {
    return ctx.unavailable(provider, 'Sign in to Cursor');
  }
  if (!reply || reply.error) {
    return ctx.unclear(
      provider,
      `Usage unavailable (${reply?.error ?? 'helper failed'})`,
    );
  }
  if (reply.status >= 200 && reply.status < 300 && reply.usage) {
    return report(ctx, reply.usage, dpapiPlan(ctx));
  }
  return failure(ctx, { status: reply.status });
};

// The first login Cursor accepts gives the usage; otherwise the last error.
const askUsage = async (ctx, logins) => {
  let error = null;
  for (const { source, token } of logins) {
    try {
      const body = await post(ctx, USAGE_URL, token);
      ctx.worked(provider.id, source);
      return { body, source, token };
    } catch (error_) {
      error = error_;
      if (!isAuthError(error_)) break;
    }
  }
  return { error };
};

const answer = (ctx, asked) =>
  asked.body
    ? report(ctx, asked.body, planWith(ctx, asked))
    : failure(ctx, asked.error);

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
  // Signing in again wouldn't help while the store keeps the login back.
  if (stored?.refused) return ctx.storeRefused(provider);
  if (!stored?.token) {
    if (last) return failure(ctx, last);
    // The CLI had a login, but the store no longer holds it.
    return moved ? ctx.unavailable(provider, 'Sign in to Cursor') : null;
  }
  return answer(ctx, await askUsage(ctx, [stored]));
};

const collectCursor = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const { logins, moved } = await fileLogins(ctx);
  if (logins.length === 0) return collectWithCliLogin(ctx, moved, null);
  const asked = await askUsage(ctx, ctx.tryOrder(provider.id, logins));
  return asked.body || !isAuthError(asked.error)
    ? answer(ctx, asked)
    : collectWithCliLogin(ctx, moved, asked.error);
};

export const collect = async (ctx) => {
  const card = await collectCursor(ctx);
  return card ? { ...card, account: await cursorAccount(ctx) } : null;
};
