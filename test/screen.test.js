// Draws the real view with a stand-in for Herdr (screen/) and uses it as a
// person would.
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { herdr, reset } from './screen/herdr.js';
import {
  clearStorage,
  click,
  find,
  fire,
  idsOf,
  start,
  textOf,
} from './screen/load.js';

const STRIP = 'sandglass.strip';
const CARD = 'usage-card-';
const CHIP = 'sandglass-chip-';
const CLAUDE = 'claude';
const CLAUDE_URL = 'https://claude.ai/settings/usage';
const BLOCK = { content: { mod: 'sandglass' }, id: 'sandglass', type: 'block' };
const NO_LOGINS = /No local logins/u;
const SIGN_IN = /Run Claude Code to sign in/u;
const STAYS_LEFT = /60% left/u;

const card = (id, remaining) => ({
  account: null,
  icon: `icons/${id}.svg`,
  id,
  name: id,
  program: id,
  status: 'ok',
  updatedAt: Date.now(),
  windows: [
    {
      durationSec: 604_800,
      label: 'Weekly',
      remaining,
      resetsAt: Date.now() + 86_400_000,
    },
  ],
});

// The panel, docked, with these cards from the last read.
const openPanel = async (cards) => {
  localStorage.setItem(
    'sandglass.cache.v1',
    JSON.stringify({ at: Date.now(), providers: cards }),
  );
  herdr.layout = { children: [BLOCK], type: 'row' };
  const open = await start();
  return { open, panel: open() };
};
// The strip beside it.
const openStrip = async (cards) => {
  const { open } = await openPanel(cards);
  return open({ button: true });
};
// Tells the strip how wide its chips were drawn, in window px.
const measured = (strip) => {
  find(strip.render(), 'sandglass-chips').calls.get('on_size_change')({
    width: 100,
  });
};
const widths = () =>
  herdr.ran
    .filter(([name]) => name === 'layout.resize')
    .map(([, { px }]) => px);

// A pointer event at `y` in the window, `local` px into what it is over.
const at = (y, local) => ({
  bounds: { height: 100, width: 280 },
  local_position: { x: 10, y: local },
  position: { x: 10, y },
  pressed_button: 'left',
});

beforeEach(() => {
  reset();
  clearStorage();
});

describe('the panel', () => {
  test('says so when there are no logins', async () => {
    const { panel } = await openPanel([]);
    assert.match(textOf(panel.render()), NO_LOGINS);
  });

  test('draws the cards of the last read, in the saved order', async () => {
    herdr.shared['sandglass.prefs'] = { order: ['codex', CLAUDE] };
    const { panel } = await openPanel([card(CLAUDE, 60), card('codex', 20)]);
    const drawn = panel.render();
    assert.deepEqual(idsOf(drawn, CARD), [`${CARD}codex`, `${CARD}claude`]);
    assert.match(textOf(find(drawn, `${CARD}claude`)), STAYS_LEFT);
  });

  test('reads the logins on this machine when it opens', async () => {
    herdr.checking = false;
    herdr.files['/home/me/.claude/.credentials.json'] = JSON.stringify({
      claudeAiOauth: { accessToken: '', expiresAt: 0, refreshToken: '' },
    });
    const open = await start();
    const panel = open();
    while (panel.following) await setImmediate();
    const drawn = find(panel.render(), `${CARD}claude`);
    assert.match(textOf(drawn), SIGN_IN);
    // And the strip hears of it.
    assert.deepEqual(
      herdr.shared[STRIP].map(({ id }) => id),
      [CLAUDE],
    );
  });

  test('a narrow one draws a line per card', async () => {
    const { panel } = await openPanel([card(CLAUDE, 60)]);
    panel.width = 200;
    const drawn = panel.render();
    assert.deepEqual(idsOf(drawn, CARD), []);
    assert.ok(find(drawn, 'usage-claude'));
  });

  test("a click opens the usage page with the system's own opener", async () => {
    const { panel } = await openPanel([card(CLAUDE, 60)]);
    for (const platform of ['linux', 'macos', 'windows']) {
      herdr.platform = platform;
      click(panel.render(), `${CARD}claude`);
    }
    assert.deepEqual(herdr.execs, [
      ['xdg-open', CLAUDE_URL],
      ['open', CLAUDE_URL],
      ['explorer', CLAUDE_URL],
    ]);
  });

  test('a ctrl-click or cmd-click opens the agent in a new tab', async () => {
    herdr.agents = [{ installed: true, key: CLAUDE, run: ['claude'] }];
    const { panel } = await openPanel([card(CLAUDE, 60)]);
    for (const modifiers of [{ control: true }, { platform: true }]) {
      click(panel.render(), `${CARD}claude`, { modifiers });
    }
    await setImmediate();
    assert.deepEqual(
      herdr.ran.map(([name]) => name),
      ['tab.new', 'tab.new'],
    );
    assert.deepEqual(herdr.execs, []);
  });

  test('a card hidden on the settings page goes at once', async () => {
    const { open, panel } = await openPanel([
      card(CLAUDE, 60),
      card('codex', 20),
    ]);
    const page = open({ overlay: 'o1', page: 'settings' });
    click(page.render(), 'sandglass-hide-codex');
    assert.deepEqual(idsOf(panel.render(), CARD), [`${CARD}claude`]);
  });

  test('dragging a card past the next one swaps them', async () => {
    const { panel } = await openPanel([card(CLAUDE, 60), card('codex', 20)]);
    const root = (listener, event) =>
      fire(find(panel.render(), 'sandglass-root'), listener, event);
    const MOVE = 'on_window_mouse_move';
    fire(
      find(panel.render(), `${CARD}claude`),
      'on_mouse_down:left',
      at(50, 50),
    );
    root(MOVE, at(60, 60));
    // Lifted, it leaves a gap in the list and is drawn above the others.
    const lifted = panel.render();
    assert.ok(find(lifted, 'usage-slot-claude'));
    fire(find(lifted, `${CARD}codex`), MOVE, at(110, 0));
    fire(find(lifted, 'usage-slot-claude'), MOVE, at(60, 60));
    assert.ok(find(panel.render(), `${CARD}claude`));
    root(MOVE, at(180, 180));
    assert.deepEqual(herdr.shared['sandglass.prefs'].order, ['codex', CLAUDE]);
    root('on_mouse_up:left');
    // The release is not a click.
    click(panel.render(), `${CARD}claude`);
    assert.deepEqual(herdr.execs, []);
  });
});

const opacityIn = (copy) =>
  find(copy.render(), `${CARD}claude`).calls.get('opacity') ?? null;

describe('a copy of the panel', () => {
  test('open as a pane leaves the docked one its settings', async () => {
    herdr.checking = false;
    const { open } = await openPanel([card(CLAUDE, 60), card('codex', 20)]);
    const docked = open({ hide: ['codex'] });
    assert.deepEqual(idsOf(docked.render(), CARD), [`${CARD}claude`]);
    const pane = open({ pane: 'p9' });
    assert.deepEqual(idsOf(docked.render(), CARD), [`${CARD}claude`]);
    herdr.ran = [];
    click(pane.render(), 'usage-hide');
    assert.deepEqual(herdr.ran, [['pane.close', { pane: 'p9' }]]);
  });

  test('opened while no terminal has the focus dims as the others', async () => {
    herdr.shared['sandglass.prefs'] = { focus: true };
    herdr.terminals = [
      { address: 't1', program: { agent: true, key: CLAUDE } },
    ];
    herdr.focused = { terminal: 't1' };
    const { open, panel } = await openPanel([card(CLAUDE, 60)]);
    const lit = opacityIn(panel);
    herdr.focused = { terminal: null };
    assert.equal(opacityIn(panel), lit);
    assert.equal(opacityIn(open({ overlay: 'o1' })), lit);
    herdr.terminals = [];
    herdr.focused = { terminal: 't2' };
    assert.notEqual(opacityIn(panel), lit);
  });
});

describe('an outage', () => {
  const TITLE = 'Elevated errors for multiple models';
  const openWithOutage = async () => {
    herdr.checking = false;
    herdr.shared['sandglass.prefs'] = { order: [CLAUDE, 'claude-2', 'codex'] };
    herdr.pages['https://status.claude.com/api/v2/summary.json'] = {
      components: [{ name: 'Claude Code', status: 'major_outage' }],
      incidents: [
        {
          components: [{ name: 'Claude Code' }],
          impact: 'major',
          name: TITLE,
          started_at: '2026-12-18T15:27:00Z',
          status: 'investigating',
        },
      ],
    };
    const opened = await openPanel([
      card(CLAUDE, 60),
      { ...card('claude-2', 40), program: CLAUDE },
      card('codex', 20),
    ]);
    while (opened.panel.following) await setImmediate();
    await setImmediate();
    return opened;
  };

  test("shows on its provider's first card, and opens the page", async () => {
    const { panel } = await openWithOutage();
    const drawn = panel.render();
    assert.deepEqual(idsOf(drawn, 'usage-outage-'), ['usage-outage-claude']);
    assert.equal(textOf(find(drawn, 'usage-outage-claude')), TITLE);
    herdr.execs = [];
    click(drawn, 'usage-outage-claude');
    assert.deepEqual(herdr.execs, [['xdg-open', 'https://status.claude.com']]);
  });

  test("shows on its provider's first chip", async () => {
    const { open } = await openWithOutage();
    const drawn = open({ button: true }).render();
    const told = idsOf(drawn, CHIP).filter((id) =>
      find(drawn, id).calls.get('tooltip').includes(TITLE),
    );
    assert.deepEqual(told, [`${CHIP}claude`]);
  });

  test('leaves the strip once too old, with no panel to read', async () => {
    const { open } = await openWithOutage();
    const [first] = herdr.shared[STRIP];
    first.outage.readAt -= 15 * 60_000;
    const drawn = open({ button: true }).render();
    assert.ok(
      !find(drawn, `${CHIP}claude`).calls.get('tooltip').includes(TITLE),
    );
  });

  test('is in the tooltip of a narrow panel', async () => {
    const { panel } = await openWithOutage();
    panel.width = 200;
    const row = find(panel.render(), 'usage-claude');
    assert.ok(row.calls.get('tooltip').includes(TITLE));
  });
});

describe('the strip', () => {
  test('draws the cards the panel publishes', async () => {
    const strip = await openStrip([card(CLAUDE, 60), card('codex', 20)]);
    const drawn = strip.render();
    assert.deepEqual(idsOf(drawn, CHIP), [`${CHIP}claude`, `${CHIP}codex`]);
    assert.equal(textOf(drawn), '60% 20%');
  });

  test('takes the width its chips are drawn at', async () => {
    const strip = await openStrip([card(CLAUDE, 60), card('codex', 20)]);
    strip.render();
    measured(strip);
    assert.equal(widths().at(-1), 120);
  });

  test('drawing it again keeps that width', async () => {
    const strip = await openStrip([card(CLAUDE, 60), card('codex', 20)]);
    strip.render();
    measured(strip);
    const before = widths().length;
    strip.render();
    herdr.shared[STRIP] = herdr.shared[STRIP].toReversed();
    strip.render();
    assert.equal(widths().length, before);
  });

  test('counts the zoom out of the width', async () => {
    herdr.zoom = 2;
    const strip = await openStrip([card(CLAUDE, 60)]);
    strip.render();
    measured(strip);
    assert.equal(widths().at(-1), 70);
  });

  test('is a button without cards, and clicking it shows the panel', async () => {
    const strip = await openStrip([]);
    const drawn = strip.render();
    assert.equal(widths().at(-1), 40);
    click(drawn, 'sandglass-strip');
    assert.deepEqual(herdr.ran.at(-1), ['layout.toggle', { id: 'sandglass' }]);
  });

  test('"Sandglass settings" opens the page, once', async () => {
    herdr.checking = false;
    const open = await start();
    open({ button: true });
    open({ button: true });
    for (const answer of herdr.waiting.splice(0)) answer('settings');
    await setImmediate();
    assert.equal(herdr.opened.length, 1);
    assert.deepEqual(herdr.opened[0].props, { page: 'settings' });
  });
});
