// The one reading every copy of the panel shows. The docked panel and the
// dialog share it, so opening the dialog doesn't ask the providers again.
// Herdr cancels a copy's calls when it closes, so the copy that reads (the
// read's `owner`) says it is still open now and then; once it doesn't, another
// copy takes the read over and asks only the providers that hadn't answered.
// Free of Herdr imports, so the Node tests can load it.
import { isCardHidden } from './options.js';
import { cachedProviders, isReadDue, mergeProgram } from './state.js';

const SLOW_EVERY_MS = 10 * 60 * 1_000;
const SLOW_SLACK_MS = 30 * 1_000;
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
    // The settings changed during a read: read again once it is done.
    this.again = false;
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
      });
    };
    const { hidden, removed } = await this.collectAll({
      onLate: (parts) => this.addLate(parts),
      onResult: (program, cards) => {
        if (!isCurrent()) return;
        this.pending.delete(program);
        answered.set(program, cards.length);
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
        (Boolean(p.wsl) || p.launch === false || !removed.includes(p.program)),
    );
    // Cards not read this time stay a while, marked stale.
    for (const [program, count] of answered) {
      if (count === 0) merge(program, []);
      else this.at = this.now();
    }
  }

  // The copy `owner` is still open.
  beat(owner) {
    if (this.current.owner === owner) this.current.beatAt = this.now();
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
    return (
      this.isCovered() &&
      (this.loading
        ? !this.isAbandoned()
        : !isReadDue(this.current.startedAt, this.now()))
    );
  }

  // The cards kept from before Herdr started, until the first read.
  load(cached) {
    if (this.version > 0) return;
    this.providers = cachedProviders(cached);
    if (Number.isFinite(cached?.at)) this.at = cached.at;
  }

  // `manual` asks every provider now; `retryRefused` (the refresh button) also
  // asks again for logins whose read the person refused. One read at a time.
  async read({ manual = false, owner = null, retryRefused = false } = {}) {
    if (this.loading && !this.isAbandoned()) return;
    const now = this.now();
    const key = this.settingsKey();
    const takesOver = this.loading && !manual && this.current.key === key;
    // Timed from when a slow read starts, with a little slack, so every
    // second 5-minute poll is a slow one.
    const slow =
      manual ||
      this.slowAt === 0 ||
      now - this.slowAt > SLOW_EVERY_MS - SLOW_SLACK_MS;
    const read = takesOver
      ? { ...this.current, beatAt: now, owner }
      : { answered: new Map(), beatAt: now, key, owner, slow, startedAt: now };
    this.current = read;
    this.loading = true;
    this.version += 1;
    if (read.slow) this.slowAt = read.startedAt;
    try {
      await this.ask(read, retryRefused);
    } catch {
      // Keep the last reading; the next poll tries again.
    }
    if (this.current !== read) return;
    this.loading = false;
    this.pending = new Set();
    this.reads += 1;
    this.version += 1;
    this.onRead?.();
    if (!this.again) return;
    this.again = false;
    await this.read({ manual: true, owner });
  }

  // Reads again after the settings changed what is read. A read already under
  // way started with the old settings, so another follows it.
  async readChanged(owner = null) {
    if (this.isCovered()) return;
    if (this.loading && !this.isAbandoned()) this.again = true;
    else await this.read({ manual: true, owner });
  }
}
