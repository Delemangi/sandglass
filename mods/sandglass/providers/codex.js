import { parseCodex } from '../parse.js';
import { USER_AGENT } from './shared.js';

export const provider = {
  icon: 'mods/sandglass/codex.svg',
  id: 'codex',
  name: 'Codex',
  program: 'codex',
  tint: false,
  usageUrl: 'https://chatgpt.com/codex/settings/usage',
};

const collectCodex = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const auth = await ctx.readJson(ctx.inHome('.codex/auth.json'));
  const tokens = auth?.tokens;
  if (!tokens?.access_token) return null;

  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${tokens.access_token}`,
    'User-Agent': USER_AGENT,
  };
  if (tokens.account_id) {
    headers['ChatGPT-Account-Id'] = String(tokens.account_id);
  }

  try {
    const body = await ctx.getJson(
      'https://chatgpt.com/backend-api/wham/usage',
      headers,
    );
    return ctx.report(provider, parseCodex(body));
  } catch (error) {
    return ctx.failed(provider, error, 'Run codex login');
  }
};

export const collect = collectCodex;
