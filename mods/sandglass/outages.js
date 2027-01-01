// What the providers' public status pages say is wrong right now, for one line
// on a provider's first card and a dot on its first chip. No login is sent.
// Free of Herdr imports, so the Node tests can load it.

import { stamp } from './format.js';

// By Herdr's program key: the page, and the parts of it that the agents here
// use (the page's name for each, and ours), so a problem with a phone app or
// GitHub Actions shows nothing. OpenCode and Antigravity have no such page.
const PAGES = {
  claude: {
    api: 'https://status.claude.com/api/v2',
    parts: new Map([
      ['Claude API (api.anthropic.com)', 'Claude API'],
      ['Claude Code', 'Claude Code'],
    ]),
    url: 'https://status.claude.com',
  },
  codex: {
    api: 'https://status.openai.com/api/v2',
    // Its incidents don't say which parts they are about.
    namesNoParts: true,
    parts: new Map([
      ['CLI', 'Codex CLI'],
      ['Codex API', 'Codex API'],
    ]),
    url: 'https://status.openai.com',
  },
  copilot: {
    api: 'https://www.githubstatus.com/api/v2',
    parts: new Map([
      ['Copilot', 'Copilot'],
      ['Copilot AI Model Providers', 'Copilot models'],
    ]),
    url: 'https://www.githubstatus.com',
  },
  cursor: {
    // Where status.cursor.com redirects to: Herdr's fetch follows no redirect.
    api: 'https://status.x.ai/api/compat',
    parts: new Map([
      ['Grok Build: Terminal UI', 'Cursor CLI'],
      ['IDE', 'Cursor'],
      ['Third-party Model Providers', 'Cursor models'],
    ]),
    url: 'https://status.cursor.com',
  },
};

const EVERY_MS = 5 * 60 * 1_000;
// The refresh button asks sooner, as does a page whose answer never came (the
// copy of the panel that asked was closed).
const SOON_MS = 60 * 1_000;
// A page that can't be reached keeps its last word this long.
const KEEP_MS = 15 * 60 * 1_000;
const TITLE_MAX = 120;

// A part's state in words; any other state is no outage (planned work).
const TROUBLES = {
  degraded_performance: 'degraded performance',
  major_outage: 'major outage',
  partial_outage: 'partial outage',
};
const OVER = new Set(['completed', 'postmortem', 'resolved']);
const IMPACTS = ['critical', 'major', 'minor'];

const SPACES = /\s+/gu;
const listOf = (value) => (Array.isArray(value) ? value : []);
const clean = (text) => {
  if (typeof text !== 'string') return '';
  const line = text.replaceAll(SPACES, ' ').trim();
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
};
const timeOf = (incident) => {
  const at = Date.parse(incident.started_at ?? incident.created_at);
  return Number.isFinite(at) ? at : null;
};
const severity = ({ impact }) => {
  const at = IMPACTS.indexOf(impact);
  return at === -1 ? IMPACTS.length : at;
};
const partsOf = (i) => listOf(i.components).map((c) => c?.name);
const openIncidents = (reply) =>
  listOf(reply?.incidents).filter((i) => clean(i?.name) && !OVER.has(i.status));

// The parts of a page that have a problem now: [{ name, trouble }].
const troubledParts = (page, summary) =>
  listOf(summary?.components)
    .filter((c) => page.parts.has(c?.name) && Object.hasOwn(TROUBLES, c.status))
    .map((c) => ({
      name: page.parts.get(c.name),
      trouble: TROUBLES[c.status],
    }));

// What to show for a program, or null: { more, since, title }. `incidents` is
// the reply of the page's own list of incidents, for a page whose summary has
// none.
export const outageFrom = (program, summary, incidents = null) => {
  const page = PAGES[program];
  const troubled = troubledParts(page, summary);
  const open = openIncidents(
    Array.isArray(summary?.incidents) ? summary : incidents,
  );
  // Fixed, and only watched for now, unless a part still has trouble.
  const isOn = (i) => i.status !== 'monitoring' || troubled.length > 0;
  const ours = open.filter(
    (i) => isOn(i) && partsOf(i).some((name) => page.parts.has(name)),
  );
  // Incidents that don't say which parts they are about: those that name the
  // program, or while a part has trouble the only one.
  const vague = open.filter((i) => isOn(i) && partsOf(i).length === 0);
  const named = vague.filter((i) =>
    clean(i.name).toLowerCase().includes(program),
  );
  const guessed = () => {
    if (named.length > 0 && (page.namesNoParts || troubled.length > 0)) {
      return named;
    }
    return troubled.length > 0 && vague.length === 1 ? vague : [];
  };
  const shown = ours.length > 0 ? ours : guessed();
  const [worst] = shown.toSorted(
    (a, b) => severity(a) - severity(b) || (timeOf(b) ?? 0) - (timeOf(a) ?? 0),
  );
  if (worst) {
    return {
      more: shown.length - 1,
      since: timeOf(worst),
      title: clean(worst.name),
    };
  }
  const [part] = troubled;
  return part
    ? {
        more: troubled.length - 1,
        since: null,
        title: `${part.name}: ${part.trouble}`,
      }
    : null;
};

export const statusUrlOf = (program) => PAGES[program]?.url ?? null;

// Each card (or chip) with its provider's outage, on the first of a provider.
export const withOutages = (cards, outageOf) => {
  const told = new Set();
  return cards.map((card) => {
    const outage = told.has(card.program) ? null : outageOf(card);
    told.add(card.program);
    return { card, outage };
  });
};

// An outage's words for a tooltip, a line each.
export const outageLines = (outage) =>
  outage
    ? [
        outage.title,
        outage.since && `Since ${stamp(outage.since)}`,
        outage.more > 0 && `${outage.more} more on the status page`,
      ].filter(Boolean)
    : [];

// An outage read a while ago says nothing of now: null then. The strip asks
// too, as it may go on without a panel that reads.
export const currentOutage = (outage, now) =>
  outage && now - outage.readAt < KEEP_MS ? outage : null;

// The pages' answers, shared by every copy of the panel.
export class Outages {
  constructor({ fetch, now }) {
    this.fetch = fetch;
    this.now = now;
    // By program: { answered, askedAt, outage, told }.
    this.known = new Map();
    // Counts every change to what is shown.
    this.version = 0;
  }

  async ask(program) {
    const { api } = PAGES[program];
    const entry = {
      ...this.known.get(program),
      answered: false,
      askedAt: this.now(),
    };
    this.known.set(program, entry);
    try {
      const summary = await this.json(`${api}/summary.json`);
      if (!Array.isArray(summary?.components))
        throw new TypeError('not a status');
      const isListed = Array.isArray(summary.incidents);
      const incidents = isListed ? null : await this.incidents(api);
      const outage = outageFrom(program, summary, incidents);
      entry.outage = outage && { ...outage, readAt: this.now() };
    } catch {
      // Not reached: what it said last stays a while (KEEP_MS).
    }
    entry.answered = true;
    // Against what was told last, so one that grew too old counts as well.
    const told = outageLines(this.of(program)).join('\n');
    if (told !== (entry.told ?? '')) this.version += 1;
    entry.told = told;
  }

  // The programs among `programs` whose page is to be asked now.
  due(programs, { manual = false } = {}) {
    return [...new Set(programs)].filter((program) => {
      if (!Object.hasOwn(PAGES, program)) return false;
      const entry = this.known.get(program);
      if (!entry) return true;
      const wait = manual || !entry.answered ? SOON_MS : EVERY_MS;
      return this.now() - entry.askedAt >= wait;
    });
  }

  // The page's own list of incidents, or null: the outage then goes by its part.
  async incidents(api) {
    try {
      return await this.json(`${api}/incidents.json`);
    } catch {
      return null;
    }
  }

  async json(url) {
    const response = await this.fetch(url, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  // What is wrong with a program now, or null.
  of(program) {
    return currentOutage(this.known.get(program)?.outage, this.now());
  }

  async read(programs) {
    await Promise.all(programs.map((program) => this.ask(program)));
  }
}
