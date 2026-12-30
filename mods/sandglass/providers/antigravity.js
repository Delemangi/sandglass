import {
  antigravityCredits,
  antigravityPaysOn,
  antigravityTier,
  parseAntigravity,
  parseJsonReply,
} from '../parse.js';
import { agyCommands, runHelper, runHidden } from './shared.js';

export const provider = {
  icon: 'icons/antigravity.svg',
  id: 'antigravity',
  name: 'Antigravity',
  program: 'antigravity',
  tint: false,
};

// The Code Assist tier lookup identifies itself as the installed Antigravity
// CLI; this build is assumed when `agy --version` gives nothing usable.
const ANTIGRAVITY_FALLBACK_VERSION = '1.5.20';
const VERSION = /(?<version>\d{1,4}\.\d{1,4}\.\d{1,6})/u;
const PLAN_TTL_MS = 30 * 60 * 1_000;
const SIGN_IN = 'Run agy to sign in';
// What agy prints to stderr with no login. Its JSON reply only says
// "authentication failed or timed out", which a timeout also gives.
const SIGNED_OUT = /authentication required/iu;

// On Windows, agy's auto-updater starts a detached `agy --bg-updater` that
// gets a console of its own, which opens a terminal window. Herdr can't set
// environment variables, so agy runs through run-hidden.js with the updater
// turned off for these runs only; agy started by the user still updates.
const AGY_ENV = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };

const runAgy = (ctx, args, options) =>
  runHidden(ctx, { env: AGY_ENV })(agyCommands(ctx), args, options);

const agyVersion = async (ctx) => {
  const result = await runAgy(ctx, ['--version'], {
    timeout: 10_000,
  });
  const version =
    result?.code === 0
      ? VERSION.exec(String(result.stdout))?.groups.version
      : null;
  return version ?? ANTIGRAVITY_FALLBACK_VERSION;
};

// The tier and the Google AI credits, from one Code Assist lookup.
const NO_PLAN = { credits: null, plan: null };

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
    : await runHelper(
        ctx,
        [
          'antigravity-tier.js',
          version,
          ...(ctx.isStorePaused(provider.id) ? ['--no-store'] : []),
        ],
        // Room for the store's prompt and the request.
        { timeout: 45_000 },
      );
  // Null isn't kept, so a failed lookup is tried again on the next reading.
  // The helpers report most failures as { error }, with exit code 0.
  if (result?.code !== 0) return null;
  const reply = parseJsonReply(result.stdout);
  if (reply?.storeRefused) ctx.pauseStore(provider.id);
  if (!reply || reply.error) return null;
  return {
    credits: antigravityCredits(reply),
    paysOn: antigravityPaysOn(reply),
    plan: antigravityTier(reply),
  };
};

// The plan rarely changes, the credits seldom; look them up every half hour.
const PLAN = 'antigravity-plan';
export const forgetPlan = (ctx) => ctx.forget(PLAN);

const antigravityPlan = (ctx) =>
  ctx.remember(PLAN, PLAN_TTL_MS, () => lookUpAntigravityPlan(ctx));

// agy doesn't say which account it uses. A limit whose reset moved before it
// came is another account's, so the plan is looked up again.
const RESET_SLACK_MS = 10 * 60 * 1_000;
const lastResets = new WeakMap();

const isOtherAccount = (ctx, windows) => {
  const before = lastResets.get(ctx.memoryKey) ?? new Map();
  lastResets.set(
    ctx.memoryKey,
    new Map(windows.map((w) => [w.id, w.resetsAt])),
  );
  return windows.some(({ id, resetsAt }) => {
    const old = before.get(id);
    return (
      old > ctx.now() + RESET_SLACK_MS &&
      resetsAt !== null &&
      Math.abs(resetsAt - old) > RESET_SLACK_MS
    );
  });
};

const collectAntigravity = async (ctx) => {
  const result = await runAgy(
    ctx,
    ['-p', '/usage', '--output-format', 'json'],
    { timeout: 30_000 },
  );
  if (!result) return null;
  if (SIGNED_OUT.test(String(result.stderr ?? ''))) {
    return ctx.unavailable(provider, SIGN_IN);
  }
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
  if (isOtherAccount(ctx, parsed.windows)) forgetPlan(ctx);
  // Only after agy answered: the lookup reads agy's saved login, which agy
  // renews when it has expired. Run alongside, it would read the old one.
  const { credits, paysOn, plan } = (await antigravityPlan(ctx)) ?? NO_PLAN;
  return ctx.report(provider, {
    ...parsed,
    extras: credits ? [credits] : [],
    paysOn,
    plan,
  });
};

export const collect = collectAntigravity;
