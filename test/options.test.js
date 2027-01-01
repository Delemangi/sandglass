import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applyPrefs,
  hideChoices,
  isCardHidden,
  isFixed,
  normalizePrefs,
  renameCard,
  stripShow,
  toggleHidden,
  withOwnName,
} from '../mods/sandglass/options.js';

const kinds = [
  { id: 'codex', name: 'Codex', program: 'codex' },
  { id: 'claude', name: 'Claude', program: 'claude' },
  { id: 'opencode-go', name: 'OpenCode Go', program: 'opencode' },
];

test('normalizePrefs: dimming off, WSL on and the lowest numbers by default', () => {
  const prefs = normalizePrefs(null);
  assert.equal(prefs.focus, false);
  assert.equal(prefs.wsl, true);
  assert.equal(prefs.show, 'lowest');
  assert.deepEqual(prefs.hide, []);
  assert.deepEqual(prefs.order, []);
  const odd = normalizePrefs({
    hide: ['a', 'a', '', 3],
    names: { a: 'A', b: 4 },
  });
  assert.deepEqual(odd.hide, ['a']);
  assert.deepEqual(odd.names, { a: 'A' });
});

test('a name of your own: trimmed, cut, and gone when empty', () => {
  const prefs = normalizePrefs({ labels: { a: ' A ', b: 3, c: '' } });
  const named = (name) => normalizePrefs(renameCard(prefs, 'codex', name));
  assert.deepEqual(prefs.labels, { a: 'A' });
  assert.deepEqual(named('Work').labels, { a: 'A', codex: 'Work' });
  assert.equal([...named('😀'.repeat(50)).labels.codex].length, 40);
  assert.deepEqual(named(' ').labels, { a: 'A' });
  const card = { account: 'a@x.com', id: 'codex' };
  assert.deepEqual(withOwnName(card, named('Work')), {
    account: 'Work',
    id: 'codex',
    ownName: 'Work',
    realAccount: 'a@x.com',
  });
  assert.equal(withOwnName(card, prefs), card);
});

test('applyPrefs: the props win, hidden cards add up', () => {
  const prefs = normalizePrefs({ hide: ['codex'], wsl: false });
  assert.deepEqual(applyPrefs(null, prefs), { hide: ['codex'], wsl: false });
  const props = { claude: ['~/.claude-2'], hide: ['cursor'], wsl: true };
  assert.deepEqual(applyPrefs(props, prefs), {
    ...props,
    hide: ['cursor', 'codex'],
    wsl: true,
  });
  assert.equal(isFixed(props, 'wsl'), true);
  assert.equal(isFixed(props, 'focus'), false);
});

test("stripShow: the strip's own prop, else the page's choice", () => {
  const weekly = normalizePrefs({ show: 'weekly' });
  assert.equal(stripShow(null, weekly), 'weekly');
  assert.equal(stripShow('lowest', weekly), 'lowest');
  assert.equal(stripShow('nonsense', normalizePrefs({})), 'lowest');
});

test('hideChoices: providers by name, then other cards, then hidden ones', () => {
  const cards = [
    { account: 'me@x.com', id: 'claude', name: 'Claude', program: 'claude' },
    { account: 'Work', id: 'claude-2', name: 'Claude', program: 'claude' },
  ];
  const prefs = normalizePrefs({
    hide: ['claude-3'],
    names: { 'claude-3': 'Claude · Old' },
  });
  const choices = hideChoices({
    cards,
    kinds,
    prefs,
    props: { hide: ['codex'] },
  });
  assert.deepEqual(
    choices.map(({ hidden, label, locked }) => [label, hidden, locked]),
    [
      ['Claude', false, false],
      ['Codex', true, true],
      ['OpenCode Go', false, false],
      ['Claude · me@x.com', false, false],
      ['Claude · Work', false, false],
      ['Claude · Old', true, false],
    ],
  );
  assert.equal(choices[2].id, 'opencode');
});

test('toggleHidden hides a choice with its name, and shows it again', () => {
  const choice = { id: 'claude-2', label: 'Claude · Work' };
  const hidden = toggleHidden(normalizePrefs({}), choice);
  assert.deepEqual(hidden, {
    hide: ['claude-2'],
    names: { 'claude-2': 'Claude · Work' },
  });
  assert.deepEqual(toggleHidden(normalizePrefs(hidden), choice), {
    hide: [],
    names: {},
  });
});

const choiceIds = (cards) =>
  hideChoices({ cards, kinds, prefs: normalizePrefs({}) }).map((c) => c.id);

test("a provider's main card can be hidden alone", () => {
  const main = { id: 'claude', name: 'Claude', program: 'claude' };
  const other = { ...main, id: 'claude-2' };
  assert.ok(choiceIds([main, other]).includes('claude:main'));
  // A provider's only card goes with the provider.
  assert.ok(!choiceIds([main]).includes('claude:main'));
  const hidden = (hide) => [main, other].map((c) => isCardHidden(c, hide));
  assert.deepEqual(hidden(['claude:main']), [true, false]);
  assert.deepEqual(hidden(['claude']), [true, true]);
  assert.deepEqual(hidden(['claude-2']), [false, true]);
});
