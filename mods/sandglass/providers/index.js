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

// The provider's usage page by id, so cached cards link too.
export const usageUrlOf = (id) =>
  ALL.find(({ provider }) => provider.id === id)?.provider.usageUrl ?? null;

export const createCollectors = (host) => {
  const ctx = createContext(host);
  return {
    // Providers whose CLI is not installed are not asked at all.
    collectAll: async ({ slow = true } = {}) => {
      const missing = await ctx.missingPrograms();
      const isInstalled = ({ provider }) => !missing.has(provider.program);
      const jobs = (slow ? ALL : QUICK)
        .filter((entry) => isInstalled(entry))
        .map(({ collect }) => settle(() => collect(ctx)));
      const results = await Promise.all(jobs);
      return {
        providers: results.filter(Boolean),
        uninstalled: ALL.filter((entry) => !isInstalled(entry)).map(
          ({ provider }) => provider.id,
        ),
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
