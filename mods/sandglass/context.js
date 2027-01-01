import { backAt } from './format.js';
import { isCardHidden } from './options.js';
import { sha256Hex } from './sha256.js';
import { toLinuxPath } from './wsl.js';

// host = { appHome, cardId?, exec, fetch, guest?, home, keep?, knownAgents?,
//   now, platform, readTextFile, recall?, settings? }
// `guest()` is the WSL distribution Herdr itself works in, if any: `home`, `exec`
// and `platform` are then the distribution's, and `appHome` is on Windows.
const MOD_DIR = 'mods/sandglass';
const MINUTE_MS = 60 * 1_000;
// How long a provider that answers 429 is left alone, longer each time in a
// row; the refresh button only has to wait out the first pause.
const COOLDOWNS_MS = [5, 10, 20, 40, 60].map((minutes) => minutes * MINUTE_MS);
// A 429 this soon after a pause ended is one in a row.
const IN_A_ROW_MS = 15 * MINUTE_MS;
// This many in a row is no passing limit.
const KEEPS_REFUSING = 3;
// How long a login in the OS store is left alone once its read was refused.
// Long enough to answer the store's prompt.
const STORE_TIMEOUT_MS = 25_000;
const SEARCH_TIMEOUT_MS = 5_000;
const STORE_PAUSE_MS = 60 * 60 * 1_000;
// `security`'s exit code for an item that isn't there.
export const KEYCHAIN_NO_ITEM = 44;
// secret-tool says the same for a missing item and a dismissed prompt, but only a
// prompt (or a locked keyring) takes this long; a quicker answer is looked into.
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

// Files read through Herdr, which answers null for a missing one and throws for
// one it can't read.
const createFiles = (host) => {
  const readText = async (file) => {
    try {
      return await host.readTextFile(file);
    } catch {
      return null;
    }
  };
  return {
    readJson: async (file) => {
      const text = await readText(file);
      return text ? parseJson(text) : null;
    },
    // A login file's JSON, and whether there is surely no such file.
    readLogin: async (file) => {
      try {
        const text = await host.readTextFile(file);
        return { gone: text === null, json: text ? parseJson(text) : null };
      } catch {
        return { gone: false, json: null };
      }
    },
    readText,
  };
};

// The macOS Keychain or Linux keyring, which may ask the person before it hands
// over a login. An item they refused is left alone for an hour, or until the
// panel's refresh button.
const createStore = ({ host, now, run }) => {
  // Refused items, until when.
  const pauses = new Map();
  const isStorePaused = (key) => now() < (pauses.get(key) ?? 0);
  const pauseStore = (key) => pauses.set(key, now() + STORE_PAUSE_MS);
  // Whether the keyring has an item it didn't hand over: `search` finds a locked
  // one without asking the person (also in keyring.js, for the Node helpers).
  const isLockedAway = async (command, [, ...attributes]) => {
    const found = await run(command, ['search', ...attributes], {
      timeout: SEARCH_TIMEOUT_MS,
    });
    return Boolean(String(found?.stdout ?? '').trim());
  };
  return {
    isStorePaused,
    pauseStore,
    // Reads one login with `security` or secret-tool: { refused, text }.
    // `text` is '' when there is none and null when nothing answered.
    readStore: async ([command, args]) => {
      const key = args.join(' ');
      if (isStorePaused(key)) return { refused: true, text: null };
      const started = now();
      const result = await run(command, args, { timeout: STORE_TIMEOUT_MS });
      if (result?.code === 0) {
        return { refused: false, text: String(result.stdout).trim() };
      }
      const refused =
        host.platform() === 'macos'
          ? result?.code !== KEYCHAIN_NO_ITEM
          : now() - started >= PROMPT_MS ||
            (result !== null && (await isLockedAway(command, args)));
      if (refused) pauseStore(key);
      return { refused, text: result ? '' : null };
    },
    resumeStores: () => pauses.clear(),
  };
};

// Where the pauses are kept across restarts: card ids and times, no login.
const COOLDOWNS_KEY = 'sandglass.cooldowns';

// The pauses kept, but for malformed ones and any from the future (the clock
// was set back).
const keptCooldowns = (text, now) => {
  const entries = Object.entries(parseJson(text ?? '') ?? {}).filter(
    ([, entry]) =>
      [entry?.since, entry?.times, entry?.until].every((n) =>
        Number.isFinite(n),
      ) &&
      entry.since <= now &&
      entry.until - entry.since <= COOLDOWNS_MS.at(-1),
  );
  return new Map(entries);
};

// Which providers answered 429, by card id: since when each is left alone,
// until when, and how many times in a row it was. Kept across restarts, so
// restarting Herdr doesn't ask a provider that said to wait.
const createCooldowns = ({ host, now }) => {
  let loaded = null;
  const all = () => {
    loaded ??= keptCooldowns(host.recall?.(COOLDOWNS_KEY), now());
    return loaded;
  };
  const save = () => {
    const counted = [...all()].filter(
      ([, { until }]) => now() - until < IN_A_ROW_MS,
    );
    host.keep?.(COOLDOWNS_KEY, JSON.stringify(Object.fromEntries(counted)));
  };
  return {
    cool: (id) => {
      const last = all().get(id);
      const isInARow = last && now() - last.until < IN_A_ROW_MS;
      const times = isInARow ? last.times + 1 : 1;
      const pause = COOLDOWNS_MS[Math.min(times, COOLDOWNS_MS.length) - 1];
      all().set(id, { since: now(), times, until: now() + pause });
      save();
    },
    coolingUntil: (id) => {
      const until = all().get(id)?.until ?? 0;
      return now() < until ? until : null;
    },
    // Whether it has answered nothing but 429 for a while.
    keepsRefusing: (id) => (all().get(id)?.times ?? 0) >= KEEPS_REFUSING,
    // The person asks: only the first, short pause still counts.
    shortenCooldowns: () => {
      if (all().size === 0) return;
      for (const entry of all().values()) {
        entry.until = Math.min(entry.until, entry.since + COOLDOWNS_MS[0]);
      }
      save();
    },
  };
};

// The cards collectors return: with a reading, or saying what is wrong.
const createCards = ({ coolingUntil, now }) => {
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

  // Nothing the person can do about it, so no "!" on the status bar (strip.js).
  const waiting = (provider, message) => ({
    ...unavailable(provider, message),
    waiting: true,
  });

  const rateLimited = (provider) => {
    const until = coolingUntil(provider.id);
    return waiting(
      provider,
      until
        ? `Rate limited; next try at ${backAt(until, now())}`
        : 'Rate limited; retrying shortly',
    );
  };

  // Failed without saying why, maybe for want of a network: asked again soon
  // when another provider surely wasn't reached (reader.js).
  const unclear = (provider, message) => ({
    ...unavailable(provider, message),
    unclear: true,
  });

  // The login has no plan (left), so its last limits count no more (state.js).
  const noPlan = (provider, message) => ({
    ...unavailable(provider, message),
    planless: true,
  });

  return { noPlan, rateLimited, report, unavailable, unclear, waiting };
};

// `ctx` for one refresh. `seen` holds the SHA-256 of each token used in it, in
// memory only, so one login copied to several places (Windows and WSL) is
// asked once. Each refresh has its own, as the panel and its dialog can
// refresh at the same time; everything else stays shared.
// `later(job)`, when given, runs a slow lookup without holding the card up.
export const forRefresh = (ctx, seen, later = null) => ({
  ...ctx,
  // Whether `token` is still free this refresh; takes it when it is.
  claim: (token) => {
    if (!token) return true;
    const hash = sha256Hex(String(token));
    if (seen.has(hash)) return false;
    seen.add(hash);
    return true;
  },
  later,
});

export const createContext = (host) => {
  // Per provider, where the last accepted login came from (a file path or a
  // command), never the token itself.
  const sources = new Map();
  const remembered = new Map();
  const now = () => host.now();
  const { cool, coolingUntil, keepsRefusing, shortenCooldowns } =
    createCooldowns({ host, now });
  const { noPlan, rateLimited, report, unavailable, unclear, waiting } =
    createCards({ coolingUntil, now });
  const isWindows = () => host.platform() === 'windows';
  const inHome = (...parts) =>
    joinPath(trimSlashes(String(host.home()).replaceAll('\\', '/')), ...parts);
  const guest = () => host.guest?.() ?? null;
  // This machine's own form of a path that may be Windows'.
  const local = (path) => (guest() ? toLinuxPath(path, guest()) : path);
  // A folder from the settings: "~/..." is under the home folder.
  const expand = (dir) => {
    const path = trimSlashes(dir.replaceAll('\\', '/'));
    if (path === '~') return inHome();
    return path.startsWith('~/') ? inHome(path.slice(2)) : local(path);
  };

  const run = async (command, args, options) => {
    try {
      return await host.exec(command, args, options);
    } catch {
      return null;
    }
  };

  return {
    ...createFiles(host),
    ...createStore({ host, now, run }),

    // Outside a refresh every token is free; see forRefresh.
    claim: () => true,

    cool,

    // Tells that a card isn't wanted any more, so one kept from before goes at
    // once; index.js gives each refresh its own.
    drop: () => null,
    // The same for a card in WSL whose login is a copy of one already read.
    dropCopy: () => null,
    expand,

    failed: (provider, error, signIn) => {
      if (isAuthError(error)) return unavailable(provider, signIn);
      if (error?.status === 429) {
        cool(provider.id);
        return rateLimited(provider);
      }
      return {
        ...unavailable(provider, `Usage unavailable (${reason(error)})`),
        // Never reached the provider: asked again soon (reader.js).
        offline: !error?.status,
      };
    },

    // The login folders found last, by CLI (profiles.js).
    folders: new Map(),

    // Drops an answer kept by `remember`.
    forget: (key) => remembered.delete(key),

    getJson: async (url, headers, options = {}) => {
      const response = await host.fetch(url, { ...options, headers });
      const body = await readBody(response);
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      // Not the provider's answer: a proxy's page, or a sign-in page's.
      if (body === null) throw new Error('not JSON');
      return body;
    },

    guest,
    helper: (name) => local(joinPath(host.appHome(), MOD_DIR, name)),
    // In place of asking for a card the settings hide: a card to stand for it,
    // so its login still counts as seen (a copy in WSL, the desktop app's);
    // collectAll drops it. Null for a card that shows.
    hiddenCard: (card) => {
      const id = host.cardId?.(card.id) ?? card.id;
      const { hide } = readSettings(host.settings?.());
      return isCardHidden({ ...card, id }, hide)
        ? unavailable(card, 'Hidden')
        : null;
    },
    inHome,
    isCooling: (id) => coolingUntil(id) !== null,

    isWindows,

    // A short text kept across restarts (never a token), read with recall.
    keep: (key, value) => host.keep?.(key, value),

    keepsRefusing,

    // This context's own key for what providers remember, the same in every
    // refresh.
    memoryKey: {},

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

    noPlan,
    now,
    platform: () => host.platform(),
    rateLimited,
    recall: (key) => host.recall?.(key) ?? null,

    // An answer `remember` still keeps, or null.
    recallNow: (key) => {
      const kept = remembered.get(key);
      return kept && now() < kept.until ? kept.value : null;
    },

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

    run,

    runFirst: async (commands, args, options) => {
      for (const command of commands) {
        const result = await run(command, args, options);
        if (result) return result;
      }
      return null;
    },

    settings: () => readSettings(host.settings?.()),

    shortenCooldowns,

    // For a card whose login the person's Keychain or keyring kept back.
    storeRefused: (provider) =>
      unavailable(
        provider,
        host.platform() === 'macos'
          ? 'Allow Keychain access, then refresh'
          : 'Unlock the keyring, then refresh',
      ),

    // Logins to try in order: the source that last worked first.
    tryOrder: (id, logins) => {
      const source = sources.get(id);
      return logins.toSorted(
        (a, b) => Number(b.source === source) - Number(a.source === source),
      );
    },

    unavailable,

    unclear,

    // Tells that a card's login couldn't be read this time, so the card stays
    // a while, also one without readings.
    unread: () => null,
    waiting,
    // A helper's path for a program of Windows'.
    windowsHelper: (name) => joinPath(host.appHome(), MOD_DIR, name),

    worked: (id, source) => sources.set(id, source),
  };
};
