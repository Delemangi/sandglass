import { isAuthError } from '../context.js';
import { epochMs, parseClaude, parseJsonReply } from '../parse.js';
import { sha256Hex } from '../sha256.js';
import { baseName, findProfiles } from './profiles.js';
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
// A profile whose login expired longer ago than this, with nothing cached, is
// treated as unused and gets no card.
const UNUSED_AFTER_MS = 24 * 60 * 60 * 1_000;
const PERSONAL_PLANS = new Set(['claude_free', 'claude_max', 'claude_pro']);

// Every Claude profile, with where Claude Code caches its usage.
const claudeProfiles = async (ctx) => {
  const profiles = await findProfiles(ctx, {
    base: provider.id,
    extra: ctx.settings().claude,
    folder: '.claude',
    // On macOS the login is in Keychain, so the profile's `.claude.json` marks it.
    markers:
      ctx.platform() === 'macos'
        ? ['.credentials.json', '.claude.json']
        : ['.credentials.json'],
  });
  return profiles.map((profile) => ({
    ...profile,
    // The default profile keeps its cache beside the folder, not inside it.
    cacheFile: profile.isDefault
      ? ctx.inHome('.claude.json')
      : `${profile.dir}/.claude.json`,
  }));
};

// macOS Claude Code keeps each login in Keychain: the default profile as
// "Claude Code-credentials", another as "Claude Code-credentials-" plus the
// first 8 hex digits of its folder's SHA-256.
export const keychainService = (profile) =>
  profile.isDefault
    ? 'Claude Code-credentials'
    : `Claude Code-credentials-${sha256Hex(profile.dir).slice(0, 8)}`;

// Claude Code keeps the OAuth login; the usage endpoint is the same one its
// /usage command uses. Never refresh or rewrite the rotating credentials.
const claudeOauth = async (ctx, profile) => {
  const file = await ctx.readJson(`${profile.dir}/.credentials.json`);
  if (file?.claudeAiOauth?.accessToken) return file.claudeAiOauth;
  if (ctx.platform() !== 'macos') return null;

  const result = await ctx.run(
    '/usr/bin/security',
    ['find-generic-password', '-s', keychainService(profile), '-w'],
    { timeout: 10_000 },
  );
  return result?.code === 0
    ? (parseJsonReply(result.stdout)?.claudeAiOauth ?? null)
    : null;
};

// The card's label: the settings' label, the team's name, "Personal" for a
// personal plan (its organization name holds the email), or the folder name.
const labelFor = (profile, account) => {
  if (profile.label) return profile.label;
  const organization = account?.organizationName;
  if (
    typeof organization === 'string' &&
    organization &&
    !organization.includes('@')
  ) {
    return organization;
  }
  if (PERSONAL_PLANS.has(account?.organizationType)) return 'Personal';
  return baseName(profile.dir);
};

const displayName = (account) =>
  typeof account?.displayName === 'string' ? account.displayName.trim() : '';

// Card names, in profile order. Several seats on one team share its name, so
// each gets its account's display name too (or its folder, without one).
const cardNames = (profiles, documents) => {
  if (profiles.length < 2) return profiles.map(() => provider.name);
  const labels = profiles.map((profile, i) =>
    labelFor(profile, documents[i]?.oauthAccount),
  );
  const counts = new Map();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return labels.map((label, i) => {
    const shared = counts.get(label) > 1 && !profiles[i].label;
    if (!shared) return `${provider.name} · ${label}`;
    const person = displayName(documents[i]?.oauthAccount);
    const detail = person || baseName(profiles[i].dir);
    return `${provider.name} · ${label} · ${detail}`;
  });
};

const claudeCache = (ctx, card, { document, plan }) => {
  const cached = document?.cachedUsageUtilization;
  if (!cached?.utilization || !cached.fetchedAtMs) return null;
  const at = Number(cached.fetchedAtMs);
  if (!Number.isFinite(at) || ctx.now() - at > CLAUDE_CACHE_MAX_AGE_MS) {
    return null;
  }
  const parsed = parseClaude(cached.utilization, { plan });
  if (parsed.windows.length === 0) return null;
  return {
    ...ctx.report(card, parsed),
    note: 'Cached by Claude Code',
    updatedAt: at,
  };
};

const collectProfile = async (ctx, profile, { document, name }) => {
  const oauth = await claudeOauth(ctx, profile);
  const card = { ...provider, id: profile.id, name };
  if (ctx.isCooling(card.id)) return ctx.rateLimited(card);
  if (!oauth?.accessToken) {
    return profile.isDefault
      ? claudeCache(ctx, card, { document, plan: null })
      : null;
  }

  const plan = oauth.subscriptionType ?? null;
  const expiresAt = epochMs(oauth.expiresAt);
  if (expiresAt !== null && expiresAt <= ctx.now() + 30_000) {
    const cached = claudeCache(ctx, card, { document, plan });
    if (cached) return cached;
    if (ctx.now() - expiresAt > UNUSED_AFTER_MS) return null;
    return ctx.unavailable(card, 'Run Claude Code to refresh the login');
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
    return ctx.report(card, parseClaude(body, { plan }));
  } catch (error) {
    const cached = isAuthError(error)
      ? claudeCache(ctx, card, { document, plan })
      : null;
    return cached ?? ctx.failed(card, error, 'Run Claude Code to sign in');
  }
};

// One card per profile; a single profile is just "Claude".
export const collect = async (ctx) => {
  const profiles = await claudeProfiles(ctx);
  const documents = await Promise.all(
    profiles.map((profile) => ctx.readJson(profile.cacheFile)),
  );
  const names = cardNames(profiles, documents);
  return Promise.all(
    profiles.map((profile, i) =>
      collectProfile(ctx, profile, { document: documents[i], name: names[i] }),
    ),
  );
};
