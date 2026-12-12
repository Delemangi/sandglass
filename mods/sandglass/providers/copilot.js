import { parseCopilot } from '../parse.js';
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

// A standalone Copilot CLI may keep its token in the gh credential store
// instead of apps.json; it is asked only when its turn comes.
const GH_LOGIN = { source: 'gh auth token', token: null };

const ghToken = async (ctx) => {
  const result = await ctx.runFirst(ghCommands(ctx), ['auth', 'token'], {
    timeout: 10_000,
  });
  return result?.code === 0 ? String(result.stdout).trim() || null : null;
};

const collectCopilot = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const logins = ctx.tryOrder(provider.id, [
    ...(await copilotFileLogins(ctx)),
    GH_LOGIN,
  ]);

  let last = null;
  for (const login of logins) {
    const token = login.token ?? (await ghToken(ctx));
    // A token already used elsewhere this refresh (a copy in WSL) is skipped.
    if (!token || !ctx.claim(token)) continue;
    try {
      const body = await ctx.getJson(
        'https://api.github.com/copilot_internal/user',
        {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': USER_AGENT,
          'X-GitHub-Api-Version': '2025-05-01',
        },
      );
      ctx.worked(provider.id, login.source);
      return ctx.report(provider, parseCopilot(body));
    } catch (error) {
      last = error;
      if (!isRetryableTokenError(error)) break;
    }
  }

  if (!last) return null;
  if (last.status === 404) {
    return ctx.unavailable(provider, 'No Copilot plan found');
  }
  return ctx.failed(provider, last, 'Sign in to GitHub Copilot');
};

export const collect = collectCopilot;
