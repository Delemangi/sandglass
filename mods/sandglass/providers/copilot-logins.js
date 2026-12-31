// The GitHub logins on this machine that may have Copilot: Copilot's own files,
// the GitHub CLI's accounts, and the Copilot CLI's. copilot.js asks for their
// usage and makes the cards.
import { ghCommands, uniqueLogins } from './shared.js';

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
export const copilotFileLogins = async (ctx) => {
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

export const ghUsers = async (ctx) => {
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
export const GH = 'gh';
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
export const ghLogins = async (ctx, users) => {
  const active = { name: null, token: await ghToken(ctx) };
  const others = await Promise.all(
    users.map(async (name) => ({ name, token: await ghToken(ctx, name) })),
  );
  return [active, ...others]
    .filter(({ token }) => token)
    .map((login) => ({ ...login, source: 'gh auth token' }));
};

// Each token once, with its account's name where any file gives it.
export const namedLogins = (logins) => {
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
export const GITHUB = 'https://github.com';

export const cliConfig = async (ctx) => {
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

export const cliUsers = (config) =>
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

export const plaintextToken = (config, user) => {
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
export const storedToken = async (ctx, user) => {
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
