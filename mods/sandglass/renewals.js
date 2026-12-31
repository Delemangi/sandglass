// Claude logins being renewed (claude.js renewLogin), shared by every copy of
// the panel, so a login is renewed once however many copies show its card.
// Each renewal is a paid request, and Herdr cancels a copy's calls when it
// closes, so the docked panel runs them, also the ones clicked in the dialog;
// the dialog runs its own only when no panel is docked.
// Free of Herdr imports, so the Node tests can load it.
import { settleRenewals } from './state.js';

// A copy this long silent has closed.
const SILENT_MS = 5 * 1_000;

export class Renewals {
  constructor({ now }) {
    this.now = now;
    // By card id: { beatAt, id, owner, renew, renewedAt, state }, `state`
    // being 'queued', 'running', 'reading' (Claude Code ran, usage being read again)
    // or 'failed'.
    this.entries = new Map();
    // When a docked panel last said it is open.
    this.dockedAt = -Infinity;
    // Counts every change.
    this.version = 0;
  }

  // The copy `owner` is still open. A renewal whose copy closed was cancelled
  // with it.
  beat(owner, { docked }) {
    const now = this.now();
    if (docked) this.dockedAt = now;
    for (const entry of this.entries.values()) {
      if (entry.state !== 'running') continue;
      if (entry.owner === owner) entry.beatAt = now;
      else if (now - entry.beatAt > SILENT_MS) this.set(entry, 'failed');
    }
  }

  // `entry`, from `take`, ended. Claude Code also fails after renewing a login
  // (an account with no usage left refuses the request), so whether it did is
  // up to the next reading.
  finish(entry) {
    if (this.entries.get(entry.id) !== entry) return;
    entry.renewedAt = this.now();
    this.set(entry, 'reading');
  }

  // Asks for a renewal of the card's login; nothing while one is under way.
  request({ id, renew = {} }) {
    const state = this.entries.get(id)?.state;
    if (state && state !== 'failed') return;
    this.set({ id, renew }, 'queued');
  }

  set(entry, state) {
    entry.state = state;
    this.entries.set(entry.id, entry);
    this.version += 1;
    return entry;
  }

  // After a reading that began at `startedAt`.
  settle(providers, startedAt) {
    // One begun before the login was renewed used the old one: the next tells.
    const waits = ({ renewedAt, state }) =>
      state === 'reading' && startedAt < renewedAt;
    const settled = settleRenewals(
      new Map(
        this.entries
          .values()
          .filter((entry) => !waits(entry))
          .map(({ id, state }) => [id, state]),
      ),
      providers,
    );
    const entries = this.entries.values().toArray();
    for (const entry of entries) {
      if (waits(entry)) continue;
      const state = settled.get(entry.id);
      if (!state) {
        this.entries.delete(entry.id);
        this.version += 1;
      } else if (state !== entry.state) this.set(entry, state);
    }
  }

  // What each card shows, by id.
  states() {
    return new Map([...this.entries].map(([id, { state }]) => [id, state]));
  }

  // The renewals `owner` is to run now, marked as running.
  take(owner, { docked }) {
    if (!docked && this.now() - this.dockedAt <= SILENT_MS) return [];
    const queued = this.entries
      .values()
      .filter((entry) => entry.state === 'queued')
      .toArray();
    return queued.map((entry) =>
      this.set({ ...entry, beatAt: this.now(), owner }, 'running'),
    );
  }
}
