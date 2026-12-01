import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decodeKeychainLogin } from '../mods/sandglass/antigravity-tier.js';

const LOGIN = '{"token":{"access_token":"t"}}';

test('decodeKeychainLogin reads the go-keyring base64 form', () => {
  // eslint-disable-next-line unicorn/prefer-uint8array-base64 -- toBase64 needs a newer Node than 24.
  const stored = `go-keyring-base64:${Buffer.from(LOGIN).toString('base64')}\n`;
  assert.equal(decodeKeychainLogin(stored), LOGIN);
});

test('decodeKeychainLogin reads the older go-keyring hex form', () => {
  const stored = `go-keyring-encoded:${Buffer.from(LOGIN).toString('hex')}`;
  assert.equal(decodeKeychainLogin(stored), LOGIN);
});

test('decodeKeychainLogin keeps a plain login as it is', () => {
  assert.equal(decodeKeychainLogin(`${LOGIN}\n`), LOGIN);
});
