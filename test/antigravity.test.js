import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { fakeHost } from './fake-host.js';

const runHidden = (replies) => (args) => {
  const [helper, ...more] = args;
  assert.equal(helper, '/app/mods/sandglass/run-hidden.js');
  const env = {};
  let deadline = null;
  while (more[0] === '--env' || more[0] === '--timeout') {
    if (more[0] === '--timeout') {
      deadline = Number(more[1]);
    } else {
      const [name, value] = more[1].split('=', 2);
      env[name] = value;
    }
    more.splice(0, 2);
  }
  // Every agy run has a deadline the helper enforces itself.
  assert.ok(deadline > 0);
  const [program, ...rest] = more;
  if (program === 'agy' || program.endsWith('agy.exe')) {
    // agy's auto-updater would open a terminal window on Windows.
    assert.deepEqual(env, { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
  }
  const reply = replies[program];
  if (!reply) return { code: 127, stdout: '' };
  return typeof reply === 'function' ? reply(rest) : reply;
};

const agyUsage = JSON.stringify({
  command: {
    data: {
      groups: [
        {
          buckets: [{ remaining_fraction: 0.4, window: 'weekly' }],
          name: 'Gemini',
        },
      ],
    },
  },
  status: 'SUCCESS',
});

describe('Antigravity', () => {
  const usage = agyUsage;

  test('combines the CLI usage with the tier helper', async () => {
    const host = fakeHost({
      commands: {
        agy: (args) =>
          args[0] === '--version'
            ? { code: 0, stdout: 'agy 1.6.2\n' }
            : { code: 0, stdout: usage },
        powershell: {
          code: 0,
          stdout:
            '{"tierId":"g1-ultra-tier","tierName":"Google AI Ultra",' +
            '"credits":{"amount":1200,"minimum":50}}',
        },
      },
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.plan, 'Ultra');
    assert.deepEqual(result.extras, [
      {
        label: 'Credits',
        tip: 'Requests need at least 50 credits',
        value: '1200 AI credits',
      },
    ]);
    assert.equal(result.windows[0].remaining, 40);
    const tierCall = host.calls.exec.find(
      ([command]) => command === 'powershell',
    );
    assert.equal(tierCall.at(-1), '1.6.2');
  });

  test('the plan and credits are looked up again only after half an hour', async () => {
    const host = fakeHost({
      commands: {
        agy: { code: 0, stdout: usage },
        powershell: { code: 0, stdout: '{"tierId":"g1-pro-tier"}' },
      },
    });
    const collectors = createCollectors(host);
    const tierCalls = () =>
      host.calls.exec.filter(([command]) => command === 'powershell').length;
    await collectors.collectAntigravity();
    await collectors.collectAntigravity();
    assert.equal(tierCalls(), 1);
    host.advance(30 * 60 * 1_000 + 1);
    const result = await collectors.collectAntigravity();
    assert.equal(tierCalls(), 2);
    assert.equal(result.plan, 'Pro');
    assert.deepEqual(result.extras, []);
  });

  test('the tier lookup falls back to a known CLI version', async () => {
    const host = fakeHost({
      commands: {
        agy: (args) =>
          args[0] === '--version'
            ? { code: 1, stdout: '' }
            : { code: 0, stdout: usage },
        powershell: { code: 0, stdout: '{"tierId":"free-tier"}' },
      },
    });
    await createCollectors(host).collectAntigravity();
    const tierCall = host.calls.exec.find(
      ([command]) => command === 'powershell',
    );
    assert.equal(tierCall.at(-1), '1.5.20');
  });

  test('uses the Node helper off Windows', async () => {
    const host = fakeHost({
      commands: {
        agy: { code: 0, stdout: usage },
        node: { code: 0, stdout: '{"tierId":"free-tier"}' },
      },
      platform: 'linux',
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.plan, 'Free');
  });

  test('on Windows, agy runs through run-hidden.js without its updater', async () => {
    const host = fakeHost({
      commands: {
        node: runHidden({
          agy: (args) =>
            args[0] === '--version'
              ? { code: 0, stdout: '1.6.2\n' }
              : { code: 0, stdout: usage },
        }),
        powershell: (args) => ({
          code: args.at(-1) === '1.6.2' ? 0 : 1,
          stdout: '{"tierId":"g1-pro-tier"}',
        }),
      },
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.windows[0].remaining, 40);
    assert.equal(result.plan, 'Pro');
    assert.equal(
      host.calls.exec.some(([command]) => command === 'agy'),
      false,
    );
  });

  test('the helper tries the install folder when agy is not on PATH', async () => {
    const host = fakeHost({
      commands: {
        node: runHidden({
          'C:/Users/me/AppData/Local/agy/bin/agy.exe': {
            code: 0,
            stdout: usage,
          },
        }),
      },
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.windows[0].remaining, 40);
  });

  test('once Node has answered, a failed helper run never starts agy directly', async () => {
    let helperRuns = 0;
    const host = fakeHost({
      commands: {
        agy: { code: 0, stdout: usage },
        node: (args) => {
          helperRuns += 1;
          // The first refresh's runs (usage and version) answer; later ones
          // fail as a Herdr timeout would.
          return helperRuns <= 2
            ? runHidden({ agy: { code: 0, stdout: usage } })(args)
            : null;
        },
        powershell: { code: 0, stdout: '{"tierId":"free-tier"}' },
      },
    });
    const collectors = createCollectors(host);
    const first = await collectors.collectAntigravity();
    assert.equal(first.status, 'ok');
    assert.equal(await collectors.collectAntigravity(), null);
    assert.equal(
      host.calls.exec.some(([command]) => command === 'agy'),
      false,
    );
  });

  test('no agy behind the helper means no card', async () => {
    const host = fakeHost({ commands: { node: runHidden({}) } });
    assert.equal(await createCollectors(host).collectAntigravity(), null);
  });

  test('a logged-out CLI asks to sign in', async () => {
    // agy's real reply without a login: JSON on stdout, exit code 1.
    const loggedOut = JSON.stringify({
      error: 'authentication failed or timed out',
      status: 'ERROR',
    });
    const host = fakeHost({
      commands: {
        agy: {
          code: 1,
          stderr:
            "Error: authentication required. Run 'agy' to log in, then retry.",
          stdout: loggedOut,
        },
      },
      platform: 'linux',
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.status, 'unavailable');
    assert.equal(result.message, 'Run agy to sign in');
  });

  test('an authentication timeout is not taken for a missing login', async () => {
    const stdout =
      '{"status":"ERROR","error":"authentication failed or timed out"}';
    const host = fakeHost({
      commands: { agy: { code: 1, stderr: '', stdout } },
      platform: 'linux',
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.message, 'Antigravity CLI failed (exit 1)');
  });

  test('a failing CLI is reported so the last reading is kept', async () => {
    const host = fakeHost({ commands: { agy: { code: 1, stdout: '' } } });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.status, 'unavailable');
    assert.equal(result.message, 'Antigravity CLI failed (exit 1)');
  });

  test('no CLI means no card', async () => {
    assert.equal(await createCollectors(fakeHost()).collectAntigravity(), null);
  });
});

describe('Antigravity tier lookup', () => {
  // agy renews an expired login while it answers; the lookup reads it after.
  test('the tier is looked up only after agy reported usage', async () => {
    let answered = false;
    let lookedUpEarly = false;
    const host = fakeHost({
      commands: {
        agy: (args) =>
          args.includes('/usage')
            ? new Promise((resolve) => {
                setTimeout(() => {
                  answered = true;
                  resolve({ code: 0, stdout: agyUsage });
                }, 20);
              })
            : { code: 0, stdout: 'agy 1.6.2' },
        powershell: () => {
          lookedUpEarly = !answered;
          return { code: 0, stdout: '{"tierId":"g1-pro-tier"}' };
        },
      },
    });
    const result = await createCollectors(host).collectAntigravity();
    assert.equal(result.plan, 'Pro');
    assert.equal(lookedUpEarly, false);
  });

  test('a signed-out agy does not look up the tier', async () => {
    const host = fakeHost({
      commands: {
        agy: {
          code: 1,
          stderr: 'Error: authentication required.',
          stdout: '',
        },
        powershell: { code: 0, stdout: '{"tierId":"g1-pro-tier"}' },
      },
    });
    await createCollectors(host).collectAntigravity();
    assert.equal(
      host.calls.exec.some(([command]) => command === 'powershell'),
      false,
    );
  });
});

const PLAN = '{"tierId":"g1-pro-tier","credits":{"amount":90,"minimum":50}}';

const retriesAfter = async (failure) => {
  let reply = failure;
  const host = fakeHost({
    commands: {
      agy: { code: 0, stdout: agyUsage },
      powershell: () => reply,
    },
  });
  const collectors = createCollectors(host);
  const failed = await collectors.collectAntigravity();
  assert.equal(failed.plan, null);
  assert.equal(failed.paysOn, false);
  reply = { code: 0, stdout: PLAN };
  const result = await collectors.collectAntigravity();
  return { paysOn: result.paysOn, plan: result.plan };
};

test('a failed plan lookup is tried again on the next reading', async () => {
  const failures = [
    { code: 1, stdout: '' },
    { code: 0, stdout: '{"error":"tier unavailable"}' },
  ];
  for (const failure of failures) {
    const retried = await retriesAfter(failure);
    assert.deepEqual(retried, { paysOn: true, plan: 'Pro' });
  }
});

test('after a refused Keychain, the plan lookup leaves it alone for an hour', async () => {
  const asked = [];
  const host = fakeHost({
    commands: {
      agy: { code: 0, stdout: agyUsage },
      node: (args) => {
        const paused = args.includes('--no-store');
        asked.push(!paused);
        const refusal = paused ? {} : { storeRefused: true };
        return {
          code: 0,
          stdout: JSON.stringify({ error: 'no Antigravity login', ...refusal }),
        };
      },
    },
    platform: 'macos',
  });
  const collectors = createCollectors(host);
  await collectors.collectAntigravity();
  await collectors.collectAntigravity();
  assert.deepEqual(asked, [true, false]);
  host.advance(60 * 60 * 1_000 + 1);
  await collectors.collectAntigravity();
  assert.deepEqual(asked, [true, false, true]);
});

test('a slow plan lookup leaves the usage shown, and runs once', async () => {
  const lookups = [];
  const host = fakeHost({
    commands: {
      agy: { code: 0, stdout: agyUsage },
      powershell: () =>
        new Promise((resolve) => {
          lookups.push(resolve);
        }),
    },
  });
  const { collectAll } = createCollectors(host);
  const late = [];
  const read = async () => {
    const { providers } = await collectAll({
      onLate: (parts) => {
        late.push(parts);
      },
    });
    return providers.find((p) => p.id === 'antigravity');
  };
  const card = await read();
  assert.equal(card.status, 'ok');
  assert.equal(card.plan, null);
  await read();
  assert.equal(lookups.length, 1);
  lookups[0]({ code: 0, stdout: PLAN });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.deepEqual(
    late.map(({ id, paysOn, plan }) => [id, paysOn, plan]),
    [['antigravity', true, 'Pro']],
  );
  const known = await read();
  assert.equal(known.plan, 'Pro');
  // Looked up again, the last one stays meanwhile.
  host.advance(31 * 60 * 1_000);
  const later = await read();
  assert.equal(later.plan, 'Pro');
  assert.equal(lookups.length, 2);
  // A failed lookup leaves it too, and is tried again.
  lookups[1]({ code: 1, stdout: '' });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(late.length, 1);
  const kept = await read();
  assert.equal(kept.plan, 'Pro');
  assert.equal(lookups.length, 3);
});
