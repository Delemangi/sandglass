import assert from 'node:assert/strict';
import { test } from 'node:test';

import { desktopPlan, pickLogin } from '../mods/sandglass/desktop-login.js';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const URL = 'https://api.anthropic.com';
const key = (scopes) => `acct:a|b:c:${URL}:${scopes}`;

test('pickLogin takes the longest-lasting token with user:profile', () => {
  const cache = {
    [key('user:inference')]: { expiresAt: NOW + 9e9, token: 'no-profile' },
    [key('user:inference user:profile')]: {
      expiresAt: NOW + 5e6,
      rateLimitTier: 'default_claude_max_20x',
      subscriptionType: 'max',
      token: 'long',
    },
    [key('user:profile')]: { expiresAt: NOW + 1e6, token: 'short' },
    [key('user:profile user:sessions')]: null,
  };
  assert.deepEqual(pickLogin(cache, NOW), { plan: 'max20x', token: 'long' });
});

test('pickLogin leaves the profile-only login when there is a main one', () => {
  const main = { expiresAt: NOW + 1e6, token: 'main' };
  const cache = {
    [key('user:inference user:file_upload user:profile')]: main,
    [key('user:profile')]: { expiresAt: NOW + 9e9, token: 'profile-only' },
  };
  assert.equal(pickLogin(cache, NOW).token, 'main');
  main.expiresAt = NOW - 1;
  assert.equal(pickLogin(cache, NOW).expired, true);
});

test('pickLogin reports an expired login without its token', () => {
  const cache = {
    [key('user:profile')]: {
      expiresAt: NOW + 1_000,
      subscriptionType: 'pro',
      token: 'old',
    },
  };
  assert.deepEqual(pickLogin(cache, NOW), { expired: true, plan: 'pro' });
  assert.equal(pickLogin({}, NOW), null);
  assert.equal(pickLogin(null, NOW), null);
});

test('desktopPlan names Max 20x from the rate-limit tier', () => {
  assert.equal(
    desktopPlan({ rateLimitTier: 'default_claude_max_20x' }),
    'max20x',
  );
  assert.equal(desktopPlan({ subscriptionType: 'max' }), 'max');
  assert.equal(desktopPlan({}), null);
});

test('pickLogin keeps to the signed-in account', () => {
  const cache = {
    [`acct:new|b:c:${URL}:user:profile`]: {
      expiresAt: NOW + 1e6,
      token: 'new',
    },
    [`acct:old|b:c:${URL}:user:profile`]: {
      expiresAt: NOW + 9e9,
      token: 'old',
    },
  };
  assert.equal(pickLogin(cache, NOW, 'new').token, 'new');
  assert.equal(pickLogin(cache, NOW, 'gone'), null);
  assert.equal(pickLogin(cache, NOW).token, 'old');
});
