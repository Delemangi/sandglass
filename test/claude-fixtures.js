// Claude Code fixtures shared by the provider tests.
import { NOW } from './fake-host.js';

export const CLAUDE_URL = 'https://api.anthropic.com/api/oauth/usage';

export const claudeLogin = (overrides = {}) => ({
  '.claude/.credentials.json': {
    claudeAiOauth: {
      accessToken: 'claude-token',
      expiresAt: NOW + 3_600_000,
      subscriptionType: 'max',
      ...overrides,
    },
  },
});

export const claudeUsage = {
  limits: [{ kind: 'session', percent: 25, resets_at: '2026-11-29T22:00:00Z' }],
};

export const claudeCache = (fetchedAtMs) => ({
  '.claude.json': {
    cachedUsageUtilization: {
      fetchedAtMs,
      utilization: { five_hour: { resets_at: null, utilization: 60 } },
    },
  },
});
