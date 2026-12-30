import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import { fakeHost, HOME, json } from './fake-host.js';

const CODEX_URL = 'https://chatgpt.com/backend-api/wham/usage';
const COPILOT_URL = 'https://api.github.com/copilot_internal/user';
const codexUsage = {
  rate_limit: {
    primary_window: { limit_window_seconds: 604_800, used_percent: 10 },
  },
};
const CODEX_LOGIN = JSON.stringify({ tokens: { access_token: 'codex-token' } });
const COPILOT_LOGIN = JSON.stringify({ app: { oauth_token: 'gh-token' } });

test('two refreshes at once each get every card', async () => {
  const host = fakeHost({ files: { '.codex/auth.json': CODEX_LOGIN } });
  host.fetch = async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    return json(200, codexUsage);
  };
  const { collectAll } = createCollectors(host);
  const both = await Promise.all([
    collectAll({ slow: false }),
    collectAll({ slow: false }),
  ]);
  for (const { providers } of both) {
    assert.deepEqual(
      providers.map((p) => p.id),
      ['codex'],
    );
  }
});

describe('a rate-limited login that is also in WSL', () => {
  const WSL_HOME = '//wsl.localhost/Ubuntu/home/me';
  const homes = JSON.stringify({
    homes: [{ distro: 'Ubuntu', home: WSL_HOME }],
    installed: true,
  });

  for (const [program, file, text, url] of [
    ['codex', '.codex/auth.json', CODEX_LOGIN, CODEX_URL],
    ['copilot', '.config/github-copilot/apps.json', COPILOT_LOGIN, COPILOT_URL],
  ]) {
    test(`${program} is not asked again through WSL`, async () => {
      const host = fakeHost({
        commands: {
          node: (args) =>
            args[0].endsWith('find-wsl.js')
              ? { code: 0, stdout: homes }
              : { code: 2, stdout: '' },
        },
      });
      const places = [HOME.replaceAll('\\', '/'), WSL_HOME];
      host.readTextFile = (path) =>
        Promise.resolve(
          places.some((place) => path === `${place}/${file}`) ? text : null,
        );
      const asked = [];
      host.fetch = (to) => {
        asked.push(to);
        return Promise.resolve(json(429, {}));
      };
      const { collectAll } = createCollectors(host);
      for (let i = 0; i < 2; i++) {
        const { providers } = await collectAll({ slow: false });
        const cards = providers.filter((p) => p.program === program);
        assert.deepEqual(
          cards.map((p) => p.id),
          [program],
        );
      }
      assert.deepEqual(asked, [url]);
    });
  }
});
