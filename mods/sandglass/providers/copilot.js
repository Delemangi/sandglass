import { isAuthError } from '../context.js';
import { parseCopilot, parseJsonReply } from '../parse.js';
import { sha256Hex } from '../sha256.js';
import {
  ghCommands,
  isRetryableTokenError,
  POWERSHELL_ARGS,
  uniqueLogins,
  USER_AGENT,
} from './shared.js';

export const provider = {
  icon: 'icons/copilot.svg',
  id: 'copilot',
  name: 'Copilot',
  program: 'copilot',
  tint: true,
  usageUrl: 'https://github.com/settings/copilot',
};

const isText = (value) => typeof value === 'string' && value !== '';

const OAUTH_TOKEN_LINE = /oauth_token:\s*(?<token>[^\s#]+)/gu;

// Only github.com's logins are read: a GitHub Enterprise server's token must
// not go to api.github.com.
const GITHUB_HOST = 'github.com';
// apps.json keys its logins "<host>:<app id>", older files "<host>".
const isGithubKey = (key) =>
  key.toLowerCase() === GITHUB_HOST ||
  key.toLowerCase().startsWith(`${GITHUB_HOST}:`);

const LINE_BREAK = /\r?\n/u;
const SECTION = /^["']?(?<host>[^\s"'#:]+)["']?:/u;

// The part of gh's hosts file about github.com (one section per host).
const githubSection = (text) => {
  const kept = [];
  let isGithub = false;
  const lines = text ? text.split(LINE_BREAK) : [];
  for (const line of lines) {
    const section = SECTION.exec(line);
    if (section) isGithub = section.groups.host.toLowerCase() === GITHUB_HOST;
    else if (isGithub) kept.push(line);
  }
  return kept.join('\n');
};

const appLogins = (apps, source) =>
  Object.entries(apps)
    .filter(([key, entry]) => entry?.oauth_token && isGithubKey(key))
    .map(([, { oauth_token: token, user }]) => ({
      name: isText(user) ? user : null,
      source,
      token: String(token),
    }));

// Logins from the first readable apps.json, then from gh's hosts files.
const copilotFileLogins = async (ctx) => {
  const logins = [];
  const appFiles = [
    ctx.inHome('AppData/Local/github-copilot/apps.json'),
    ctx.inHome('.config/github-copilot/apps.json'),
    ctx.inHome('Library/Application Support/github-copilot/apps.json'),
  ];
  for (const file of appFiles) {
    const apps = await ctx.readJson(file);
    if (!apps || typeof apps !== 'object') continue;
    logins.push(...appLogins(apps, file));
    break;
  }
  const hostFiles = [
    ctx.inHome('AppData/Roaming/GitHub CLI/hosts.yml'),
    ctx.inHome('.config/gh/hosts.yml'),
  ];
  const texts = await Promise.all(hostFiles.map((file) => ctx.readText(file)));
  for (const [index, text] of texts.entries()) {
    const matches = githubSection(text).matchAll(OAUTH_TOKEN_LINE);
    for (const match of matches) {
      logins.push({ source: hostFiles[index], token: match.groups.token });
    }
  }
  return logins;
};

// The GitHub CLI's accounts on github.com, from the `users:` list in its
// hosts file (one indented name per line).
const GH_USER_LINE = /^ {8}(?<user>[\w.-]+):/gmu;

const ghUsers = async (ctx) => {
  const files = [
    ctx.inHome('AppData/Roaming/GitHub CLI/hosts.yml'),
    ctx.inHome('.config/gh/hosts.yml'),
  ];
  const texts = await Promise.all(files.map((file) => ctx.readText(file)));
  const users = texts.flatMap((text) =>
    Array.from(
      githubSection(text).matchAll(GH_USER_LINE),
      (m) => m.groups.user,
    ),
  );
  return [...new Set(users)];
};

// gh waits on a locked keyring too. Its answer needs no network, so one this
// slow was the keyring: gh is then left alone like a refused login
// (ctx.pauseStore).
const GH = 'gh';
const GH_SLOW_MS = 5_000;

const ghToken = async (ctx, user = null) => {
  // Without the host, gh may answer with its only server's token.
  const args = ['auth', 'token', '--hostname', GITHUB_HOST];
  if (user) args.push('--user', user);
  const started = ctx.now();
  for (const command of ghCommands(ctx)) {
    if (ctx.isStorePaused(GH)) return null;
    const result = await ctx.run(command, args, { timeout: 10_000 });
    if (result?.code === 0) return String(result.stdout).trim() || null;
    if (ctx.now() - started >= GH_SLOW_MS) ctx.pauseStore(GH);
    if (result) return null;
  }
  return null;
};

// Every gh account's token (a standalone Copilot CLI may keep its token in
// gh's credential store instead of apps.json), the active one first.
const ghLogins = async (ctx, users) => {
  const active = { name: null, token: await ghToken(ctx) };
  const others = await Promise.all(
    users.map(async (name) => ({ name, token: await ghToken(ctx, name) })),
  );
  return [active, ...others]
    .filter(({ token }) => token)
    .map((login) => ({ ...login, source: 'gh auth token' }));
};

// Each token once, with its account's name where any file gives it.
const namedLogins = (logins) => {
  const names = new Map(
    logins.filter(({ name }) => name).map(({ name, token }) => [token, name]),
  );
  return uniqueLogins(logins).map((login) => ({
    ...login,
    name: names.get(login.token) ?? null,
  }));
};

// The Copilot CLI's own accounts (`copilot login`): `loggedInUsers` in its
// config.json, which starts with comment lines. The CLI keeps each token
// twice, under "<host>:<login>" and "<host>:<login>:github": in the OS
// credential store (service "copilot-cli"), or with `storeTokenPlaintext`
// (or no keyring, as in most WSL distributions) in that file's `authTokens`.
// Only github.com accounts: their usage endpoint is api.github.com.
const CLI_SERVICE = 'copilot-cli';
const GITHUB = 'https://github.com';

const cliConfig = async (ctx) => {
  const text = await ctx.readText(ctx.inHome('.copilot/config.json'));
  try {
    if (!text) return null;
    const json = text
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('//'))
      .join('\n');
    return JSON.parse(json);
  } catch {
    return null;
  }
};

const cliUsers = (config) =>
  (Array.isArray(config?.loggedInUsers) ? config.loggedInUsers : []).filter(
    (user) =>
      typeof user?.login === 'string' &&
      user.login !== '' &&
      (user.host ?? GITHUB) === GITHUB,
  );

const storeAccounts = (user) => [
  `${GITHUB}:${user.login}`,
  `${GITHUB}:${user.login}:github`,
];

const plaintextToken = (config, user) => {
  for (const account of storeAccounts(user)) {
    for (const key of ['authTokens', 'copilotTokens']) {
      const value = config?.[key]?.[account];
      const token = typeof value === 'string' ? value : value?.token;
      if (typeof token === 'string' && token !== '') return token;
    }
  }
  return null;
};

// macOS Keychain or Linux Secret Service, as the CLI's keyring writes them:
// { refused, token }.
const storedToken = async (ctx, user) => {
  for (const account of storeAccounts(user)) {
    const read =
      ctx.platform() === 'macos'
        ? [
            '/usr/bin/security',
            ['find-generic-password', '-s', CLI_SERVICE, '-a', account, '-w'],
          ]
        : [
            'secret-tool',
            ['lookup', 'service', CLI_SERVICE, 'username', account],
          ];
    const { refused, text } = await ctx.readStore(read);
    // Refused, or no answer at all (no such program): the other name would only
    // ask again.
    if (refused || text !== '') return { refused, token: text };
  }
  return { refused: false, token: '' };
};

// Per collector, in memory only: which account each token belongs to and
// when a refused token may be tried again (by the token's SHA-256), so a
// second token of an account already shown is not asked again; the last
// refusal, for the card while every token waits; and the account whose card
// has the id "copilot" (see withIds).
const memories = new WeakMap();
const memoryOf = (ctx) => {
  if (!memories.has(ctx.memoryKey)) {
    memories.set(ctx.memoryKey, {
      // Whether an account couldn't be read this refresh.
      incomplete: false,
      // The accounts shown, by name: { account, owner }. One that can't be
      // read for now keeps its card.
      known: new Map(),
      // The card last shown for the main account, else the first one:
      // problems with no account of their own go on it.
      main: null,
      owners: new Map(),
      primary: null,
      refusal: null,
      // Copilot CLI logins Credential Manager's token was refused for, by
      // login: when that token was saved, and until when it isn't asked again.
      refusedLogins: new Map(),
      refusedUntil: new Map(),
      // Why an account wasn't reached this refresh, if one wasn't.
      unreached: null,
    });
  }
  return memories.get(ctx.memoryKey);
};
const REFUSED_MS = 60 * 60 * 1_000;

const NOT_ID_CHARACTERS = /[^\da-z]+/gu;

// The account's name is kept across restarts.
const PRIMARY = 'sandglass.copilot-account';
const TOKEN_NAME = 'token ';

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const cardFor = (owner) => ({ ...provider, owner });

const cardIdOf = (memory, owner) =>
  same(owner, memory.primary)
    ? provider.id
    : `${provider.id}-${owner.toLowerCase().replaceAll(NOT_ID_CHARACTERS, '-')}`;

// Whether the settings hide an account, so it isn't asked; its place in `cards`
// is then taken (ctx.hiddenCard). Which card is whose is known only after the
// first read.
const isHiddenAccount = (ctx, memory, { cards, owner, shown }) => {
  if (!owner || memory.primary === null) return false;
  const card = { ...cardFor(owner), account: owner };
  const hidden = ctx.hiddenCard({ ...card, id: cardIdOf(memory, owner) });
  if (!hidden) return false;
  shown.add(owner.toLowerCase());
  cards.push(hidden);
  return true;
};

// "copilot" for one account, "copilot-<login>" for the others, so a card keeps
// its id (and its place) across refreshes and restarts. The account that had
// it last time keeps it, unless it is gone; then the first one shown gets it.
const withIds = (ctx, memory, cards) => {
  if (memory.primary === null) {
    const last = ctx.recall(PRIMARY);
    const stays =
      last &&
      (memory.incomplete || cards.some(({ owner }) => same(owner, last)));
    memory.primary = stays ? last : cards[0].owner;
    if (!stays && !memory.primary.startsWith(TOKEN_NAME)) {
      ctx.keep(PRIMARY, memory.primary);
    }
  }
  const named = cards.map(({ owner, ...card }) => ({
    ...card,
    id: cardIdOf(memory, owner),
  }));
  const { account, id } =
    named.find((card) => card.id === provider.id) ?? named[0];
  memory.main = { ...provider, account, id };
  for (const { account: label, owner } of cards) {
    memory.known.set(owner.toLowerCase(), { account: label, owner });
  }
  return named;
};

const askCopilot = (ctx, token) =>
  ctx.getJson('https://api.github.com/copilot_internal/user', {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
    'User-Agent': USER_AGENT,
    'X-GitHub-Api-Version': '2025-05-01',
  });

// Whether a token need not be asked: it belongs to an account already
// shown this refresh, or it was refused within the hour.
const isSkipped = (ctx, memory, { hash, shown }) => {
  const owner = memory.owners.get(hash);
  return (
    (owner !== undefined && shown.has(owner.toLowerCase())) ||
    ctx.now() < (memory.refusedUntil.get(hash) ?? 0)
  );
};

// Asks for one token's usage and notes whose it is; a refusal is noted too.
// `name`: whose the login says it is, for a token GitHub no longer accepts.
const askLogin = async (ctx, memory, { hash, name = null, token }) => {
  try {
    const parsed = parseCopilot(await askCopilot(ctx, token));
    const account = parsed.account ?? `${TOKEN_NAME}${hash.slice(0, 8)}`;
    memory.owners.set(hash, account);
    return { account, parsed };
  } catch (error) {
    memory.incomplete = true;
    if (!isRetryableTokenError(error)) memory.unreached = error;
    if (error?.status === 429) ctx.cool(provider.id);
    if (isAuthError(error)) {
      memory.refusedUntil.set(hash, ctx.now() + REFUSED_MS);
      memory.refusal = error;
      // A 403 may only mean the account has no Copilot.
      if (name && error.status === 401 && !memory.owners.has(hash)) {
        memory.owners.set(hash, name);
      }
    }
    throw error;
  }
};

const signInAgain = (ctx, login) =>
  ctx.unavailable(
    { ...cardFor(login), account: login },
    'Run copilot login to sign in again',
  );

const limited = (ctx, login) =>
  ctx.rateLimited({ ...cardFor(login), account: login });

// The accounts shown before that this refresh couldn't read: GitHub said to slow
// down, or wasn't reached. `error` is why, or null; one signed out of since
// (not in `present`) has none.
const missedCards = (ctx, memory, { error, present, shown }) => {
  const isLimited = ctx.isCooling(provider.id);
  if (!isLimited && !error) return [];
  return [...memory.known]
    .filter(([key]) => present.has(key) && !shown.has(key))
    .map(([, { account, owner }]) => {
      const card = { ...cardFor(owner), account };
      return isLimited ? ctx.rateLimited(card) : ctx.failed(card, error);
    });
};

// The accounts whose login GitHub refused, when no other login of theirs
// worked.
const refusedCards = (ctx, memory, { cards, refused, shown }) => {
  for (const owner of refused) {
    if (
      shown.has(owner.toLowerCase()) ||
      isHiddenAccount(ctx, memory, { cards, owner, shown })
    )
      continue;
    shown.add(owner.toLowerCase());
    cards.push(
      ctx.unavailable(
        { ...cardFor(owner), account: owner },
        'Sign in to GitHub Copilot',
      ),
    );
  }
};

// The card for one account copilot-usage.ps1 answered for, or null.
const credentialManagerCard = (ctx, memory, entry) => {
  const { login, savedAt, skipped, status, usage } = entry;
  if (usage && typeof usage === 'object') {
    const parsed = parseCopilot(usage);
    return ctx.report(cardFor(parsed.account ?? login), parsed);
  }
  if (status === 401 || status === 403) {
    if (!skipped) {
      memory.refusedLogins.set(login.toLowerCase(), {
        savedAt,
        until: ctx.now() + REFUSED_MS,
      });
    }
    return signInAgain(ctx, login);
  }
  memory.incomplete = true;
  // Its token was there, but GitHub wasn't reached or had a problem.
  if (savedAt && status !== 429 && status !== 404) {
    memory.unreached = { status };
  }
  if (status !== 429) return null;
  ctx.cool(provider.id);
  return limited(ctx, login);
};

// Windows: copilot-usage.ps1 reads these accounts' tokens from Credential
// Manager and asks for their usage itself, printing only the usage. A refused
// token waits an hour: the helper is told when it was saved, and asks GitHub
// only if the login was saved again since.
const credentialManagerCards = async (ctx, memory, { shown, users }) => {
  if (users.length === 0) return [];
  const cards = [];
  const entryFor = ({ login }) => {
    const refused = memory.refusedLogins.get(login.toLowerCase());
    const waits = refused?.savedAt && ctx.now() < refused.until;
    return [GITHUB, login, ...(waits ? [refused.savedAt] : [])].join('|');
  };
  const result = await ctx.run(
    'powershell',
    [
      ...POWERSHELL_ARGS,
      ctx.helper('copilot-usage.ps1'),
      ...users.map((user) => entryFor(user)),
    ],
    { timeout: 40_000 },
  );
  const reply = result?.code === 0 ? parseJsonReply(result.stdout) : null;
  if (!reply) memory.incomplete = true;
  const accounts = Array.isArray(reply?.accounts) ? reply.accounts : [];
  for (const entry of accounts) {
    const login = String(entry?.login ?? '');
    if (!login || shown.has(login.toLowerCase())) continue;
    const card = credentialManagerCard(ctx, memory, entry);
    if (!card) continue;
    shown.add(card.owner.toLowerCase());
    cards.push(card);
  }
  return cards;
};

// One Copilot CLI account whose token Sandglass may read: from the config
// file, or off Windows from the keyring.
const cliCard = async (ctx, memory, { config, shown, user }) => {
  const plain = plaintextToken(config, user);
  const { refused, token } =
    plain || ctx.isWindows()
      ? { refused: false, token: plain }
      : await storedToken(ctx, user);
  if (refused) {
    shown.add(user.login.toLowerCase());
    return ctx.storeRefused({
      ...cardFor(user.login),
      account: user.login,
    });
  }
  if (!token) return null;
  const hash = sha256Hex(token);
  // A refused token waits an hour; its card keeps saying to sign in.
  if (ctx.now() < (memory.refusedUntil.get(hash) ?? 0)) {
    shown.add(user.login.toLowerCase());
    return signInAgain(ctx, user.login);
  }
  if (isSkipped(ctx, memory, { hash, shown }) || !ctx.claim(token)) {
    return null;
  }
  try {
    const { account, parsed } = await askLogin(ctx, memory, { hash, token });
    if (shown.has(account.toLowerCase())) return null;
    shown.add(account.toLowerCase());
    return ctx.report(cardFor(account), parsed);
  } catch (error) {
    const isLimited = error?.status === 429;
    if (!isLimited && !isAuthError(error)) return null;
    shown.add(user.login.toLowerCase());
    return isLimited ? limited(ctx, user.login) : signInAgain(ctx, user.login);
  }
};

// The Copilot CLI's accounts that no other login showed. They are read
// last, and only when needed: the keyring may ask the person to allow it.
const cliCards = async (ctx, memory, { config, shown }) => {
  const users = cliUsers(config).filter(
    (user) => !shown.has(user.login.toLowerCase()),
  );
  const cards = [];
  const elsewhere = [];
  for (const user of users) {
    // GitHub said to slow down: the other accounts wait too.
    if (ctx.isCooling(provider.id)) return cards;
    const { login: owner } = user;
    if (isHiddenAccount(ctx, memory, { cards, owner, shown })) continue;
    if (ctx.isWindows() && !plaintextToken(config, user)) {
      elsewhere.push(user);
      continue;
    }
    const card = await cliCard(ctx, memory, { config, shown, user });
    if (card) cards.push(card);
  }
  if (ctx.isCooling(provider.id)) return cards;
  cards.push(
    ...(await credentialManagerCards(ctx, memory, {
      shown,
      users: elsewhere,
    })),
  );
  return cards;
};

// Whether a token waits out its hour after a refusal; its account then counts
// as refused.
const waitsRefused = (ctx, memory, { hash, refused, token }) => {
  if (ctx.now() >= (memory.refusedUntil.get(hash) ?? 0)) return false;
  // Taken all the same, so a copy of it in WSL isn't asked instead.
  const owner = ctx.claim(token) ? memory.owners.get(hash) : null;
  if (owner) refused.add(owner);
  return true;
};

// Whose a login is, in lower case, as far as is known; else null.
const ownerOf = (memory, { name, token }) =>
  (memory.owners.get(sha256Hex(token)) ?? name)?.toLowerCase() ?? null;

// The accounts signed in to now, in lower case.
const presentOwners = (memory, { config, logins, users }) =>
  new Set(
    [
      ...users,
      ...logins.map((login) => ownerOf(memory, login)),
      ...cliUsers(config).map(({ login }) => login),
    ]
      .filter(Boolean)
      .map((owner) => owner.toLowerCase()),
  );

// Asks for each login's usage: a card in `cards` for each account that answers,
// and the names of those GitHub refused in `refused`. Returns the last error, or
// null, and the logins not asked because of it.
const askEach = async (ctx, memory, { cards, logins, refused, shown }) => {
  const open = logins.filter(
    ({ token }) =>
      !waitsRefused(ctx, memory, { hash: sha256Hex(token), refused, token }),
  );
  let last = null;
  for (const [index, { name, token }] of open.entries()) {
    const hash = sha256Hex(token);
    const owner = memory.owners.get(hash);
    // A token already used elsewhere this refresh (a copy in WSL) is skipped.
    if (
      isSkipped(ctx, memory, { hash, shown }) ||
      !ctx.claim(token) ||
      isHiddenAccount(ctx, memory, { cards, owner, shown })
    ) {
      continue;
    }
    try {
      const login = { hash, name, token };
      const { account, parsed } = await askLogin(ctx, memory, login);
      if (shown.has(account.toLowerCase())) continue;
      shown.add(account.toLowerCase());
      cards.push(ctx.report(cardFor(account), parsed));
    } catch (error) {
      last = error;
      if (!isRetryableTokenError(error)) {
        return { last, unasked: open.slice(index + 1) };
      }
      const refusedOwner = isAuthError(error) && memory.owners.get(hash);
      if (refusedOwner) refused.add(refusedOwner);
    }
  }
  return { last, unasked: [] };
};

// One card per GitHub account: every login found is asked, except a token
// already known to belong to an account shown this refresh, or one refused
// within the hour.
const askLogins = async (ctx, { config, logins, users }) => {
  const memory = memoryOf(ctx);
  memory.incomplete = ctx.isStorePaused(GH);
  memory.unreached = null;
  const cards = [];
  const shown = new Set();
  const refused = new Set();
  const asked = await askEach(ctx, memory, { cards, logins, refused, shown });
  cards.push(...(await cliCards(ctx, memory, { config, shown })));
  // A refused token waiting out its hour is an account not read either.
  memory.incomplete ||= memory.refusedUntil
    .values()
    .some((until) => ctx.now() < until);
  // A login not asked may be a refused account's other one, which works.
  const others = new Set(asked.unasked.map((login) => ownerOf(memory, login)));
  const isSure = (owner) =>
    !others.has(null) && !others.has(owner.toLowerCase());
  refusedCards(ctx, memory, {
    cards,
    refused: [...refused].filter((owner) => isSure(owner)),
    shown,
  });
  const present = presentOwners(memory, { config, logins, users });
  const error = memory.unreached;
  cards.push(...missedCards(ctx, memory, { error, present, shown }));
  if (cards.length > 0) return withIds(ctx, memory, cards);
  // Every token waits after a refusal: the card still says to sign in.
  const last = asked.last ?? (logins.length > 0 ? memory.refusal : null);
  if (!last) return null;
  if (last.status === 404) {
    return ctx.noPlan(memory.main ?? provider, 'No Copilot plan found');
  }
  if (last.status === 429) return ctx.rateLimited(memory.main ?? provider);
  return ctx.failed(memory.main ?? provider, last, 'Sign in to GitHub Copilot');
};

export const collect = async (ctx) => {
  const users = await ghUsers(ctx);
  const logins = namedLogins([
    ...(await copilotFileLogins(ctx)),
    ...(await ghLogins(ctx, users)),
  ]);
  const config = await cliConfig(ctx);
  const signedIn = { config, logins, users };
  if (!ctx.isCooling(provider.id)) return askLogins(ctx, signedIn);
  // Taken all the same, so a copy of a login in WSL isn't asked instead.
  for (const { token } of logins) ctx.claim(token);
  const memory = memoryOf(ctx);
  if (memory.known.size === 0) return ctx.rateLimited(memory.main ?? provider);
  const known = missedCards(ctx, memory, {
    error: null,
    present: presentOwners(memory, signedIn),
    shown: new Set(),
  });
  return known.map(({ owner, ...card }) => ({
    ...card,
    id: cardIdOf(memory, owner),
  }));
};
