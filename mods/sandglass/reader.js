// The one reading every copy of the panel shows. The docked panel and the
// dialog share it, so opening the dialog doesn't ask the providers again.
// Herdr cancels a copy's calls when it closes, so the copy that reads (the
// read's `owner`) says it is still open now and then; once it doesn't, another
// copy takes the read over and asks only the providers that hadn't answered.
// Free of Herdr imports, so the Node tests can load it.
import { isCardHidden } from './options.js';
import {
  cachedProviders,
  isReadDue,
  mergeProgram,
  SLOW_PROVIDERS,
} from './state.js';

const SLOW_EVERY_MS = 10 * 60 * 1_000;
const SLOW_SLACK_MS = 30 * 1_000;
// After a read that never reached a provider (the network isn't up yet, as when
// a laptop wakes), it is asked again this soon, then left to the next poll.
const OFFLINE_RETRIES_MS = [30 * 1_000, 60 * 1_000];
// A provider is asked once more this long after one of its limits reset.
const AFTER_RESET_MS = 30 * 1_000;
// An owner this long silent has closed.
const SILENT_MS = 3 * 1_000;

// Whether settings `next` (their keys) ask for nothing `before` didn't: they
// are the same but for more hidden cards.
const onlyHidesMore = (before, next) => {
  if (before === null) return false;
  const [{ hide: old = [], ...rest }, { hide = [], ...others }] = [
    JSON.parse(before),
    JSON.parse(next),
  ];
  return (
    JSON.stringify(rest) === JSON.stringify(others) &&
    old.every((id) => hide.includes(id))
  );
};

export class Reader {
  // `collectAll` asks the providers (providers/index.js); `settingsKey()` is
  // the settings as JSON. `onRead`, set by the panel, runs after every read
  // and when a late part comes in.
  constructor({ collectAll, now, settingsKey }) {
    this.collectAll = collectAll;
    this.now = now;
    this.settingsKey = settingsKey;
    this.onRead = null;
    this.providers = [];
    // When a read last gave cards.
    this.at = 0;
    this.loading = false;
    // Programs whose provider is being read right now.
    this.pending = new Set();
    // Counts every change, and every finished read.
    this.version = 0;
    this.reads = 0;
    // Asked for during a read: the options of the one to follow it, or null.
    this.again = null;
    // Programs whose provider wasn't reached: how often they were asked again,
    // and when last.
    this.offline = { at: 0, programs: new Set(), tries: 0 };
    // Limits (card id and reset) whose provider was asked again once reset.
    this.resetsAsked = new Set();
    // When every provider was last asked.
    this.polledAt = 0;
    this.slowAt = 0;
    // The read under way, or the last one.
    this.current = { answered: new Map(), beatAt: 0, key: null, startedAt: 0 };
  }

  // Parts of a card that came after its usage, maybe after the read.
  addLate({ id, ...parts }) {
    const card = this.providers.find((p) => p.id === id);
    if (card?.status !== 'ok') return;
    this.providers = this.providers.map((p) =>
      p === card ? { ...card, ...parts } : p,
    );
    this.version += 1;
    if (!this.loading) this.onRead?.();
  }

  async ask(read, retryRefused) {
    const { answered, slow } = read;
    const isCurrent = () => this.current === read;
    const merge = (program, cards) => {
      this.providers = mergeProgram(this.providers, cards, {
        now: this.now(),
        program,
        slow,
        unread: read.unread,
      });
    };
    const {
      hidden,
      removed,
      wsl = true,
    } = await this.collectAll({
      onLate: (parts) => this.addLate(parts),
      only: read.only,
      onResult: (program, cards, unread = []) => {
        if (!isCurrent()) return;
        for (const id of unread) read.unread.add(id);
        this.pending.delete(program);
        answered.set(program, cards.length);
        const isMissing =
          cards.length === 0 &&
          this.providers.some((p) => p.program === program);
        if (cards.some((card) => card.offline)) read.offline.add(program);
        else if (isMissing || cards.some((card) => card.unclear)) {
          read.unclear.add(program);
        }
        if (cards.length > 0) merge(program, cards);
        this.version += 1;
      },
      onStart: (programs) => {
        if (!isCurrent()) return;
        this.pending = new Set(programs);
        this.version += 1;
      },
      retryRefused,
      skip: new Set(answered.keys()),
      slow,
    });
    if (!isCurrent()) return;
    // A program missing on Windows takes its Windows cards; its WSL cards go
    // stale like any other unread card. The desktop app's card
    // (`launch: false`) needs no CLI.
    this.providers = this.providers.filter(
      (p) =>
        !isCardHidden(p, hidden) &&
        (wsl || !p.wsl) &&
        (Boolean(p.wsl) || p.launch === false || !removed.includes(p.program)),
    );
    // Cards not read this time stay a while, marked stale.
    for (const [program, count] of answered) {
      if (count === 0) merge(program, []);
      // The time shown is that of a whole reading.
      else if (read.only === null || this.offline.programs.size > 0) {
        this.at = this.now();
      }
    }
  }

  // The copy `owner` is still open.
  beat(owner) {
    if (this.current.owner === owner) this.current.beatAt = this.now();
  }

  begin(read) {
    this.current = read;
    this.loading = true;
    this.version += 1;
    if (read.only === null) {
      this.polledAt = read.startedAt;
      if (read.slow) this.slowAt = read.startedAt;
    }
    for (const { key, program } of this.resetsSince()) {
      const isAsked = read.only?.has(program) ?? true;
      if (isAsked && (read.slow || !SLOW_PROVIDERS.has(program))) {
        this.resetsAsked.add(key);
      }
    }
  }

  // The programs to ask before the next poll: those not reached last time, and
  // those with a limit that has reset since it was read.
  dueEarly() {
    const now = this.now();
    const { at, programs, tries } = this.offline;
    const wait = OFFLINE_RETRIES_MS[tries];
    const due = new Set(wait !== undefined && now - at >= wait ? programs : []);
    for (const { key, program, resetsAt } of this.resetsSince()) {
      if (now - resetsAt >= AFTER_RESET_MS && !this.resetsAsked.has(key)) {
        due.add(program);
      }
    }
    return due;
  }

  // Whether the copy that reads was closed.
  isAbandoned() {
    return this.loading && this.now() - this.current.beatAt > SILENT_MS;
  }

  // Whether the read under way, or the last one, asked for all the settings
  // want now. Hiding cards needs no new read.
  isCovered() {
    const key = this.settingsKey();
    if (this.current.key === key) return true;
    if (!onlyHidesMore(this.current.key, key)) return false;
    this.current.key = key;
    return true;
  }

  // Whether the cards can be shown as they are, or are being read.
  isFresh() {
    if (!this.isCovered()) return false;
    if (this.loading) return !this.isAbandoned();
    return !isReadDue(this.polledAt, this.now()) && this.dueEarly().size === 0;
  }

  // The cards kept from before Herdr started, until the first read.
  load(cached) {
    if (this.version > 0) return;
    this.providers = cachedProviders(cached);
    if (Number.isFinite(cached?.at)) this.at = cached.at;
  }

  // The read to begin now: every provider's, or between polls only that of the
  // providers due early (dueEarly); or the one a closed copy left, to go on.
  nextRead(manual, owner) {
    const now = this.now();
    const key = this.settingsKey();
    if (!manual && this.loading && this.current.key === key) {
      return { ...this.current, beatAt: now, owner };
    }
    // Covered settings are noted on the way (isCovered).
    const isCovered = this.isCovered();
    const isWhole = manual || !isCovered || isReadDue(this.polledAt, now);
    const early = isWhole ? new Set() : this.dueEarly();
    const only = early.size > 0 ? early : null;
    // Timed from when a slow read starts, with a little slack, so every
    // second 5-minute poll is a slow one.
    const isSlowDue =
      this.slowAt === 0 || now - this.slowAt > SLOW_EVERY_MS - SLOW_SLACK_MS;
    return {
      answered: new Map(),
      beatAt: now,
      key,
      offline: new Set(),
      only,
      owner,
      retryRefused: false,
      slow: manual || only !== null || isSlowDue,
      startedAt: now,
      unclear: new Set(),
      // The cards whose login couldn't be read.
      unread: new Set(),
    };
  }

  // After `read`: which providers it didn't reach. One that asked them again
  // counts as a try; those it wasn't for stay as they were.
  noteOffline({ offline: sure, only, unclear }) {
    // A failure that didn't say why was the network's when another surely was.
    const offline = new Set(sure.size > 0 ? [...sure, ...unclear] : []);
    const before = this.offline;
    const others = [...before.programs].filter((p) => !only?.has(p));
    const isRetry = others.length < before.programs.size;
    // A read of only providers whose limit reset leaves the retries' clock.
    if (only && !isRetry && offline.size === 0) return;
    this.offline = {
      at: this.now(),
      programs: new Set(only ? [...others, ...offline] : offline),
      tries: only ? before.tries + Number(isRetry) : 0,
    };
  }

  // `manual` asks every provider now; `retryRefused` (the refresh button) also
  // asks again for logins whose read the person refused. One read at a time.
  async read({ manual = false, owner = null, retryRefused = false } = {}) {
    if (this.loading && !this.isAbandoned()) {
      // One that asks only some providers, or that leaves out what the refresh
      // button asks for, doesn't stand in for this.
      const isLess =
        this.current.only || (retryRefused && !this.current.retryRefused);
      if (manual && isLess) this.again = { retryRefused };
      return;
    }
    const read = this.nextRead(manual, owner);
    read.retryRefused ||= retryRefused;
    this.begin(read);
    try {
      await this.ask(read, read.retryRefused);
    } catch {
      // Keep the last reading; the next poll tries again.
    }
    if (this.current !== read) return;
    this.noteOffline(read);
    this.loading = false;
    this.pending = new Set();
    this.reads += 1;
    this.version += 1;
    this.onRead?.();
    if (!this.again) return;
    const { again } = this;
    this.again = null;
    await this.read({ ...again, manual: true, owner });
  }

  // Reads again after the settings changed what is read. A read already under
  // way started with the old settings, so another follows it.
  async readChanged(owner = null) {
    if (this.isCovered()) return;
    if (this.loading && !this.isAbandoned()) this.again = {};
    else await this.read({ manual: true, owner });
  }

  // The limits that have reset since their card was read.
  resetsSince() {
    const now = this.now();
    return this.providers.flatMap(({ id, program, updatedAt, windows }) =>
      windows
        .filter(({ resetsAt }) => resetsAt > updatedAt && resetsAt <= now)
        .map(({ resetsAt }) => ({
          key: `${id}:${resetsAt}`,
          program,
          resetsAt,
        })),
    );
  }
}
