import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { outageFrom, Outages, withOutages } from '../mods/sandglass/outages.js';

const MINUTE = 60_000;
const STARTED = '2026-12-18T15:27:00Z';
const CODE = 'Claude Code';
const OK = 'operational';
const DOWN = 'major_outage';
const TITLE = 'Elevated errors for multiple models';

const part = (name, status = OK) => ({ name, status });
const incident = (name, fields = {}) => ({
  components: [part(CODE)],
  impact: 'major',
  name,
  started_at: STARTED,
  status: 'investigating',
  ...fields,
});
const page = (components, incidents) => ({ components, incidents });
const vague = (name) => incident(name, { components: undefined });

describe('what a status page says', () => {
  test('an open incident about the agent shows, with its start', () => {
    assert.deepEqual(
      outageFrom('claude', page([part(CODE, DOWN)], [incident(TITLE)])),
      { more: 0, since: Date.parse(STARTED), title: TITLE },
    );
  });

  test('one about something else shows nothing', () => {
    const shop = incident('Some purchases in the iOS app failed', {
      components: [part('claude.ai')],
    });
    const parts = [part('claude.ai', DOWN), part(CODE)];
    assert.equal(outageFrom('claude', page(parts, [shop])), null);
    const actions = incident('Incident with Actions', {
      components: [part('Actions')],
    });
    assert.equal(
      outageFrom('copilot', page([part('Copilot')], [actions])),
      null,
    );
  });

  test('a fixed one shows only while its part still has trouble', () => {
    const fixed = [incident(TITLE, { status: 'monitoring' })];
    assert.equal(outageFrom('claude', page([part(CODE)], fixed)), null);
    const still = page([part(CODE, 'partial_outage')], fixed);
    assert.equal(outageFrom('claude', still).title, TITLE);
    const over = page([part(CODE)], [incident(TITLE, { status: 'resolved' })]);
    assert.equal(outageFrom('claude', over), null);
  });

  test('the worst of several shows, with how many more', () => {
    const list = [incident('Slow', { impact: 'minor' }), incident(TITLE)];
    const { more, title } = outageFrom('claude', page([part(CODE)], list));
    assert.deepEqual({ more, title }, { more: 1, title: TITLE });
  });

  test('a part with trouble and no incident is named', () => {
    const parts = [part('IDE', 'degraded_performance')];
    assert.equal(
      outageFrom('cursor', page(parts, [])).title,
      'Cursor: degraded performance',
    );
    const planned = page([part('IDE', 'under_maintenance')], []);
    assert.equal(outageFrom('cursor', planned), null);
  });

  test('OpenAI, whose incidents name no parts', () => {
    const summary = { components: [part('CLI', DOWN)] };
    const both = [vague('Voice mode is slow'), vague('Codex is failing')];
    const outage = (incidents) =>
      outageFrom('codex', summary, { incidents }).title;
    assert.equal(outage(both), 'Codex is failing');
    assert.equal(outage([vague(TITLE)]), TITLE);
    assert.equal(
      outage([vague('Voice mode is slow'), vague(TITLE)]),
      'Codex CLI: major outage',
    );
    // One that names Codex counts even while its parts are fine.
    const fine = { components: [part('CLI')] };
    assert.equal(
      outageFrom('codex', fine, { incidents: both }).title,
      'Codex is failing',
    );
    assert.equal(
      outageFrom('codex', fine, { incidents: [vague(TITLE)] }),
      null,
    );
  });

  test('a strange answer shows nothing', () => {
    for (const reply of [
      null,
      {},
      { components: 3, incidents: [null, { name: null }] },
    ]) {
      assert.equal(outageFrom('claude', reply), null);
    }
  });
});

test('only the first card of a provider says it', () => {
  const cards = ['claude', 'claude', 'codex'].map((program) => ({ program }));
  const told = withOutages(cards, ({ program }) => program);
  assert.deepEqual(
    told.map(({ outage }) => outage),
    ['claude', null, 'codex'],
  );
});

const setUp = (reply) => {
  const asked = [];
  const clock = { now: Date.parse(STARTED) };
  const host = { reply };
  const outages = new Outages({
    fetch: (url, options) => {
      asked.push([url, options]);
      return host.reply
        ? Promise.resolve({
            json: () => Promise.resolve(host.reply),
            ok: true,
          })
        : Promise.reject(new Error('offline'));
    },
    now: () => clock.now,
  });
  return { asked, clock, host, outages };
};

describe('asking the pages', () => {
  const BAD = page([part(CODE, DOWN)], [incident(TITLE)]);

  test('each page once per 5 minutes, and sooner for the button', async () => {
    const { asked, clock, outages } = setUp(BAD);
    const programs = ['claude', 'claude', 'opencode', 'antigravity'];
    assert.deepEqual(outages.due(programs), ['claude']);
    await outages.read(['claude']);
    assert.equal(outages.of('claude').title, TITLE);
    assert.deepEqual(asked, [
      [
        'https://status.claude.com/api/v2/summary.json',
        { headers: { Accept: 'application/json' } },
      ],
    ]);
    clock.now += MINUTE;
    assert.deepEqual(outages.due(programs), []);
    assert.deepEqual(outages.due(programs, { manual: true }), ['claude']);
    clock.now += 4 * MINUTE;
    assert.deepEqual(outages.due(programs), ['claude']);
  });

  test('one not reached keeps its last word a while', async () => {
    const { clock, host, outages } = setUp(BAD);
    await outages.read(['claude']);
    host.reply = null;
    clock.now += 5 * MINUTE;
    await outages.read(['claude']);
    assert.equal(outages.of('claude').title, TITLE);
    clock.now += 10 * MINUTE;
    assert.equal(outages.of('claude'), null);
    // The next try tells the panel that it is gone.
    const before = outages.version;
    await outages.read(['claude']);
    assert.equal(outages.version, before + 1);
  });

  test('the end of an outage counts as a change', async () => {
    const { host, outages } = setUp(BAD);
    await outages.read(['claude']);
    const before = outages.version;
    host.reply = page([part(CODE)], []);
    await outages.read(['claude']);
    assert.equal(outages.of('claude'), null);
    assert.equal(outages.version, before + 1);
  });

  test("OpenAI's own list of incidents, which its summary lacks", async () => {
    const { asked, outages } = setUp({
      components: [part('CLI')],
      status: { indicator: 'none' },
    });
    await outages.read(['codex']);
    assert.deepEqual(
      asked.map(([url]) => url),
      [
        'https://status.openai.com/api/v2/summary.json',
        'https://status.openai.com/api/v2/incidents.json',
      ],
    );
  });
});
