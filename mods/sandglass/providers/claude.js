import { isAuthError } from '../context.js';
import { epochMs, parseClaude, parseJsonReply } from '../parse.js';
import { USER_AGENT } from './shared.js';

export const provider = {
  icon: 'icons/claude.svg',
  id: 'claude',
  name: 'Claude',
  program: 'claude',
  tint: false,
  usageUrl: 'https://claude.ai/settings/usage',
};

const CLAUDE_CACHE_MAX_AGE_MS = 2 * 60 * 60 * 1_000;

// Claude Code keeps the OAuth login; the usage endpoint is the same one its
// /usage command uses. Never refresh or rewrite the rotating credentials.
// macOS stores the same JSON in Keychain instead of .credentials.json.
const claudeOauth = async (ctx) => {
  const file = await ctx.readJson(ctx.inHome('.claude/.credentials.json'));
  if (file?.claudeAiOauth?.accessToken) return file.claudeAiOauth;
  if (ctx.platform() !== 'macos') return null;

  const result = await ctx.run(
    '/usr/bin/security',
    ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
    { timeout: 10_000 },
  );
  return result?.code === 0
    ? (parseJsonReply(result.stdout)?.claudeAiOauth ?? null)
    : null;
};

const claudeCache = async (ctx, plan) => {
  const document = await ctx.readJson(ctx.inHome('.claude.json'));
  const cached = document?.cachedUsageUtilization;
  if (!cached?.utilization || !cached.fetchedAtMs) return null;
  const at = Number(cached.fetchedAtMs);
  if (!Number.isFinite(at) || ctx.now() - at > CLAUDE_CACHE_MAX_AGE_MS) {
    return null;
  }
  const parsed = parseClaude(cached.utilization, { plan });
  if (parsed.windows.length === 0) return null;
  return {
    ...ctx.report(provider, parsed),
    note: 'Cached by Claude Code',
    updatedAt: at,
  };
};

const collectClaude = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const oauth = await claudeOauth(ctx);
  if (!oauth?.accessToken) return claudeCache(ctx, null);
  const plan = oauth.subscriptionType ?? null;
  const expiresAt = epochMs(oauth.expiresAt);
  if (expiresAt !== null && expiresAt <= ctx.now() + 30_000) {
    return (
      (await claudeCache(ctx, plan)) ??
      ctx.unavailable(provider, 'Run Claude Code to refresh the login')
    );
  }

  try {
    const body = await ctx.getJson(
      'https://api.anthropic.com/api/oauth/usage',
      {
        Accept: 'application/json',
        'anthropic-beta': 'oauth-2025-04-20',
        Authorization: `Bearer ${oauth.accessToken}`,
        'User-Agent': USER_AGENT,
      },
    );
    return ctx.report(provider, parseClaude(body, { plan }));
  } catch (error) {
    const cached = isAuthError(error) ? await claudeCache(ctx, plan) : null;
    return cached ?? ctx.failed(provider, error, 'Run Claude Code to sign in');
  }
};

export const collect = collectClaude;
