import { isAuthError, KEYCHAIN_NO_ITEM } from '../context.js';
import { loginPlan } from '../desktop-login.js';
import { parseClaude } from '../parse/claude.js';
import { epochMs, parseJsonReply } from '../parse/common.js';
import { sha256Hex } from '../sha256.js';
import { linuxOnlyArgs } from '../wsl.js';
import { baseName, findProfiles } from './profiles.js';
import {
  nodeCommands,
  POWERSHELL_ARGS,
  runHelper,
  runHidden,
  USER_AGENT,
} from './shared.js';

export const provider = {
  icon: 'icons/claude.svg',
  id: 'claude',
  name: 'Claude',
  program: 'claude',
  tint: false,
  usageUrl: 'https://claude.ai/settings/usage',
};

const CLAUDE_CACHE_MAX_AGE_MS = 2 * 60 * 60 * 1_000;
// A profile whose login expired longer ago than this (a week, so seats used
// now and then keep their sign-in card), with nothing cached, is
// treated as unused and gets no card.
const UNUSED_AFTER_MS = 7 * 24 * 60 * 60 * 1_000;
const PERSONAL_PLANS = new Set(['claude_free', 'claude_max', 'claude_pro']);

const SIGN_IN = 'Run Claude Code to sign in';
const RENEW = 'Run Claude Code to refresh the login';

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
const keychainService = (profile) =>
  profile.isDefault
    ? 'Claude Code-credentials'
    : `Claude Code-credentials-${sha256Hex(profile.dir).slice(0, 8)}`;

// Claude Code keeps the OAuth login; the usage endpoint is the same one its
// /usage command uses. Never refresh or rewrite the rotating credentials.
const fileOauth = async (ctx, profile) => {
  const { gone, json } = await ctx.readLogin(
    `${profile.dir}/.credentials.json`,
  );
  return { oauth: json?.claudeAiOauth ?? null, unread: !gone && !json };
};

const usable = (oauth) => (oauth?.accessToken ? oauth : null);
// Claude Code empties a login it can't renew any more, but keeps the rest.
const isEmptied = (oauth) => oauth?.accessToken === '';

// `{ oauth, unread }`: `unread` when Keychain didn't say whether there is a
// login (locked, refused or too slow).
const keychainOauth = async (ctx, profile) => {
  const result = await ctx.run(
    '/usr/bin/security',
    ['find-generic-password', '-s', keychainService(profile), '-w'],
    { timeout: 10_000 },
  );
  const reply = result?.code === 0 ? parseJsonReply(result.stdout) : null;
  return {
    oauth: reply?.claudeAiOauth ?? null,
    unread: reply === null && result?.code !== KEYCHAIN_NO_ITEM,
  };
};

const lastsUntil = (oauth) => epochMs(oauth.expiresAt) ?? 0;

// On macOS a login file can outlive the login's move to Keychain (or the
// other way round), so the one that lasts longer is used. `emptied`: the login
// Claude Code emptied, when there is no other.
const claudeOauth = async (ctx, profile) => {
  const { oauth: file, unread: isFileUnread } = await fileOauth(ctx, profile);
  const { oauth: stored, unread } =
    ctx.platform() === 'macos'
      ? await keychainOauth(ctx, profile)
      : { oauth: null, unread: false };
  // An old file is no login while the Keychain has the one in use, emptied.
  const isLeftover = isEmptied(stored) && file && lastsUntil(file) <= ctx.now();
  const both = isLeftover ? [stored] : [stored, file];
  const [oauth = null] = both
    .filter((one) => usable(one))
    .toSorted((a, b) => lastsUntil(b) - lastsUntil(a));
  const emptied = oauth || unread ? null : both.find((one) => isEmptied(one));
  // Surely signed out, rather than a login that couldn't be read this time.
  const isGone = !oauth && !emptied && !unread && !isFileUnread;
  return {
    emptied: emptied ?? null,
    isGone,
    oauth,
    unread: unread || isFileUnread,
  };
};

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// The login's label: the settings' label, the team's name, the email for a
// personal plan (its organization name holds the email), or the folder name.
const labelFor = (profile, account) => {
  if (profile.label) return profile.label;
  const organization = text(account?.organizationName);
  if (organization && !organization.includes('@')) return organization;
  const email = text(account?.emailAddress);
  if (email) return email;
  if (PERSONAL_PLANS.has(account?.organizationType)) return 'Personal';
  return baseName(profile.dir);
};

// What each card's second row says, in profile order. Several seats on one
// team share its name, so each also gets its display name (or its folder).
const accountNames = (profiles, documents) => {
  const labels = profiles.map((profile, i) =>
    labelFor(profile, documents[i]?.oauthAccount),
  );
  const counts = new Map();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return labels.map((label, i) => {
    const shared = counts.get(label) > 1 && !profiles[i].label;
    if (!shared) return label;
    const person = text(documents[i]?.oauthAccount?.displayName);
    return `${label} · ${person || baseName(profiles[i].dir)}`;
  });
};

const claudeCache = (ctx, card, { document, plan }) => {
  const cached = document?.cachedUsageUtilization;
  if (!cached?.utilization || !cached.fetchedAtMs) return null;
  const at = Number(cached.fetchedAtMs);
  if (!Number.isFinite(at) || ctx.now() - at > CLAUDE_CACHE_MAX_AGE_MS) {
    return null;
  }
  const parsed = parseClaude(cached.utilization, {
    plan,
    seatTier: document?.oauthAccount?.seatTier,
  });
  if (parsed.windows.length === 0) return null;
  return {
    ...ctx.report(card, parsed),
    // Its age shows, and a newer reading is kept instead (state.js).
    cached: true,
    note: 'Cached by Claude Code',
    updatedAt: at,
  };
};

// A card whose login Claude Code can renew carries the profile's folder
// ('' for the default one) for renewLogin.
const renewable = (card, profile) => ({
  ...card,
  renew: { dir: profile.isDefault ? '' : profile.dir },
});

const claudeCommands = (ctx) =>
  ctx.isWindows()
    ? ['claude', ctx.inHome('.local/bin/claude.exe')]
    : [
        'claude',
        ctx.inHome('.local/bin/claude'),
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
      ];

// Claude Code renews a login only when it talks to Anthropic, so this is one
// tiny request: Haiku, one line, no session kept, and no user settings
// (hooks) or MCP servers. Claude Code then stores the renewed login itself;
// the mod still never touches the tokens. Runs only when the person asks.
export const RENEW_ARGS = [
  '-p',
  'Reply with OK.',
  '--model',
  'haiku',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--setting-sources',
  '',
];
// `env` exits with this when it can't find the program, and with-env.ps1 with
// the other.
const NOT_FOUND = 127;
const NOT_FOUND_WINDOWS = 9_009;

// Windows: through with-env.ps1, which sets the folder and also starts npm's
// claude.cmd. run-hidden.js, when there is Node, ends a slow run with
// everything it started.
const renewOnWindows = async (ctx, assign, options) => {
  for (const command of claudeCommands(ctx)) {
    const result = await runHidden(ctx)(
      ['powershell'],
      [
        ...POWERSHELL_ARGS,
        ctx.helper('with-env.ps1'),
        ...assign,
        command,
        ...RENEW_ARGS,
      ],
      options,
    );
    if (!result) return false;
    if (result.code !== NOT_FOUND_WINDOWS) return result.code === 0;
  }
  return false;
};

// Runs Claude Code once for the profile in `dir` ('' for the default one).
// Resolves to true when it ran and answered.
export const renewLogin = async (ctx, dir) => {
  const options = { cwd: dir || ctx.inHome(), timeout: 60_000 };
  // Herdr's exec can't set variables, so `env` or with-env.ps1 does.
  const assign = dir ? [`CLAUDE_CONFIG_DIR=${dir}`] : [];
  if (ctx.isWindows()) return renewOnWindows(ctx, assign, options);
  for (const command of claudeCommands(ctx)) {
    const argv = ['/usr/bin/env', ...assign, command, ...RENEW_ARGS];
    // A distribution's PATH ends with Windows', whose `claude` is another one.
    const [program, ...args] = ctx.guest()
      ? ['bash', ...linuxOnlyArgs(argv)]
      : argv;
    const result = await ctx.run(program, args, options);
    if (!result) return false;
    if (result.code !== NOT_FOUND) return result.code === 0;
  }
  return false;
};

// A refused login falls back to Claude Code's cache, else asks to sign in,
// with the Refresh link; other failures say what went wrong.
const usageFailed = (ctx, { card, document, error, plan, profile }) =>
  isAuthError(error)
    ? (claudeCache(ctx, renewable(card, profile), { document, plan }) ??
      ctx.failed(renewable(card, profile), error, SIGN_IN))
    : ctx.failed(card, error, SIGN_IN);

// The account and team a profile is signed in to, or null when unknown.
const accountKeyOf = (document) => {
  const { accountUuid, organizationUuid = '' } = document?.oauthAccount ?? {};
  return accountUuid ? `${accountUuid}/${organizationUuid}` : null;
};

const profileCard = (profile, { account, document }) => ({
  ...provider,
  account,
  accountKey: accountKeyOf(document),
  // Another login folder, for ctrl-click to start Claude Code with it.
  configDir: profile.isDefault ? null : profile.dir,
  id: profile.id,
  // Named in the props, so not on the settings page.
  ...(profile.label && { labelled: true }),
  // The folder's name, matched against the focused terminal's
  // `sandglass.profile` label (focus.js).
  profile: baseName(profile.dir),
});

// Cards for the logins Claude Code emptied, which only signing in brings back.
// One that ended over a week ago is taken for unused, as an expired one is,
// but the default one is shown when Claude has no card at all (`lastResort`,
// see shownAmong in index.js).
const emptiedCards = (ctx, entries) =>
  entries
    .filter(({ login }) => login.emptied)
    .flatMap((entry) => {
      const { login, profile } = entry;
      const endedAt = epochMs(login.emptied.refreshTokenExpiresAt) ?? ctx.now();
      const lastResort = ctx.now() - endedAt > UNUSED_AFTER_MS;
      if (lastResort && !profile.isDefault) return [];
      const card = { ...profileCard(profile, entry), lastResort };
      return [ctx.unavailable(card, SIGN_IN)];
    });

// The card of a login that isn't asked now, as it is hidden or was asked too
// often; null for one to ask. An expired one isn't asked anyway, and may be
// unused.
const notAsked = (ctx, card, oauth) => {
  const expiresAt = epochMs(oauth?.expiresAt) ?? Infinity;
  const works = Boolean(oauth?.accessToken) && expiresAt > ctx.now();
  const hidden = works ? ctx.hiddenCard(card) : null;
  if (hidden) return hidden;
  return ctx.isCooling(card.id) ? ctx.rateLimited(card) : null;
};

// Without a login the default profile may still have Claude Code's own numbers.
const ownNumbers = (ctx, card, document) =>
  card.configDir ? null : claudeCache(ctx, card, { document, plan: null });

const withoutLogin = (ctx, card, document) => {
  const cached = ownNumbers(ctx, card, document);
  if (!cached) ctx.drop(card.id);
  return cached;
};

// `login` is claudeOauth's answer.
const collectProfile = async (ctx, profile, { account, document, login }) => {
  const { oauth } = login;
  // A login already read elsewhere this refresh (a copy in WSL) is asked once.
  if (oauth?.accessToken && !ctx.claim(oauth.accessToken)) {
    ctx.dropCopy(profile.id);
    return null;
  }
  const card = profileCard(profile, { account, document });
  if (login.isGone) return withoutLogin(ctx, card, document);
  const unasked = notAsked(ctx, card, oauth);
  if (unasked) return unasked;
  if (!oauth?.accessToken) {
    if (!login.emptied) ctx.unread(card.id);
    return ownNumbers(ctx, card, document);
  }

  const plan = loginPlan(oauth);
  const expiresAt = epochMs(oauth.expiresAt);
  if (expiresAt !== null && expiresAt <= ctx.now() + 30_000) {
    const cached = claudeCache(ctx, renewable(card, profile), {
      document,
      plan,
    });
    if (cached) return cached;
    if (ctx.now() - expiresAt > UNUSED_AFTER_MS) return null;
    return ctx.unavailable(renewable(card, profile), RENEW);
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
    const seatTier = document?.oauthAccount?.seatTier;
    return ctx.report(card, parseClaude(body, { plan, seatTier }));
  } catch (error) {
    return usageFailed(ctx, { card, document, error, plan, profile });
  }
};

// The Claude desktop app's login gets its own card when it is an account no
// Claude Code profile uses. claude-desktop-usage.js decrypts it and asks for
// the usage itself, so the token stays in that process.
export const DESKTOP_ID = 'claude-desktop';
const DESKTOP_CONFIG = {
  linux: '.config/Claude/config.json',
  macos: 'Library/Application Support/Claude/config.json',
  windows: 'AppData/Roaming/Claude/config.json',
};
const DESKTOP_SIGN_IN = 'Open the Claude app to refresh its login';
// Anthropic can answer 429 to this login for hours on end, so after a few in
// a row the card stops naming a next try. It is still asked after each pause.
const NOT_SHARED = "Anthropic isn't sharing this login's usage";
// The account's names rarely change; a failed lookup is retried sooner.
const PROFILE_TTL_MS = 6 * 60 * 60 * 1_000;
const PROFILE_RETRY_MS = 30 * 60 * 1_000;
// macOS asks before handing over the app's key, and Linux when its keyring is
// locked. After a refusal, a locked Keychain or a prompt left unanswered it is
// left alone for a while (ctx.pauseStore), so a denied prompt doesn't come back
// every refresh.
const storeMessage = (ctx) =>
  ctx.platform() === 'macos'
    ? 'Allow Keychain access to "Claude Safe Storage"'
    : 'Unlock the keyring, then refresh';
// Ubuntu and Debian don't install secret-tool by themselves.
const NO_SECRET_TOOL = 'Install libsecret-tools to show its usage';

const runDesktop = async (ctx, ask) => {
  const result = await ctx.runFirst(
    nodeCommands(ctx),
    [ctx.helper('claude-desktop-usage.js'), ask],
    // Room for macOS's Keychain prompt and the request.
    { timeout: 45_000 },
  );
  return result?.code === 0 ? parseJsonReply(result.stdout) : null;
};

const isOk = (status) => status >= 200 && status < 300;

// The account's label like a profile's (team name, else email), and "Desktop
// app" so it isn't mistaken for a Claude Code profile.
const desktopAccount = async (ctx, accountUuid) => {
  const label = await ctx.remember(
    `claude-desktop-profile:${accountUuid}`,
    (value) => (value ? PROFILE_TTL_MS : PROFILE_RETRY_MS),
    async () => {
      const reply = await runDesktop(ctx, 'profile');
      if (!isOk(reply?.status) || !reply.profile) return '';
      const { email, organization, organizationType } = reply.profile;
      return labelFor(
        { dir: '' },
        {
          emailAddress: email,
          organizationName: organization,
          organizationType,
        },
      );
    },
  );
  return label ? `${label} · Desktop app` : 'Desktop app';
};

const desktopLimited = (ctx, card) =>
  ctx.keepsRefusing(card.id)
    ? ctx.waiting(card, NOT_SHARED)
    : ctx.rateLimited(card);

// The card for a login the helper couldn't read or use.
const desktopProblem = (ctx, card, error) => {
  switch (error) {
    case 'expired':
      return ctx.unavailable(card, DESKTOP_SIGN_IN);
    case 'keychain':
      ctx.pauseStore(DESKTOP_ID);
      return ctx.unavailable(card, storeMessage(ctx));
    case 'no login':
      return null;
    case 'no secret-tool':
      return ctx.unavailable(card, NO_SECRET_TOOL);
    default:
      return ctx.unclear(card, `Usage unavailable (${error})`);
  }
};

const usesDesktopAccount = (documents, accountUuid) =>
  documents.some((d) => d?.oauthAccount?.accountUuid === accountUuid);

const collectDesktop = async (ctx, documents) => {
  const file = DESKTOP_CONFIG[ctx.platform()];
  // A distribution's keyring can't be reached from Windows, which has its own
  // app for it.
  if (!file || ctx.wsl) return null;
  const config = await ctx.readJson(ctx.inHome(file));
  const accountUuid = text(config?.lastKnownAccountUuid);
  const sealed = config?.['oauth:tokenCacheV2'] ?? config?.['oauth:tokenCache'];
  if (!accountUuid || !sealed) return null;
  if (usesDesktopAccount(documents, accountUuid)) {
    ctx.drop(DESKTOP_ID);
    return null;
  }

  // No terminal runs the desktop app, so focus dimming always dims it, and
  // ctrl-click has nothing to start.
  const card = {
    ...provider,
    account: 'Desktop app',
    accountKey: accountUuid,
    id: DESKTOP_ID,
    launch: false,
    profile: 'desktop-app',
  };
  // Before macOS is asked for the app's key.
  if (ctx.hiddenCard(card)) return null;
  if (ctx.isStorePaused(DESKTOP_ID)) {
    return ctx.unavailable(card, storeMessage(ctx));
  }
  if (ctx.isCooling(card.id)) return desktopLimited(ctx, card);
  const reply = await runDesktop(ctx, 'usage');
  if (!reply) return null;
  if (reply.error) return desktopProblem(ctx, card, reply.error);
  if (reply.status === 429) {
    ctx.cool(card.id);
    return desktopLimited(ctx, card);
  }
  if (!isOk(reply.status) || !reply.usage) {
    return ctx.failed(card, { status: reply.status }, DESKTOP_SIGN_IN);
  }
  // Named once the login works, so a refused login isn't asked twice.
  const named = { ...card, account: await desktopAccount(ctx, accountUuid) };
  return ctx.report(named, parseClaude(reply.usage, { plan: reply.plan }));
};

// Without Claude Code installed, the desktop app's login still gets its card.
export const collectWithoutCli = (ctx) => collectDesktop(ctx, []);

// Herdr reads files up to 1 MiB, and Claude Code's `.claude.json` can outgrow
// that; claude-document.js then prints the parts used here. Its answer, also
// for a file that isn't there, is kept a while.
const DOCUMENT_TTL_MS = 10 * 60 * 1_000;
const readDocument = async (ctx, file) =>
  (await ctx.readJson(file)) ??
  ctx.remember(`claude-document:${file}`, DOCUMENT_TTL_MS, async () => {
    const result = await runHelper(ctx, ['claude-document.js', file], {
      timeout: 10_000,
    });
    return result?.code === 0 ? parseJsonReply(result.stdout) : null;
  });

// One card per profile, each named by its login, and one for the desktop
// app's login when no profile's card shows its account.
export const collect = async (ctx) => {
  const profiles = await claudeProfiles(ctx);
  const documents = await Promise.all(
    profiles.map((profile) => readDocument(ctx, profile.cacheFile)),
  );
  const accounts = accountNames(profiles, documents);
  const logins = await Promise.all(
    profiles.map((profile) => claudeOauth(ctx, profile)),
  );
  const entries = profiles.map((profile, i) => ({
    account: accounts[i],
    document: documents[i],
    login: logins[i],
    profile,
  }));
  const cards = await Promise.all(
    entries.map((entry) => collectProfile(ctx, entry.profile, entry)),
  );
  // A signed-out profile's file can still name the account; one whose login
  // couldn't be read this time still counts.
  const desktop = await collectDesktop(
    ctx,
    documents.filter((_, i) => cards[i] || logins[i].unread),
  );
  const shown = desktop ? [...cards, desktop] : cards;
  const cardless = entries.filter((_, i) => cards.at(i) === null);
  return [...shown, ...emptiedCards(ctx, cardless)];
};
