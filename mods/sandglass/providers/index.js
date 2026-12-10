import { createContext } from '../context.js';
import * as antigravity from './antigravity.js';
import * as claude from './claude.js';
import * as codex from './codex.js';
import * as copilot from './copilot.js';
import * as cursor from './cursor.js';
import * as opencode from './opencode.js';

// Asked on every refresh.
const QUICK = [claude, codex, copilot, cursor, opencode];
// Asked on slow refreshes only.
const SLOW = [antigravity];
const ALL = [...QUICK, ...SLOW];

// A collector that throws is treated like one with nothing to show.
const settle = async (job) => {
  try {
    return await job();
  } catch {
    return null;
  }
};

// The provider's usage page by card id ("claude-2" is a Claude profile), so
// cached cards link too.
export const usageUrlOf = (id) =>
  ALL.find(
    ({ provider }) => id === provider.id || id?.startsWith(`${provider.id}-`),
  )?.provider.usageUrl ?? null;

export const createCollectors = (host) => {
  const ctx = createContext(host);
  return {
    // Providers whose CLI is not installed, or that the settings hide, are
    // not asked at all. `removed` names the card ids and programs whose
    // cards should go at once. `onStart` gets the programs about to be
    // asked, and `onResult` each one's cards as soon as it answers.
    collectAll: async ({ onResult, onStart, slow = true } = {}) => {
      const missing = await ctx.missingPrograms();
      const { hide } = ctx.settings();
      // A CLI installed only elsewhere (Claude Code in WSL, with Herdr on
      // Windows) still counts when the settings point at its profile folders.
      const configured = (program) => (ctx.settings()[program]?.length ?? 0) > 0;
      const isWanted = ({ provider }) =>
        (!missing.has(provider.program) || configured(provider.program)) &&
        !hide.has(provider.program) &&
        !hide.has(provider.id);
      const asked = (slow ? ALL : QUICK).filter((entry) => isWanted(entry));
      onStart?.(asked.map(({ provider }) => provider.program));
      const jobs = asked.map(async ({ collect, provider }) => {
        const cards = [await settle(() => collect(ctx))]
          .flat()
          .filter((p) => p && !hide.has(p.id));
        onResult?.(provider.program, cards);
        return cards;
      });
      const results = await Promise.all(jobs);
      return {
        providers: results.flat(),
        removed: [
          ...ALL.filter((entry) => !isWanted(entry)).map(
            ({ provider }) => provider.program,
          ),
          ...hide,
        ],
      };
    },
    collectAntigravity: () => antigravity.collect(ctx),
    collectClaude: () => claude.collect(ctx),
    collectCodex: () => codex.collect(ctx),
    collectCopilot: () => copilot.collect(ctx),
    collectCursor: () => cursor.collect(ctx),
    collectOpenCode: () => opencode.collect(ctx),
    // Has Claude Code renew a profile's login; see renewLogin.
    renewClaude: (dir) => claude.renewLogin(ctx, dir),
  };
};
