import { isAuthError } from '../context.js';
import { parseCopilot } from '../parse.js';
import { sha256Hex } from '../sha256.js';
import {
  ghCommands,
  isRetryableTokenError,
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

const OAUTH_TOKEN_LINE = /oauth_token:\s*(?<token>[^\s#]+)/gu;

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
    for (const entry of Object.values(apps)) {
      if (entry?.oauth_token) {
        logins.push({ source: file, token: String(entry.oauth_token) });
      }
    }
    break;
  }
  const hostFiles = [
    ctx.inHome('AppData/Roaming/GitHub CLI/hosts.yml'),
    ctx.inHome('.config/gh/hosts.yml'),
  ];
  const texts = await Promise.all(hostFiles.map((file) => ctx.readText(file)));
  for (const [index, text] of texts.entries()) {
    const matches = text ? text.matchAll(OAUTH_TOKEN_LINE) : [];
    for (const match of matches) {
      logins.push({ source: hostFiles[index], token: match.groups.token });
    }
  }
  return uniqueLogins(logins);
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
    text ? Array.from(text.matchAll(GH_USER_LINE), (m) => m.groups.user) : [],
  );
  return [...new Set(users)];
};

const ghToken = async (ctx, user = null) => {
  const args = user ? ['auth', 'token', '--user', user] : ['auth', 'token'];
  const result = await ctx.runFirst(ghCommands(ctx), args, {
    timeout: 10_000,
  });
  return result?.code === 0 ? String(result.stdout).trim() || null : null;
};

// Every gh account's token (a standalone Copilot CLI may keep its token in
// gh's credential store instead of apps.json), the active one first.
const ghLogins = async (ctx) => {
  const users = await ghUsers(ctx);
  const tokens = [
    await ghToken(ctx),
    ...(await Promise.all(users.map((user) => ghToken(ctx, user)))),
  ];
  return tokens
    .filter(Boolean)
    .map((token) => ({ source: 'gh auth token', token }));
};

// Per collector, in memory only: which account each token belongs to and
// when a refused token may be tried again (by the token's SHA-256), so a
// second token of an account already shown is not asked again; the last
// refusal, for the card while every token waits; and the first account
// shown, whose card keeps the id "copilot".
const memories = new WeakMap();
const memoryOf = (ctx) => {
  if (!memories.has(ctx)) {
    memories.set(ctx, {
      owners: new Map(),
      primary: null,
      refusal: null,
      refusedUntil: new Map(),
    });
  }
  return memories.get(ctx);
};
const REFUSED_MS = 60 * 60 * 1_000;

const NOT_ID_CHARACTERS = /[^\da-z]+/gu;

// "copilot" for the first account shown, "copilot-<login>" for the others,
// so a card keeps its id (and its place) across refreshes.
const cardFor = (memory, account) => {
  memory.primary ??= account;
  const slug = account.toLowerCase().replaceAll(NOT_ID_CHARACTERS, '-');
  return {
    ...provider,
    id: account === memory.primary ? provider.id : `${provider.id}-${slug}`,
  };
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
    (owner !== undefined && shown.has(owner)) ||
    ctx.now() < (memory.refusedUntil.get(hash) ?? 0)
  );
};

// Asks for one token's usage and notes whose it is; a refusal is noted too.
const askLogin = async (ctx, memory, { hash, token }) => {
  try {
    const parsed = parseCopilot(await askCopilot(ctx, token));
    const account = parsed.account ?? `token ${hash.slice(0, 8)}`;
    memory.owners.set(hash, account);
    return { account, parsed };
  } catch (error) {
    if (isAuthError(error)) {
      memory.refusedUntil.set(hash, ctx.now() + REFUSED_MS);
      memory.refusal = error;
    }
    throw error;
  }
};

// One card per GitHub account: every login found is asked, except a token
// already known to belong to an account shown this refresh, or one refused
// within the hour.
const collectCopilot = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const memory = memoryOf(ctx);
  const logins = uniqueLogins([
    ...(await copilotFileLogins(ctx)),
    ...(await ghLogins(ctx)),
  ]);

  const cards = [];
  const shown = new Set();
  let last = null;
  for (const { token } of logins) {
    const hash = sha256Hex(token);
    // A token already used elsewhere this refresh (a copy in WSL) is skipped.
    if (isSkipped(ctx, memory, { hash, shown }) || !ctx.claim(token)) continue;
    try {
      const { account, parsed } = await askLogin(ctx, memory, { hash, token });
      if (shown.has(account)) continue;
      shown.add(account);
      cards.push(ctx.report(cardFor(memory, account), parsed));
    } catch (error) {
      last = error;
      if (!isRetryableTokenError(error)) break;
    }
  }

  if (cards.length > 0) return cards;
  // Every token waits after a refusal: the card still says to sign in.
  last ??= logins.length > 0 ? memory.refusal : null;
  if (!last) return null;
  if (last.status === 404) {
    return ctx.unavailable(provider, 'No Copilot plan found');
  }
  return ctx.failed(provider, last, 'Sign in to GitHub Copilot');
};

export const collect = collectCopilot;
