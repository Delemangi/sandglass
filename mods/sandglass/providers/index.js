import { createContext, forRefresh } from '../context.js';
import { isCardHidden, onlyCard } from '../options.js';
import { parseJsonReply } from '../parse/common.js';
import {
  isDuplicate,
  NOT_FOUND,
  parseWslHomes,
  showsAccount,
  wslArgs,
  wslCard,
  wslCardId,
  wslPlaces,
} from '../wsl.js';
import * as antigravity from './antigravity.js';
import * as claude from './claude.js';
import * as codex from './codex.js';
import * as copilot from './copilot.js';
import * as cursor from './cursor.js';
import * as opencode from './opencode.js';
import { forgetProfiles } from './profiles.js';
import { runHelper } from './shared.js';

// Asked on every refresh.
const QUICK = [claude, codex, copilot, cursor, opencode];
// Asked on slow refreshes only.
const SLOW = [antigravity];
const ALL = [...QUICK, ...SLOW];

const WSL_ABSENT_MS = 60 * 60 * 1_000;

// Every provider, for the settings page.
export const providerKinds = ALL.map(({ provider }) => provider);

// A collector that throws is treated like one with nothing to show.
const settle = async (job) => {
  try {
    return await job();
  } catch {
    return null;
  }
};

// A collector's cards, if any.
const settleCards = async (job) => [await settle(job)].flat().filter(Boolean);

// Whether a card of one provider, from Windows or WSL, is shown: not one the
// settings hide, nor one meant only for a provider without any other card (of
// several such, the first is).
const shownAmong = (cards, hide) => {
  const others = cards.filter((card) => !card.lastResort);
  const kept = new Set(others.length > 0 ? others : cards.slice(0, 1));
  return (card) => kept.has(card) && !isCardHidden(card, hide);
};

// The provider's usage page by card id ("claude-2" is a Claude profile), so
// cached cards link too.
export const usageUrlOf = (id) =>
  ALL.find(
    ({ provider }) => id === provider.id || id?.startsWith(`${provider.id}-`),
  )?.provider.usageUrl ?? null;

// A WSL distribution as a machine of its own: its files through
// `//wsl.localhost`, its programs through wsl.exe, as Linux. The tokens it
// reads go only to the providers' usage endpoints, as on Windows.
const wslHost = (host, { distro, home, key: place, user = null }) => ({
  ...host,
  cardId: (id) => wslCardId(id, place),
  exec: async (command, args, options) => {
    const result = await host.exec(
      'wsl.exe',
      wslArgs(distro, [command, ...(args ?? [])], {
        cwd: options?.cwd,
        user,
      }),
      { timeout: options?.timeout },
    );
    if (result?.code === 127 && String(result.stderr).includes(NOT_FOUND)) {
      throw new Error(`${command} is not installed in ${distro}`);
    }
    return result;
  },
  home: () => home,
  keep: (key, value) => host.keep?.(`${key}:${home}`, value),
  knownAgents: undefined,
  platform: () => 'linux',
  recall: (key) => host.recall?.(`${key}:${home}`),
});

export const createCollectors = (host) => {
  const ctx = createContext(host);
  // One context per WSL home, kept across refreshes for its cooldowns and
  // remembered answers.
  const wslContexts = new Map();
  const wslContext = (place) => {
    // A new user can take over the key of the only home so far (wslPlaces).
    const id = [place.key, place.home, place.user ?? ''].join('\n');
    const known = wslContexts.get(id);
    if (known) return known;
    const made = createContext(wslHost(host, place));
    made.wsl = { distro: place.distro, home: place.home, host: ctx };
    wslContexts.set(id, made);
    return made;
  };

  // The homes of the running WSL distributions (none off Windows, or with
  // `wsl: false`), asked fresh each time: a list even a minute old could
  // name a distribution that has stopped since, and reading it would start
  // it again.
  // A PC without any distribution is believed for an hour (WSL_ABSENT_MS),
  // so it doesn't start the helper on every refresh.
  const absence = { until: 0 };
  const markAbsent = () => {
    absence.until = ctx.now() + WSL_ABSENT_MS;
  };
  const wslPlacesNow = async () => {
    if (!ctx.isWindows() || !ctx.settings().wsl || ctx.now() < absence.until)
      return [];
    const result = await runHelper(ctx, ['find-wsl.js'], { timeout: 20_000 });
    const reply = result?.code === 0 ? parseJsonReply(result.stdout) : null;
    if (reply?.installed === false) markAbsent();
    return wslPlaces(parseWslHomes(reply));
  };

  // A provider's cards inside each running distribution, without the
  // logins Windows already showed.
  const collectWsl = async (
    { collect },
    { drop, places, seen, unread, windowsCards },
  ) => {
    const lists = await Promise.all(
      places.map(async (place) => {
        const copies = new Set();
        const cards = await settleCards(() =>
          collect({
            ...forRefresh(wslContext(place), seen),
            drop: (id) => copies.add(id),
            dropCopy: (id) => copies.add(id),
            unread: (id) => unread(wslCardId(id, place.key)),
          }),
        );
        // Another login of the same account may still give it a card.
        for (const { id } of cards) copies.delete(id);
        for (const id of copies) drop(wslCardId(id, place.key));
        return cards.flatMap((card) => {
          if (!isDuplicate(card, windowsCards)) return [wslCard(card, place)];
          drop(wslCardId(card.id, place.key));
          return [];
        });
      }),
    );
    return lists.flat();
  };

  return {
    // Providers whose CLI is not installed, or that the settings hide, are
    // not asked on Windows; inside a running WSL distribution every provider
    // is asked. `removed` names the programs whose Windows cards should go
    // at once, `hidden` the card ids and programs the settings hide.
    // `onStart` gets the programs about to be asked, and `onResult` each
    // one's cards as soon as it answers, with the ids of cards whose login
    // couldn't be read so far; `onLate` gets the parts of a card
    // (with its id) that took longer than its usage. The programs in `skip`
    // are left out, and with `only` every other one. `retryRefused`: the person clicked refresh, so logins
    // whose read they refused are tried again, and new login folders and
    // Antigravity's plan are looked up.
    collectAll: async ({
      onLate,
      only = null,
      onResult,
      onStart,
      retryRefused = false,
      skip = new Set(),
      slow = true,
    } = {}) => {
      const seen = new Set();
      const later = async (job) => {
        const parts = await settle(job);
        if (parts) onLate(parts);
      };
      // Cards whose login is gone, or of an account another card shows; a reading
      // kept from before goes at once.
      const twice = [];
      // The first login's card has its program's id, which alone would take every
      // card of the program.
      const drop = (id) => {
        const isFirst = ALL.some(({ provider }) => provider.program === id);
        twice.push(isFirst ? onlyCard(id) : id);
      };
      // Cards whose login couldn't be read.
      const unreadIds = new Set();
      const unread = (id) => unreadIds.add(id);
      const own = forRefresh(
        { ...ctx, drop, unread },
        seen,
        onLate
          ? (job) => {
              void later(job);
            }
          : null,
      );
      if (retryRefused) {
        for (const c of [ctx, ...wslContexts.values()]) {
          c.resumeStores();
          c.shortenCooldowns();
          forgetProfiles(c);
          antigravity.forgetPlan(c);
        }
        absence.until = 0;
      }
      const missing = await ctx.missingPrograms();
      const { hide } = ctx.settings();
      const places = await wslPlacesNow();
      // A CLI installed only elsewhere still counts when the settings point
      // at its profile folders.
      const configured = (program) =>
        (ctx.settings()[program]?.length ?? 0) > 0;
      const isHidden = ({ provider }) =>
        hide.has(provider.program) || hide.has(provider.id);
      const onHost = (entry) =>
        !isHidden(entry) &&
        (!missing.has(entry.provider.program) ||
          configured(entry.provider.program));
      // With WSL on, every provider is asked, so a stopped distribution's
      // cards go stale like any other unread card.
      const withWsl = ctx.isWindows() && ctx.settings().wsl;
      const asked = (slow ? ALL : QUICK).filter(
        (entry) =>
          !isHidden(entry) &&
          !skip.has(entry.provider.program) &&
          (only === null || only.has(entry.provider.program)) &&
          (withWsl || onHost(entry) || entry.collectWithoutCli),
      );
      // The Claude desktop app's card doesn't need Claude Code.
      const collectOnHost = (entry) =>
        onHost(entry) ? entry.collect(own) : entry.collectWithoutCli?.(own);
      onStart?.(asked.map(({ provider }) => provider.program));
      const jobs = asked.map(async (entry) => {
        const hostCards = await settleCards(() => collectOnHost(entry));
        const wslCards = await collectWsl(entry, {
          drop,
          places,
          seen,
          unread,
          windowsCards: hostCards,
        });
        const isShown = shownAmong([...hostCards, ...wslCards], hide);
        const shownWsl = wslCards.filter((p) => isShown(p));
        const isTwice = (p) =>
          p.id === claude.DESKTOP_ID && showsAccount(shownWsl, p.accountKey);
        if (hostCards.some((p) => isTwice(p))) drop(claude.DESKTOP_ID);
        const cards = hostCards.filter((p) => isShown(p) && !isTwice(p));
        cards.push(...shownWsl);
        onResult?.(entry.provider.program, cards, [...unreadIds]);
        return cards;
      });
      const results = await Promise.all(jobs);
      return {
        hidden: [
          ...ALL.filter((entry) => isHidden(entry)).map(
            ({ provider }) => provider.program,
          ),
          ...hide,
          ...twice,
        ],
        providers: results.flat(),
        removed: ALL.filter((entry) => !onHost(entry)).map(
          ({ provider }) => provider.program,
        ),
        // Whether distributions are read at all; their cards go when not.
        wsl: withWsl,
      };
    },
    collectAntigravity: () => antigravity.collect(ctx),
    collectClaude: () => claude.collect(ctx),
    collectCodex: () => codex.collect(ctx),
    collectCopilot: () => copilot.collect(ctx),
    collectCursor: () => cursor.collect(ctx),
    collectOpenCode: () => opencode.collect(ctx),
    // Has Claude Code renew a profile's login; see renewLogin. A WSL login
    // is renewed inside its distribution, if it still runs.
    renewClaude: async ({ dir = '', wsl = null } = {}) => {
      if (!wsl) return claude.renewLogin(ctx, dir);
      const places = await wslPlacesNow();
      const place = places.find((p) => p.key === wsl);
      return place ? claude.renewLogin(wslContext(place), dir) : false;
    },
  };
};
