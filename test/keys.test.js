import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toggleKey, withToggleKey } from '../scripts/keys.js';

const KEY = 'ctrl-shift-u';
const TOGGLE = { args: { id: 'sandglass' }, command: 'layout.toggle' };

test('the toggle is added beside the existing keys', () => {
  const before = JSON.stringify({
    global: { 'alt-1': 'space.select:1' },
    terminal: { 'ctrl-shift-c': 'terminal.copy' },
  });
  const result = withToggleKey(before, KEY);
  assert.equal(result.status, 'added');
  const keys = JSON.parse(result.text);
  assert.deepEqual(keys.global[KEY], TOGGLE);
  assert.equal(keys.global['alt-1'], 'space.select:1');
  assert.deepEqual(keys.terminal, { 'ctrl-shift-c': 'terminal.copy' });
});

test('a missing or empty keys file is not created', () => {
  assert.equal(withToggleKey(null, 'cmd-shift-u').status, 'missing');
  assert.equal(withToggleKey('  ', 'cmd-shift-u').status, 'missing');
});

test('a bound key, an existing toggle or broken JSON is left alone', () => {
  const taken = JSON.stringify({ global: { [KEY]: 'tab.new' } });
  assert.equal(withToggleKey(taken, KEY).status, 'taken');
  const present = JSON.stringify({ global: { 'alt-u': TOGGLE } });
  assert.equal(withToggleKey(present, KEY).status, 'present');
  assert.equal(withToggleKey('{ nope', KEY).status, 'invalid');
});

test('Linux gets a key that IBus leaves alone', () => {
  assert.equal(toggleKey('linux'), 'ctrl-alt-u');
  assert.equal(toggleKey('darwin'), 'cmd-shift-u');
  assert.equal(toggleKey('win32'), KEY);
});

const statusOn = (platform, global) =>
  withToggleKey(JSON.stringify({ global }), toggleKey(platform)).status;

test('on Linux, a toggle only on the key IBus takes is reported', () => {
  assert.equal(statusOn('linux', { [KEY]: TOGGLE }), 'blocked');
  assert.equal(
    statusOn('linux', { 'alt-u': TOGGLE, [KEY]: TOGGLE }),
    'present',
  );
  assert.equal(statusOn('win32', { [KEY]: TOGGLE }), 'present');
});
