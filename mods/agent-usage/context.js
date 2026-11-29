// The collectors' view of the machine: file and command access through `host`,
// the 429 cooldowns, and the shapes of a provider report. Everything that
// touches the machine goes through `host`, so the collectors can be tested with
// plain Node:
//   host = { appHome, exec, fetch, home, now, platform, readTextFile }

const MOD_DIR = 'mods/agent-usage';
const COOLDOWN_MS = 5 * 60 * 1_000;

const REPEATED_SLASHES = /\/{2,}/gu;

const isAuthError = (error) => error?.status === 401 || error?.status === 403;

const reason = (error) =>
  error?.status ? `HTTP ${error.status}` : 'network error';

const joinPath = (...parts) =>
  parts.filter(Boolean).join('/').replaceAll(REPEATED_SLASHES, '/');

const trimSlashes = (text) => {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end--;
  return text.slice(0, end);
};

const readBody = async (response) => {
  try {
    return await response.json();
  } catch {
    return null;
  }
};

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export { isAuthError };

export const createContext = (host) => {
  const cooling = new Map();
  const now = () => host.now();
  const isWindows = () => host.platform() === 'windows';
  const inHome = (...parts) =>
    joinPath(trimSlashes(String(host.home()).replaceAll('\\', '/')), ...parts);

  const report = (provider, parsed) => ({
    ...provider,
    message: null,
    note: parsed?.note ?? null,
    plan: parsed?.plan ?? null,
    stale: false,
    status: 'ok',
    updatedAt: now(),
    windows: parsed?.windows ?? [],
  });

  const unavailable = (provider, message) => ({
    ...provider,
    message,
    note: null,
    plan: null,
    stale: false,
    status: 'unavailable',
    updatedAt: now(),
    windows: [],
  });

  const rateLimited = (provider) =>
    unavailable(provider, 'Rate limited; retrying shortly');

  const cool = (id) => cooling.set(id, now() + COOLDOWN_MS);

  const readText = async (file) => {
    try {
      return await host.readTextFile(file);
    } catch {
      return null;
    }
  };

  const run = async (command, args, options) => {
    try {
      return await host.exec(command, args, options);
    } catch {
      return null;
    }
  };

  return {
    cool,

    // The shared answer to a failed usage request; 429 starts the cooldown.
    failed: (provider, error, signIn) => {
      if (isAuthError(error)) return unavailable(provider, signIn);
      if (error?.status === 429) {
        cool(provider.id);
        return rateLimited(provider);
      }
      return unavailable(provider, `Usage unavailable (${reason(error)})`);
    },

    getJson: async (url, headers, options = {}) => {
      const response = await host.fetch(url, { ...options, headers });
      const body = await readBody(response);
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return body;
    },

    helper: (name) => joinPath(host.appHome(), MOD_DIR, name),
    inHome,

    isCooling: (id) => {
      if (now() < (cooling.get(id) ?? 0)) return true;
      cooling.delete(id);
      return false;
    },

    isWindows,
    now,
    platform: () => host.platform(),
    rateLimited,

    readJson: async (file) => {
      const text = await readText(file);
      return text ? parseJson(text) : null;
    },

    readText,
    report,
    run,

    // The first command that starts, or null when none is installed.
    runFirst: async (commands, args, options) => {
      for (const command of commands) {
        const result = await run(command, args, options);
        if (result) return result;
      }
      return null;
    },

    unavailable,
  };
};
