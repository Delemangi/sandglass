import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Renewals } from '../mods/sandglass/renewals.js';

const DOCKED = { docked: true };
const DIALOG = { docked: false };
const expired = { id: 'claude', renew: { dir: '' }, status: 'unavailable' };

const setUp = () => {
  const clock = { now: 1_000 };
  const renewals = new Renewals({ now: () => clock.now });
  return {
    clock,
    renewals,
    state: () => renewals.states().get('claude') ?? null,
  };
};

describe('Renewals', () => {
  test('the docked panel runs a renewal clicked in the dialog, once', () => {
    const { renewals, state } = setUp();
    const panel = {};
    const dialog = {};
    renewals.beat(panel, DOCKED);
    renewals.request(expired);
    renewals.request(expired);
    assert.deepEqual(renewals.take(dialog, DIALOG), []);
    assert.equal(renewals.take(panel, DOCKED).length, 1);
    assert.equal(state(), 'running');
    renewals.request(expired);
    assert.deepEqual(renewals.take(panel, DOCKED), []);
  });

  test('with no panel, the dialog runs it; closing it ends as failed', () => {
    const { clock, renewals, state } = setUp();
    const dialog = {};
    renewals.request(expired);
    const [entry] = renewals.take(dialog, DIALOG);
    clock.now += 4_000;
    renewals.beat(dialog, DIALOG);
    clock.now += 4_000;
    renewals.beat({}, DIALOG);
    assert.equal(state(), 'running');
    clock.now += 4_000;
    renewals.beat({}, DIALOG);
    assert.equal(state(), 'failed');
    // Clicked again, a late end of the first one changes nothing.
    renewals.request(expired);
    renewals.finish(entry, true);
    assert.equal(state(), 'queued');
  });

  test('only a reading begun after the renewal tells whether it took', () => {
    const { clock, renewals, state } = setUp();
    renewals.request(expired);
    const [entry] = renewals.take({}, DOCKED);
    clock.now += 1_000;
    renewals.finish(entry, true);
    renewals.settle([expired], clock.now - 500);
    assert.equal(state(), 'reading');
    renewals.settle([{ id: 'claude', status: 'ok' }], clock.now);
    assert.equal(state(), null);
  });

  test('a renewed login still refused failed', () => {
    const { clock, renewals, state } = setUp();
    renewals.request(expired);
    const [entry] = renewals.take({}, DOCKED);
    renewals.finish(entry, true);
    renewals.settle([expired], clock.now);
    assert.equal(state(), 'failed');
  });
});
