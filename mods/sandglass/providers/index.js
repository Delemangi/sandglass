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
    // cards should go at once.
    collectAll: async ({ slow = true } = {}) => {
      const missing = await ctx.missingPrograms();
      const { hide } = ctx.settings();
      const isWanted = ({ provider }) =>
        !missing.has(provider.program) &&
        !hide.has(provider.program) &&
        !hide.has(provider.id);
      const jobs = (slow ? ALL : QUICK)
        .filter((entry) => isWanted(entry))
        .map(({ collect }) => settle(() => collect(ctx)));
      const results = await Promise.all(jobs);
      return {
        providers: results.flat().filter((p) => p && !hide.has(p.id)),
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
  };
};
