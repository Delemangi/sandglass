import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createCollectors } from '../mods/sandglass/providers/index.js';
import {
  distroSlug,
  isDuplicate,
  NOT_FOUND,
  parseWslPath,
  toLinuxPath,
  toWindowsPath,
  usersByHome,
  wslArgs,
  wslCard,
  wslPlaces,
} from '../mods/sandglass/wsl.js';
import { CLAUDE_URL, claudeLogin, claudeUsage } from './claude-fixtures.js';
import { fakeHost, json } from './fake-host.js';

const UBUNTU = '//wsl.localhost/Ubuntu/home/me';
const LOGIN = claudeLogin()['.claude/.credentials.json'];

test('parseWslPath reads both spellings and back slashes', () => {
  assert.deepEqual(parseWslPath('//wsl.localhost/Ubuntu/home/me'), {
    distro: 'Ubuntu',
    path: '/home/me',
  });
  assert.deepEqual(parseWslPath(String.raw`\\wsl$\Debian\root\.codex`), {
    distro: 'Debian',
    path: '/root/.codex',
  });
  assert.deepEqual(parseWslPath('//wsl.localhost/Ubuntu'), {
    distro: 'Ubuntu',
    path: '/',
  });
  assert.equal(parseWslPath('C:/Users/me'), null);
  assert.equal(parseWslPath('//server/share'), null);
});

test('toWindowsPath maps the distribution and its drives back', () => {
  for (const [path, windows] of [
    ['/home/me/.claude', `${UBUNTU}/.claude`],
    ['/mnt/d/x', 'D:/x'],
    ['.claude', '.claude'],
    [UBUNTU, UBUNTU],
  ]) {
    assert.equal(toWindowsPath(path, 'Ubuntu'), windows);
  }
});

test('toLinuxPath maps the distribution and drives, and keeps other text', () => {
  assert.equal(toLinuxPath(`${UBUNTU}/.claude`, 'ubuntu'), '/home/me/.claude');
  assert.equal(
    toLinuxPath(String.raw`E:\sandglass`, 'Ubuntu'),
    '/mnt/e/sandglass',
  );
  assert.equal(toLinuxPath('C:', 'Ubuntu'), '/mnt/c/');
  assert.equal(toLinuxPath('-p', 'Ubuntu'), '-p');
  // Another distribution's path is left alone.
  assert.equal(
    toLinuxPath('//wsl.localhost/Debian/root', 'Ubuntu'),
    '//wsl.localhost/Debian/root',
  );
});

test('wslArgs runs a Linux program from a folder, with paths mapped', () => {
  const args = wslArgs(
    'Ubuntu',
    ['/usr/bin/env', `CLAUDE_CONFIG_DIR=${UBUNTU}/.claude-2`, 'claude'],
    { cwd: 'E:/work', user: 'me' },
  );
  assert.deepEqual(args.slice(0, 9), [
    '-d',
    'Ubuntu',
    '-u',
    'me',
    '--cd',
    '/mnt/e/work',
    '--exec',
    'bash',
    '-c',
  ]);
  assert.deepEqual(args.slice(10), [
    '/usr/bin/env',
    'CLAUDE_CONFIG_DIR=/home/me/.claude-2',
    'claude',
  ]);
  assert.equal(wslArgs('Ubuntu', ['codex'])[3], '~');
});

test('distroSlug and wslPlaces name each home', () => {
  assert.equal(distroSlug('Ubuntu-24.04'), 'ubuntu-24-04');
  assert.equal(distroSlug('...'), 'wsl');
  const one = wslPlaces([{ distro: 'Ubuntu', home: UBUNTU }]);
  assert.deepEqual(
    one.map((p) => [p.key, p.where]),
    [['ubuntu', 'WSL']],
  );
  const several = wslPlaces([
    { distro: 'Ubuntu', home: UBUNTU },
    { distro: 'Ubuntu', home: '//wsl.localhost/Ubuntu/home/ana' },
    { distro: 'Debian', home: '//wsl.localhost/Debian/home/me' },
  ]);
  assert.deepEqual(
    several.map((p) => [p.key, p.where]),
    [
      ['ubuntu-me', 'WSL Ubuntu'],
      ['ubuntu-ana', 'WSL Ubuntu'],
      ['debian', 'WSL Debian'],
    ],
  );
});

const keys = (homes) => wslPlaces(homes).map((p) => p.key);

test('a home two users share is the first one', () => {
  const users = usersByHome(
    'root:x:0:0:root:/root:/bin/bash\noperator:x:11:0:operator:/root:/sbin/nologin\nme:x:1000:1000::/home/me:/bin/bash\n',
  );
  assert.equal(users.get('/root'), 'root');
  assert.equal(users.get('/home/me'), 'me');
});

test("root's home leaves the other cards' ids alone", () => {
  const root = { distro: 'Ubuntu', home: '//wsl.localhost/Ubuntu/root' };
  assert.deepEqual(keys([root]), ['ubuntu']);
  assert.deepEqual(keys([{ distro: 'Ubuntu', home: UBUNTU }, root]), [
    'ubuntu',
    'ubuntu-root',
  ]);
});

test('wslCard renames a card and keeps where to renew it', () => {
  const card = wslCard(
    { account: 'Team', id: 'claude', renew: { dir: '' } },
    { distro: 'Ubuntu', key: 'ubuntu', user: 'me', where: 'WSL' },
  );
  assert.equal(card.wslUser, 'me');
  assert.equal(card.id, 'claude-wsl-ubuntu');
  assert.equal(card.account, 'WSL · Team');
  assert.equal(card.wsl, 'Ubuntu');
  assert.deepEqual(card.renew, { dir: '', wsl: 'ubuntu' });
});

test('isDuplicate needs the same readings and the same person', () => {
  const windows = [{ label: '5-hour', remaining: 40, resetsAt: 1 }];
  const mine = [
    { account: 'Default · me@x.com', program: 'codex', windows },
    { account: 'Personal', program: 'claude', windows },
    { account: null, program: 'opencode', windows },
  ];
  const codex = { account: 'me@x.com', program: 'codex', windows };
  assert.equal(isDuplicate(codex, mine), true);
  assert.equal(isDuplicate({ ...codex, account: 'ana@x.com' }, mine), false);
  // Two personal logins with other readings are two logins.
  const claude = {
    account: 'Personal',
    program: 'claude',
    windows: [{ ...windows[0], remaining: 90 }],
  };
  assert.equal(isDuplicate(claude, mine), false);
  const opencode = { account: null, program: 'opencode', windows };
  assert.equal(isDuplicate(opencode, mine), true);
  const other = { ...opencode, windows: [{ ...windows[0], remaining: 9 }] };
  assert.equal(isDuplicate(other, mine), false);
  assert.equal(isDuplicate({ ...opencode, windows: [] }, mine), false);
});

const FIND_WSL = 'find-wsl.js';

// A Windows machine with Ubuntu running (or, with `running: false`, none;
// with `installed: false`, no distribution at all).
const wslHost = ({
  files = {},
  installed = true,
  running = true,
  ...rest
} = {}) => {
  const host = fakeHost({
    agents: [{ installed: false, key: 'claude' }],
    commands: {
      node: (args) => {
        if (args[0].endsWith(FIND_WSL)) {
          const homes = running ? [{ distro: 'Ubuntu', home: UBUNTU }] : [];
          return { code: 0, stdout: JSON.stringify({ homes, installed }) };
        }
        return { code: 0, stdout: '{"profiles":[".claude"]}' };
      },
      'wsl.exe': () => ({ code: 127, stderr: NOT_FOUND, stdout: '' }),
    },
    files,
    replies: { [CLAUDE_URL]: json(200, claudeUsage) },
    ...rest,
  });
  const read = host.readTextFile;
  host.reads = [];
  host.readTextFile = (file) => {
    host.reads.push(file);
    return read(file);
  };
  return host;
};

const claudeStates = async (files) => {
  const agents = [{ installed: true, key: 'claude' }];
  const { collectAll } = createCollectors(wslHost({ agents, files }));
  const { providers } = await collectAll({ only: new Set(['claude']) });
  return providers.map((p) => `${p.id}: ${p.status}`);
};

const ubuntuHome = (folder, user) => ({
  distro: 'Ubuntu',
  home: `//wsl.localhost/Ubuntu${folder}`,
  user,
});

test('a user added beside root is not read as root', async () => {
  const homes = [ubuntuHome('/root', 'root')];
  const host = wslHost();
  const { exec } = host;
  const users = [];
  host.exec = (command, args, options) => {
    if (command === 'wsl.exe') users.push(args[args.indexOf('-u') + 1]);
    return String(args[0]).endsWith(FIND_WSL)
      ? { code: 0, stdout: JSON.stringify({ homes, installed: true }) }
      : exec(command, args, options);
  };
  const { renewClaude } = createCollectors(host);
  await renewClaude({ wsl: 'ubuntu' });
  assert.deepEqual([...new Set(users)], ['root']);
  homes.unshift(ubuntuHome('/home/me', 'me'));
  users.length = 0;
  await renewClaude({ wsl: 'ubuntu' });
  assert.deepEqual([...new Set(users)], ['me']);
});

describe('WSL', () => {
  test('a login emptied long ago shows only without another one', async () => {
    const emptied = {
      claudeAiOauth: { accessToken: '', refreshTokenExpiresAt: 1 },
    };
    const inWsl = `${UBUNTU}/.claude/.credentials.json`;
    const onWindows = { '.claude/.credentials.json': emptied };
    assert.deepEqual(await claudeStates({ ...onWindows, [inWsl]: LOGIN }), [
      'claude-wsl-ubuntu: ok',
    ]);
    assert.deepEqual(await claudeStates({ [inWsl]: emptied }), [
      'claude-wsl-ubuntu: unavailable',
    ]);
    assert.deepEqual(await claudeStates({ ...onWindows, [inWsl]: emptied }), [
      'claude: unavailable',
    ]);
  });

  test('a login inside a running distribution gets its own card', async () => {
    const host = wslHost({
      files: { [`${UBUNTU}/.claude/.credentials.json`]: LOGIN },
    });
    const { providers, removed } = await createCollectors(host).collectAll({
      slow: false,
    });
    const claude = providers.filter((p) => p.program === 'claude');
    assert.deepEqual(
      claude.map((p) => [p.id, p.wsl]),
      [['claude-wsl-ubuntu', 'Ubuntu']],
    );
    assert.ok(claude[0].account.startsWith('WSL'));
    // Missing on Windows: its Windows cards go, the WSL card stays.
    assert.ok(removed.includes('claude'));
  });

  test('a stopped distribution is never read, even when the settings name it', async () => {
    const host = wslHost({
      files: { [`${UBUNTU}/.claude/.credentials.json`]: LOGIN },
      running: false,
    });
    host.settings = () => ({ claude: [{ dir: `${UBUNTU}/.claude` }] });
    const { providers } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.equal(
      providers.some((p) => p.program === 'claude'),
      false,
    );
    assert.equal(
      host.reads.some((file) => file.startsWith('//wsl')),
      false,
    );
  });

  test('the settings can label a WSL folder', async () => {
    const host = wslHost({
      files: { [`${UBUNTU}/.claude/.credentials.json`]: LOGIN },
    });
    host.settings = () => ({
      claude: [{ dir: `${UBUNTU}/.claude`, label: 'Linux' }],
    });
    const { providers } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.deepEqual(
      providers.filter((p) => p.program === 'claude').map((p) => p.account),
      ['WSL · Linux'],
    );
  });

  test('the same login on Windows and in WSL shows once', async () => {
    const host = wslHost({
      agents: [{ installed: true, key: 'claude' }],
      files: {
        ...claudeLogin(),
        [`${UBUNTU}/.claude/.credentials.json`]: LOGIN,
      },
    });
    const { providers } = await createCollectors(host).collectAll({
      slow: false,
    });
    assert.deepEqual(
      providers.filter((p) => p.program === 'claude').map((p) => p.id),
      ['claude'],
    );
  });

  test('one login copied to Windows and WSL is asked once', async () => {
    const host = wslHost({
      agents: [{ installed: true, key: 'claude' }],
      files: {
        ...claudeLogin(),
        [`${UBUNTU}/.claude/.credentials.json`]: LOGIN,
      },
    });
    const collectors = createCollectors(host);
    await collectors.collectAll({ slow: false });
    await collectors.collectAll({ slow: false });
    const asked = host.calls.fetch.filter(({ url }) => url === CLAUDE_URL);
    assert.equal(asked.length, 2);
  });

  test('the running distributions are asked on every refresh', async () => {
    const host = wslHost();
    const collectors = createCollectors(host);
    await collectors.collectAll({ slow: false });
    await collectors.collectAll({ slow: false });
    const lists = host.calls.exec.filter(([, script]) =>
      String(script).endsWith(FIND_WSL),
    );
    assert.equal(lists.length, 2);
  });

  test('a PC without WSL is not asked again for an hour', async () => {
    const host = wslHost({ installed: false, running: false });
    let now = 1_000_000;
    host.now = () => now;
    const collectors = createCollectors(host);
    const lists = () =>
      host.calls.exec.filter(([, script]) => String(script).endsWith(FIND_WSL))
        .length;
    await collectors.collectAll({ slow: false });
    await collectors.collectAll({ slow: false });
    assert.equal(lists(), 1);
    now += 61 * 60 * 1_000;
    await collectors.collectAll({ slow: false });
    assert.equal(lists(), 2);
  });

  test('`wsl: false` turns WSL off', async () => {
    const host = wslHost({
      files: { [`${UBUNTU}/.claude/.credentials.json`]: LOGIN },
    });
    host.settings = () => ({ wsl: false });
    await createCollectors(host).collectAll({ slow: false });
    assert.equal(
      host.calls.exec.some(([, script]) => String(script).endsWith(FIND_WSL)),
      false,
    );
  });

  test('a WSL login is renewed inside its distribution', async () => {
    const host = wslHost();
    host.calls.exec.length = 0;
    const renewed = await createCollectors(host).renewClaude({
      dir: `${UBUNTU}/.claude-2`,
      wsl: 'ubuntu',
    });
    assert.equal(renewed, false);
    const call = host.calls.exec.find(([command]) => command === 'wsl.exe');
    assert.ok(call.includes('CLAUDE_CONFIG_DIR=/home/me/.claude-2'));
    assert.deepEqual(call.slice(1, 5), [
      '-d',
      'Ubuntu',
      '--cd',
      '/home/me/.claude-2',
    ]);
  });

  test('a WSL login is not renewed once its distribution stopped', async () => {
    const host = wslHost({ running: false });
    const renewed = await createCollectors(host).renewClaude({
      dir: '',
      wsl: 'ubuntu',
    });
    assert.equal(renewed, false);
    assert.equal(
      host.calls.exec.some(([command]) => command === 'wsl.exe'),
      false,
    );
  });
});

test('isDuplicate knows a card without limits by its name and note', () => {
  const card = {
    account: 'me',
    note: '2111 AI credits used',
    program: 'copilot',
    windows: [],
  };
  assert.ok(isDuplicate(card, [card]));
  assert.ok(!isDuplicate(card, [{ ...card, account: 'you' }]));
  assert.ok(!isDuplicate({ ...card, note: null }, [{ ...card, note: null }]));
});

const NODE_ANSWER = {
  code: 0,
  stdout: JSON.stringify({ profiles: ['.claude', '.claude-2'] }),
};
const SECOND_LOGIN = {
  claudeAiOauth: { ...LOGIN.claudeAiOauth, accessToken: 'second' },
};
const guestHost = ({ commands, settings }) => ({
  ...fakeHost({
    agents: [{ installed: true, key: 'claude' }],
    commands,
    files: {
      '/home/me/.claude-2/.credentials.json': SECOND_LOGIN,
      '/home/me/.claude/.credentials.json': LOGIN,
    },
    guest: UBUNTU.split('/', 4)[3],
    platform: 'linux',
    replies: { [CLAUDE_URL]: json(200, claudeUsage) },
  }),
  appHome: () => String.raw`C:\Users\me\.config\herdr-app`,
  home: () => '/home/me',
  settings: () => settings,
});
const HELPER = 'Users/me/.config/herdr-app/mods/sandglass/find-profiles.js';
const helperCalls = (host) =>
  host.calls.exec.filter((call) =>
    call.some((part) => part.endsWith('find-profiles.js')),
  );

const WINDOWS_ONLY = /find-wsl\.js$|^powershell$/u;

describe('with Herdr itself in a distribution', () => {
  test('its own Node runs the helpers, by their path there', async () => {
    const host = guestHost({ commands: { node: NODE_ANSWER } });
    await createCollectors(host).collectClaude();
    assert.deepEqual(
      helperCalls(host).map((call) => call.slice(0, 3)),
      [['node', `/mnt/c/${HELPER}`, '.claude']],
    );
  });

  test("Windows' Node does when it has none, or one that fails", async () => {
    for (const node of [undefined, { code: 2, stdout: '' }]) {
      const host = guestHost({ commands: { node, 'node.exe': NODE_ANSWER } });
      await createCollectors(host).collectClaude();
      const call = helperCalls(host).at(-1).slice(0, 5);
      assert.deepEqual(
        call.map((part) => part.replaceAll('\\', '/')),
        ['node.exe', `C:/${HELPER}`, '--home', UBUNTU, '.claude'],
      );
    }
  });

  test("gives Windows' Node a big .claude.json by its Windows path", async () => {
    const host = guestHost({ commands: { 'node.exe': NODE_ANSWER } });
    await createCollectors(host).collectClaude();
    const files = host.calls.exec
      .filter((call) => call[1]?.endsWith('claude-document.js'))
      .filter(([command]) => command === 'node.exe')
      .map((call) => call.at(-1));
    assert.ok(files.includes(`${UBUNTU}/.claude.json`));
  });

  test("Refresh never runs Windows' claude", async () => {
    const host = guestHost({
      commands: { bash: { code: 0, stdout: 'OK' } },
    });
    const dir = '/home/me/.claude-2';
    assert.equal(await createCollectors(host).renewClaude({ dir }), true);
    const [bash, , script, ...argv] = host.calls.exec.at(-1);
    assert.equal(bash, 'bash');
    assert.ok(script.includes("grep -v '^/mnt/'"));
    assert.deepEqual(argv.slice(0, 3), [
      '/usr/bin/env',
      `CLAUDE_CONFIG_DIR=${dir}`,
      'claude',
    ]);
  });

  test('reads no distribution as another machine, and folders of both', async () => {
    const host = guestHost({
      commands: { node: NODE_ANSWER },
      settings: {
        claude: [
          { dir: 'C:/Users/me/.claude-win', label: 'Win' },
          { dir: `${UBUNTU}/.claude-2`, label: 'Two' },
        ],
      },
    });
    const read = [];
    const { readTextFile } = host;
    host.readTextFile = (file) => {
      read.push(file);
      return readTextFile(file);
    };
    const { providers } = await createCollectors(host).collectAll();
    assert.ok(providers.some(({ account }) => account === 'Two'));
    assert.ok(read.includes('/mnt/c/Users/me/.claude-win/.credentials.json'));
    assert.ok(read.includes('/home/me/.claude-2/.credentials.json'));
    assert.ok(read.every((file) => !file.startsWith('//wsl')));
    assert.ok(host.calls.exec.flat().every((part) => !WINDOWS_ONLY.test(part)));
  });
});

test('a copy that matches again goes at once', async () => {
  const host = wslHost({
    agents: [{ installed: true, key: 'claude' }],
    files: {
      '.claude/.credentials.json': { claudeAiOauth: { accessToken: 'one' } },
      [`${UBUNTU}/.claude/.credentials.json`]: {
        claudeAiOauth: { accessToken: 'two' },
      },
    },
  });
  const { hidden, providers } = await createCollectors(host).collectAll({
    only: new Set(['claude']),
  });
  assert.deepEqual(
    providers.map((p) => p.id),
    ['claude'],
  );
  assert.deepEqual(hidden, ['claude-wsl-ubuntu']);
});

// The fake helper lists ".claude" for Codex too.
const isReal = (id) => !id.startsWith('codex-claude');

test('a login copied from Windows takes its WSL card away at once', async () => {
  const codex = { tokens: { access_token: 'same' } };
  const host = wslHost({
    agents: [
      { installed: true, key: 'claude' },
      { installed: true, key: 'codex' },
    ],
    files: {
      ...claudeLogin(),
      '.codex/auth.json': codex,
      [`${UBUNTU}/.claude/.credentials.json`]: LOGIN,
      [`${UBUNTU}/.codex/auth.json`]: codex,
    },
  });
  const { hidden } = await createCollectors(host).collectAll({
    only: new Set(['claude', 'codex']),
  });
  assert.deepEqual(hidden.filter((id) => isReal(id)).toSorted(), [
    'claude-wsl-ubuntu',
    'codex-wsl-ubuntu',
  ]);
});

test("a copied login leaves its account's other login in WSL its card", async () => {
  const files = {
    [`${UBUNTU}/.config/github-copilot/apps.json`]: {
      'github.com:a': { oauth_token: 'copied', user: 'alice' },
      'github.com:b': { oauth_token: 'own', user: 'alice' },
    },
  };
  const host = wslHost({
    agents: [{ installed: true, key: 'copilot' }],
    files,
  });
  let isLimited = false;
  host.fetch = (_url, { headers }) =>
    Promise.resolve(
      json(isLimited && headers.Authorization.endsWith('copied') ? 429 : 200, {
        copilot_plan: 'individual',
        login: 'alice',
        quota_snapshots: { chat: { percent_remaining: 50 } },
      }),
    );
  const { collectAll } = createCollectors(host);
  const read = () => collectAll({ only: new Set(['copilot']) });
  const before = await read();
  assert.deepEqual(
    before.providers.map((p) => p.id),
    ['copilot-wsl-ubuntu'],
  );
  files['AppData/Local/github-copilot/apps.json'] = {
    'github.com:a': { oauth_token: 'copied', user: 'alice' },
  };
  isLimited = true;
  const { hidden, providers } = await read();
  assert.deepEqual(
    providers.map((p) => p.id),
    ['copilot', 'copilot-wsl-ubuntu'],
  );
  assert.deepEqual(hidden, []);
});
