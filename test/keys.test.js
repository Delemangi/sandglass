import assert from 'node:assert/strict';
import { test } from 'node:test';

import { withToggleKey } from '../scripts/keys.js';

const TOGGLE = { args: { id: 'sandglass' }, command: 'layout.toggle' };

test('the toggle is added beside the existing keys', () => {
  const before = JSON.stringify({
    global: { 'alt-1': 'space.select:1' },
    terminal: { 'ctrl-shift-c': 'terminal.copy' },
  });
  const result = withToggleKey(before, 'ctrl-shift-u');
  assert.equal(result.status, 'added');
  const keys = JSON.parse(result.text);
  assert.deepEqual(keys.global['ctrl-shift-u'], TOGGLE);
  assert.equal(keys.global['alt-1'], 'space.select:1');
  assert.deepEqual(keys.terminal, { 'ctrl-shift-c': 'terminal.copy' });
});

test('no keys file gets one with just the toggle', () => {
  const result = withToggleKey(null, 'cmd-shift-u');
  assert.deepEqual(JSON.parse(result.text), {
    global: { 'cmd-shift-u': TOGGLE },
  });
});

test('a bound key, an existing toggle or broken JSON is left alone', () => {
  const taken = JSON.stringify({ global: { 'ctrl-shift-u': 'tab.new' } });
  assert.equal(withToggleKey(taken, 'ctrl-shift-u').status, 'taken');
  const present = JSON.stringify({ global: { 'alt-u': TOGGLE } });
  assert.equal(withToggleKey(present, 'ctrl-shift-u').status, 'present');
  assert.equal(withToggleKey('{ nope', 'ctrl-shift-u').status, 'invalid');
});
