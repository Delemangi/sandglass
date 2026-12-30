import { sha256Hex } from './sha256.js';

// host = { appHome, exec, fetch, home, knownAgents?, now, platform,
//   readTextFile, settings? }
const MOD_DIR = 'mods/sandglass';
const COOLDOWN_MS = 5 * 60 * 1_000;
// How long a login in the OS store is left alone once its read was refused.
const STORE_PAUSE_MS = 60 * 60 * 1_000;
// `security`'s exit code for an item that isn't there.
const KEYCHAIN_NO_ITEM = 44;
// secret-tool says the same for a missing item and a dismissed prompt, but
// only a prompt (or a locked keyring) takes this long.
const PROMPT_MS = 2_000;

const REPEATED_SLASHES = /\/{2,}/gu;

const isAuthError = (error) => error?.status === 401 || error?.status === 403;

const reason = (error) =>
  error?.status ? `HTTP ${error.status}` : 'network error';

// Keeps a leading `//`, as in `//wsl.localhost/Ubuntu/home/me`.
const joinPath = (...parts) => {
  const path = parts.filter(Boolean).join('/');
  const unc = path.startsWith('//') ? '/' : '';
  return unc + path.replaceAll(REPEATED_SLASHES, '/');
};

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

const isText = (value) => typeof value === 'string' && value.trim() !== '';

// The layout block's props, checked:
//   { claude: [{ dir, label? }], codex: [{ dir, label? }],
//     hide: ["cursor", "claude-3"], wsl: false }
const profileList = (value) =>
  (Array.isArray(value) ? value : [])
    .filter((entry) => isText(entry?.dir))
    .map((entry) => ({
      dir: entry.dir.trim(),
      label: isText(entry.label) ? entry.label.trim() : null,
    }));

export const readSettings = (props) => ({
  claude: profileList(props?.claude),
  codex: profileList(props?.codex),
  hide: new Set((Array.isArray(props?.hide) ? props.hide : []).filter(isText)),
  // Logins inside running WSL distributions are read unless this is false.
  wsl: props?.wsl !== false,
});

export { isAuthError };

// `used` is shared by the contexts of one collector (Windows and each WSL
// home): `used.seen` holds the SHA-256 of each token used in the current
// refresh, in memory only, so one login copied to several places is asked
// once.
export const createContext = (host, used = null) => {
  const claims = used ?? { seen: null };
  const cooling = new Map();
  // Per provider, where the last accepted login came from (a file path or a
  // command), never the token itself.
  const sources = new Map();
  const remembered = new Map();
  const now = () => host.now();
  const isWindows = () => host.platform() === 'windows';
  const inHome = (...parts) =>
    joinPath(trimSlashes(String(host.home()).replaceAll('\\', '/')), ...parts);
  // A folder from the settings: "~/..." is under the home folder.
  const expand = (dir) => {
    const path = dir.replaceAll('\\', '/');
    if (path === '~') return inHome();
    return path.startsWith('~/') ? inHome(path.slice(2)) : trimSlashes(path);
  };

  // `account` names the login a card belongs to (an email, a team, a
  // username); the card shows it under the provider's name.
  const report = (provider, parsed) => ({
    ...provider,
    account: parsed?.account ?? provider.account ?? null,
    extras: parsed?.extras ?? [],
    message: null,
    note: parsed?.note ?? null,
    // A lane with no window of its own (unused or unlimited) has room left.
    openLane: parsed?.openLane === true,
    // Credits or extra usage take over once a limit is empty.
    paysOn: parsed?.paysOn === true,
    plan: parsed?.plan ?? null,
    stale: false,
    status: 'ok',
    updatedAt: now(),
    windows: parsed?.windows ?? [],
  });

  const unavailable = (provider, message) => ({
    ...provider,
    extras: [],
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

  // Items of the OS store whose read was refused, until when.
  const storePauses = new Map();

  return {
    // Whether `token` is still free this refresh; takes it when it is.
    claim: (token) => {
      if (!token || !claims.seen) return true;
      const hash = sha256Hex(String(token));
      if (claims.seen.has(hash)) return false;
      claims.seen.add(hash);
      return true;
    },

    cool,

    expand,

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

    // Herdr program keys whose CLI Herdr reports as not installed. Empty when
    // Herdr cannot tell, so nothing is hidden by mistake.
    missingPrograms: async () => {
      try {
        const agents = (await host.knownAgents?.()) ?? [];
        return new Set(agents.filter((a) => !a.installed).map((a) => a.key));
      } catch {
        return new Set();
      }
    },
    now,
    platform: () => host.platform(),
    rateLimited,

    readJson: async (file) => {
      const text = await readText(file);
      return text ? parseJson(text) : null;
    },

    // Reads one login from the macOS Keychain or, with secret-tool, the Linux
    // Secret Service: its text, or '' when there is none. Either may ask the
    // person first. After a refusal or no answer the item isn't read again for
    // an hour, or until the person refreshes, and the reply is null.
    readStore: async ([command, args]) => {
      const key = args.join(' ');
      if (now() < (storePauses.get(key) ?? 0)) return null;
      const started = now();
      const result = await run(command, args, { timeout: 10_000 });
      if (result?.code === 0) return String(result.stdout).trim();
      const refused =
        host.platform() === 'macos'
          ? result?.code !== KEYCHAIN_NO_ITEM
          : now() - started >= PROMPT_MS;
      if (refused) storePauses.set(key, now() + STORE_PAUSE_MS);
      return refused || !result ? null : '';
    },
    readText,

    // A slow answer kept for `ttlMs`, which may depend on the answer;
    // failures (null) are not kept.
    remember: async (key, ttlMs, load) => {
      const kept = remembered.get(key);
      if (kept && now() < kept.until) return kept.value;
      const value = await load();
      if (value === null || value === undefined) {
        remembered.delete(key);
      } else {
        const ttl = typeof ttlMs === 'function' ? ttlMs(value) : ttlMs;
        remembered.set(key, { until: now() + ttl, value });
      }
      return value ?? null;
    },

    report,

    resumeStores: () => storePauses.clear(),

    run,

    runFirst: async (commands, args, options) => {
      for (const command of commands) {
        const result = await run(command, args, options);
        if (result) return result;
      }
      return null;
    },

    settings: () => readSettings(host.settings?.()),

    // Logins to try in order: the source that last worked first.
    tryOrder: (id, logins) => {
      const source = sources.get(id);
      return logins.toSorted(
        (a, b) => Number(b.source === source) - Number(a.source === source),
      );
    },

    unavailable,

    worked: (id, source) => sources.set(id, source),
  };
};
