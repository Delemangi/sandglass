import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { sha256Hex } from '../mods/sandglass/sha256.js';

test('sha256Hex matches Node for empty, multi-block and non-ASCII text', () => {
  for (const text of [
    '',
    'abc',
    '/Users/me/.claude-2',
    'x'.repeat(55),
    'x'.repeat(56),
    'x'.repeat(1_000),
    'é漢😀'.repeat(20),
  ]) {
    assert.equal(
      sha256Hex(text),
      createHash('sha256').update(text).digest('hex'),
    );
  }
});
