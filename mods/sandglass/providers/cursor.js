import { isAuthError } from '../context.js';
import { parseCursor } from '../parse.js';
import { uniqueLogins, USER_AGENT } from './shared.js';

export const provider = {
  icon: 'icons/cursor.svg',
  id: 'cursor',
  name: 'Cursor',
  program: 'cursor',
  tint: true,
  usageUrl: 'https://cursor.com/dashboard',
};

const cursorLogins = async (ctx) => {
  const files = [
    ctx.inHome('AppData/Roaming/Cursor/auth.json'),
    ctx.inHome('.config/Cursor/auth.json'),
    ctx.inHome('.config/cursor/auth.json'),
    ctx.inHome('Library/Application Support/Cursor/auth.json'),
    ctx.inHome('.cursor/auth.json'),
  ];
  const auths = await Promise.all(files.map((file) => ctx.readJson(file)));
  const logins = [];
  for (const [index, auth] of auths.entries()) {
    const token = auth?.accessToken ?? auth?.access_token;
    if (token) logins.push({ source: files[index], token: String(token) });
  }
  return uniqueLogins(logins);
};

const collectCursor = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const logins = ctx.tryOrder(provider.id, await cursorLogins(ctx));
  if (logins.length === 0) return null;

  let last = null;
  for (const { source, token } of logins) {
    try {
      const body = await ctx.getJson(
        'https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage',
        {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
        },
        { body: '{}', method: 'POST' },
      );
      ctx.worked(provider.id, source);
      const parsed = parseCursor(body);
      return parsed.windows.length === 0
        ? ctx.unavailable(provider, 'No Cursor limits reported')
        : ctx.report(provider, parsed);
    } catch (error) {
      last = error;
      if (!isAuthError(error)) break;
    }
  }
  return last?.status === 404
    ? ctx.unavailable(provider, 'No Cursor plan found')
    : ctx.failed(provider, last, 'Sign in to Cursor');
};

export const collect = collectCursor;
