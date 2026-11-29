import { createContext, isAuthError } from './context.js';
import {
  antigravityTier,
  epochMs,
  parseAntigravity,
  parseClaude,
  parseCodex,
  parseCopilot,
  parseCursor,
  parseJsonReply,
  parseOpenCode,
} from './parse.js';

const USER_AGENT = 'herdr-sandglass/1';
// The Code Assist tier lookup identifies itself as the installed Antigravity
// CLI; this build is assumed when `agy --version` gives nothing usable.
const ANTIGRAVITY_FALLBACK_VERSION = '1.5.20';
const VERSION = /(?<version>\d{1,4}\.\d{1,4}\.\d{1,6})/u;
const CLAUDE_CACHE_MAX_AGE_MS = 2 * 60 * 60 * 1_000;
const PLAN_TTL_MS = 6 * 60 * 60 * 1_000;

const PROVIDERS = {
  antigravity: {
    icon: 'icons/antigravity.svg',
    id: 'antigravity',
    name: 'Antigravity',
    program: 'antigravity',
    tint: false,
  },
  claude: {
    icon: 'icons/claude.svg',
    id: 'claude',
    name: 'Claude',
    program: 'claude',
    tint: false,
    usageUrl: 'https://claude.ai/settings/usage',
  },
  codex: {
    icon: 'mods/sandglass/codex.svg',
    id: 'codex',
    name: 'Codex',
    program: 'codex',
    tint: false,
    usageUrl: 'https://chatgpt.com/codex/settings/usage',
  },
  copilot: {
    icon: 'icons/copilot.svg',
    id: 'copilot',
    name: 'Copilot',
    program: 'copilot',
    tint: true,
    usageUrl: 'https://github.com/settings/copilot',
  },
  cursor: {
    icon: 'icons/cursor.svg',
    id: 'cursor',
    name: 'Cursor',
    program: 'cursor',
    tint: true,
    usageUrl: 'https://cursor.com/dashboard',
  },
  opencode: {
    icon: 'icons/opencode.svg',
    id: 'opencode-go',
    name: 'OpenCode Go',
    program: 'opencode',
    tint: true,
    usageUrl: 'https://opencode.ai/auth',
  },
};

const OAUTH_TOKEN_LINE = /oauth_token:\s*(?<token>[^\s#]+)/gu;

const isRetryableTokenError = (error) =>
  isAuthError(error) || error?.status === 404;

const nodeCommands = (ctx) =>
  ctx.isWindows()
    ? [
        'node',
        'C:/Program Files/nodejs/node.exe',
        'C:/Program Files (x86)/nodejs/node.exe',
      ]
    : [
        'node',
        ctx.inHome('.local/bin/node'),
        '/opt/homebrew/bin/node',
        '/usr/local/bin/node',
        '/usr/bin/node',
      ];

const agyCommands = (ctx) =>
  ctx.isWindows()
    ? ['agy', ctx.inHome('AppData/Local/agy/bin/agy.exe')]
    : [
        'agy',
        ctx.inHome('.local/bin/agy'),
        '/opt/homebrew/bin/agy',
        '/usr/local/bin/agy',
      ];

const ghCommands = (ctx) =>
  ctx.isWindows()
    ? ['gh', 'C:/Program Files/GitHub CLI/gh.exe']
    : [
        'gh',
        '/opt/homebrew/bin/gh',
        '/usr/local/bin/gh',
        ctx.inHome('.local/bin/gh'),
      ];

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
    ...ctx.report(PROVIDERS.claude, parsed),
    note: 'Cached by Claude Code',
    updatedAt: at,
  };
};

const collectClaude = async (ctx) => {
  const provider = PROVIDERS.claude;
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

const collectCodex = async (ctx) => {
  const provider = PROVIDERS.codex;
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

const uniqueLogins = (logins) => {
  const seen = new Set();
  return logins.filter(({ token }) => {
    if (seen.has(token)) return false;
    seen.add(token);
    return true;
  });
};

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
  const provider = PROVIDERS.copilot;
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const logins = ctx.tryOrder(provider.id, [
    ...(await copilotFileLogins(ctx)),
    GH_LOGIN,
  ]);

  let last = null;
  for (const login of logins) {
    const token = login.token ?? (await ghToken(ctx));
    if (!token) continue;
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
  const provider = PROVIDERS.cursor;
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

const collectOpenCode = async (ctx) => {
  const provider = PROVIDERS.opencode;
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const result = await ctx.runFirst(
    nodeCommands(ctx),
    [ctx.helper('opencode-usage.js')],
    { timeout: 30_000 },
  );
  // Exit code 2: no OpenCode login on this machine.
  if (!result || result.code === 2) return null;
  if (result.code !== 0) {
    return ctx.unavailable(provider, 'OpenCode usage unavailable');
  }
  const body = parseJsonReply(result.stdout);
  if (!body) {
    return ctx.unavailable(provider, 'OpenCode returned invalid usage');
  }
  if (body.error) {
    if (String(body.error).includes('429')) {
      ctx.cool(provider.id);
      return ctx.rateLimited(provider);
    }
    return ctx.unavailable(provider, String(body.error).slice(0, 120));
  }
  const parsed = parseOpenCode(body);
  return parsed.windows.length === 0
    ? ctx.unavailable(provider, 'No OpenCode Go limits reported')
    : ctx.report(provider, parsed);
};

const agyVersion = async (ctx) => {
  const result = await ctx.runFirst(agyCommands(ctx), ['--version'], {
    timeout: 10_000,
  });
  const version =
    result?.code === 0
      ? VERSION.exec(String(result.stdout))?.groups.version
      : null;
  return version ?? ANTIGRAVITY_FALLBACK_VERSION;
};

const lookUpAntigravityPlan = async (ctx) => {
  const version = await agyVersion(ctx);
  const result = ctx.isWindows()
    ? await ctx.run(
        'powershell',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          ctx.helper('antigravity-tier.ps1'),
          version,
        ],
        { timeout: 15_000 },
      )
    : await ctx.runFirst(
        nodeCommands(ctx),
        [ctx.helper('antigravity-tier.js'), version],
        { timeout: 20_000 },
      );
  return result?.code === 0
    ? antigravityTier(parseJsonReply(result.stdout))
    : null;
};

// The plan and CLI version rarely change; look them up every few hours.
const antigravityPlan = (ctx) =>
  ctx.remember('antigravity-plan', PLAN_TTL_MS, () =>
    lookUpAntigravityPlan(ctx),
  );

const collectAntigravity = async (ctx) => {
  const provider = PROVIDERS.antigravity;
  const [result, plan] = await Promise.all([
    ctx.runFirst(
      agyCommands(ctx),
      ['-p', '/usage', '--output-format', 'json'],
      {
        timeout: 30_000,
      },
    ),
    antigravityPlan(ctx),
  ]);
  if (!result) return null;
  if (result.code !== 0) {
    return ctx.unavailable(
      provider,
      `Antigravity CLI failed (exit ${result.code})`,
    );
  }
  const parsed = parseAntigravity(result.stdout);
  if (parsed.error) {
    return ctx.unavailable(provider, `Usage unavailable (${parsed.error})`);
  }
  if (parsed.windows.length === 0) return null;
  return ctx.report(provider, { ...parsed, plan });
};

const QUICK = [
  [PROVIDERS.claude, collectClaude],
  [PROVIDERS.codex, collectCodex],
  [PROVIDERS.copilot, collectCopilot],
  [PROVIDERS.cursor, collectCursor],
  [PROVIDERS.opencode, collectOpenCode],
];
const SLOW = [[PROVIDERS.antigravity, collectAntigravity]];

// A collector that throws is treated like one with nothing to show.
const settle = async (job) => {
  try {
    return await job();
  } catch {
    return null;
  }
};

// The provider's usage page by id, so cached cards link too.
export const usageUrlOf = (id) =>
  Object.values(PROVIDERS).find((p) => p.id === id)?.usageUrl ?? null;

export const createCollectors = (host) => {
  const ctx = createContext(host);
  return {
    // Providers whose CLI is not installed are not asked at all.
    collectAll: async ({ slow = true } = {}) => {
      const missing = await ctx.missingPrograms();
      const isInstalled = (provider) => !missing.has(provider.program);
      const all = slow ? [...QUICK, ...SLOW] : QUICK;
      const jobs = all
        .filter(([provider]) => isInstalled(provider))
        .map(([, collect]) => settle(() => collect(ctx)));
      const results = await Promise.all(jobs);
      return {
        providers: results.filter(Boolean),
        uninstalled: [...QUICK, ...SLOW]
          .map(([provider]) => provider)
          .filter((provider) => !isInstalled(provider))
          .map((provider) => provider.id),
      };
    },
    collectAntigravity: () => collectAntigravity(ctx),
    collectClaude: () => collectClaude(ctx),
    collectCodex: () => collectCodex(ctx),
    collectCopilot: () => collectCopilot(ctx),
    collectCursor: () => collectCursor(ctx),
    collectOpenCode: () => collectOpenCode(ctx),
  };
};
