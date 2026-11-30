import { isAuthError } from '../context.js';
import { epochMs, parseClaude, parseJsonReply } from '../parse.js';
import { nodeCommands, USER_AGENT } from './shared.js';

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
const PROFILES_TTL_MS = 10 * 60 * 1_000;
const DEFAULT_FOLDER = '.claude';
// Checked directly when Node is not there to list the home folder.
const LIKELY_FOLDERS = [
  DEFAULT_FOLDER,
  ...Array.from({ length: 8 }, (_, i) => `${DEFAULT_FOLDER}-${i + 2}`),
];
const PERSONAL_PLANS = new Set(['claude_free', 'claude_max', 'claude_pro']);
const NOT_ID_CHARACTERS = /[^\da-z-]+/gu;
const LEADING_DOT = /^\./u;

const baseName = (dir) => dir.split('/').findLast(Boolean) ?? dir;

// ".claude-2" → "claude-2"; another folder name gets a "claude-" prefix.
const idFor = (folder) => {
  const name = folder
    .replace(LEADING_DOT, '')
    .toLowerCase()
    .replaceAll(NOT_ID_CHARACTERS, '-');
  return name.startsWith('claude') ? name : `claude-${name}`;
};

const discoverFolders = async (ctx) => {
  const result = await ctx.runFirst(
    nodeCommands(ctx),
    [ctx.helper('find-profiles.js'), DEFAULT_FOLDER, '.credentials.json'],
    { timeout: 10_000 },
  );
  const listed = result?.code === 0 ? parseJsonReply(result.stdout) : null;
  if (Array.isArray(listed?.profiles)) {
    return listed.profiles.filter((name) => typeof name === 'string');
  }
  const found = await Promise.all(
    LIKELY_FOLDERS.map(async (name) =>
      (await ctx.readText(ctx.inHome(name, '.credentials.json'))) ? name : null,
    ),
  );
  return found.filter(Boolean);
};

// Every profile to read: the default one, `~/.claude-*` folders with a login,
// and folders from the settings (which can also name a profile).
const claudeProfiles = async (ctx) => {
  const settings = ctx.settings();
  const folders = await ctx.remember('claude-profiles', PROFILES_TTL_MS, () =>
    discoverFolders(ctx),
  );
  const profiles = [{ dir: ctx.inHome(DEFAULT_FOLDER), isDefault: true }];
  const found = folders ?? [];
  for (const folder of found) {
    if (folder !== DEFAULT_FOLDER) profiles.push({ dir: ctx.inHome(folder) });
  }
  for (const { dir, label } of settings.claude) {
    const path = ctx.expand(dir);
    const known = profiles.find(
      (p) => p.dir.toLowerCase() === path.toLowerCase(),
    );
    if (known) known.label = label;
    else profiles.push({ dir: path, label });
  }

  const used = new Set();
  return profiles.map((profile) => {
    let id = profile.isDefault ? provider.id : idFor(baseName(profile.dir));
    while (used.has(id)) id = `${id}-x`;
    used.add(id);
    return {
      ...profile,
      // The default profile keeps its cache beside the folder, not inside it.
      cacheFile: profile.isDefault
        ? ctx.inHome('.claude.json')
        : `${profile.dir}/.claude.json`,
      id,
    };
  });
};

// Claude Code keeps the OAuth login; the usage endpoint is the same one its
// /usage command uses. Never refresh or rewrite the rotating credentials.
// macOS keeps the default profile's login in Keychain instead of a file.
const claudeOauth = async (ctx, profile) => {
  const file = await ctx.readJson(`${profile.dir}/.credentials.json`);
  if (file?.claudeAiOauth?.accessToken) return file.claudeAiOauth;
  if (!profile.isDefault || ctx.platform() !== 'macos') return null;

  const result = await ctx.run(
    '/usr/bin/security',
    ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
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
