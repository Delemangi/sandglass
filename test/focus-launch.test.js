import assert from 'node:assert/strict';
import { test } from 'node:test';

import { moved } from '../mods/sandglass/drag.js';
import {
  dimmingOn,
  focusedAgent,
  isDimmed,
  NO_TERMINAL,
  profileFromArgv,
} from '../mods/sandglass/focus.js';
import {
  launchCommand,
  launchPlace,
  wantsLaunch,
} from '../mods/sandglass/launch.js';
import { sortProviders } from '../mods/sandglass/state.js';

const term = (address, key, labels = {}) => ({
  address,
  labels,
  program: { agent: key !== 'shell', key },
});

test('focusedAgent reads the focused terminal and its profile label', () => {
  const terminals = [
    term('t1', 'claude'),
    term('t2', 'claude', { 'sandglass.profile': '.claude-work' }),
    term('t3', 'shell'),
  ];
  assert.deepEqual(focusedAgent({ terminal: 't1' }, terminals), {
    profile: null,
    program: 'claude',
  });
  assert.deepEqual(focusedAgent({ shown: 't2', terminal: 't1' }, terminals), {
    profile: '.claude-work',
    program: 'claude',
  });
  assert.equal(focusedAgent({ terminal: 't3' }, terminals), null);
  assert.equal(focusedAgent({ terminal: null }, terminals), NO_TERMINAL);
  assert.equal(focusedAgent(null, terminals), NO_TERMINAL);
});

test('a terminal started with a login folder on its command line names it', () => {
  assert.equal(
    profileFromArgv([
      '/usr/bin/env',
      'CLAUDE_CONFIG_DIR=/home/me/.claude-2',
      'claude',
    ]),
    '.claude-2',
  );
  assert.equal(
    profileFromArgv([
      'wsl.exe',
      '-d',
      'Ubuntu',
      'CODEX_HOME=/home/me/.codex-work/',
    ]),
    '.codex-work',
  );
  assert.equal(profileFromArgv(['pwsh.exe', '-NoExit']), null);
  assert.equal(profileFromArgv(), null);
  const terminals = [
    {
      address: 't9',
      argv: [
        '/usr/bin/env',
        String.raw`CLAUDE_CONFIG_DIR=C:\Users\me\.claude-3`,
        'claude',
      ],
      labels: {},
      program: { agent: true, key: 'claude' },
    },
  ];
  assert.deepEqual(focusedAgent({ terminal: 't9' }, terminals), {
    profile: '.claude-3',
    program: 'claude',
  });
});

test('isDimmed keeps the focused agent and its login lit', () => {
  const agent = { profile: '.claude', program: 'claude' };
  assert.equal(
    isDimmed({ profile: '.claude', program: 'claude' }, agent),
    false,
  );
  assert.equal(
    isDimmed({ profile: '.claude-2', program: 'claude' }, agent),
    true,
  );
  assert.equal(isDimmed({ program: 'codex' }, agent), true);
  // A card without a profile is lit for any login of its program.
  assert.equal(isDimmed({ program: 'claude' }, agent), false);
  assert.equal(isDimmed({ program: 'claude' }, null), true);
  // An unlabelled terminal keeps every login of its program lit, but not
  // the desktop app's card.
  const unknown = { profile: null, program: 'claude' };
  assert.equal(
    isDimmed({ profile: '.claude', program: 'claude' }, unknown),
    false,
  );
  assert.equal(
    isDimmed({ profile: '.claude-2', program: 'claude' }, unknown),
    false,
  );
  assert.equal(isDimmed({ program: 'codex' }, unknown), true);
  assert.equal(
    isDimmed(
      { launch: false, profile: 'desktop-app', program: 'claude' },
      unknown,
    ),
    true,
  );
});

test('dimmingOn is off unless the props or the toggle turn it on', () => {
  assert.equal(dimmingOn(null, { focus: false }), false);
  assert.equal(dimmingOn(null, { focus: true }), true);
  assert.equal(dimmingOn({ focus: false }, { focus: true }), false);
  assert.equal(dimmingOn({ focus: true }, { focus: false }), true);
});

const agents = [
  { installed: true, key: 'claude', run: ['claude'] },
  { installed: false, key: 'codex', run: ['codex'] },
];

test('wantsLaunch is ctrl- or cmd-click', () => {
  assert.equal(wantsLaunch({ modifiers: { control: true } }), true);
  assert.equal(wantsLaunch({ modifiers: { platform: true } }), true);
  assert.equal(wantsLaunch({ modifiers: {} }), false);
  assert.equal(wantsLaunch(null), false);
});

test("launchCommand runs Herdr's agent in the focused folder", () => {
  const claude = { profile: '.claude', program: 'claude' };
  assert.deepEqual(
    launchCommand(claude, { agents, cwd: 'E:/work', platform: 'windows' }),
    { argv: ['claude'], folder: 'E:/work' },
  );
  // Not installed here, and no props entry: nothing to run.
  assert.equal(
    launchCommand({ program: 'codex' }, { agents, platform: 'windows' }),
    null,
  );
  assert.equal(
    launchCommand(
      { launch: false, program: 'claude' },
      { agents, platform: 'macos' },
    ),
    null,
  );
});

// A tab's command as Herdr starts it on Windows.
const throughShell = (argv) => {
  const words = argv.map((part) => `'${part.replaceAll("'", "''")}'`);
  return ['pwsh.exe', '-NoExit', '-Command', `& ${words.join(' ')}`];
};

test('launchCommand gives another login folder its variable', () => {
  const work = {
    configDir: '/Users/me/.claude-acme',
    profile: '.claude-acme',
    program: 'claude',
  };
  assert.deepEqual(launchCommand(work, { agents, platform: 'macos' }).argv, [
    '/usr/bin/env',
    'CLAUDE_CONFIG_DIR=/Users/me/.claude-acme',
    'claude',
  ]);
  const envHelper = 'C:/app/mods/sandglass/with-env.ps1';
  const windows = launchCommand(work, {
    agents,
    envHelper,
    platform: 'windows',
  });
  assert.deepEqual(windows.argv, [
    'powershell',
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    envHelper,
    'CLAUDE_CONFIG_DIR=/Users/me/.claude-acme',
    'claude',
  ]);
  // Focus dimming reads the login from that command line, also when Herdr
  // starts it through a shell.
  assert.equal(profileFromArgv(windows.argv), '.claude-acme');
  assert.equal(profileFromArgv(throughShell(windows.argv)), '.claude-acme');
  // A prompt that only mentions the variable names no login.
  const prompt = ['claude', "why is 'CLAUDE_CONFIG_DIR=/tmp/foo' ignored?"];
  assert.equal(profileFromArgv(prompt), null);
  assert.equal(profileFromArgv(throughShell(prompt)), null);
  const props = { launch: { 'claude:.claude-acme': ['claude-work', '{cwd}'] } };
  assert.deepEqual(
    launchCommand(work, { agents, cwd: 'D:/x', platform: 'windows', props })
      .argv,
    ['claude-work', 'D:/x'],
  );
});

test('launchCommand runs a WSL card inside its distribution', () => {
  const codex = {
    configDir: '//wsl.localhost/Ubuntu/home/me/.codex-2',
    profile: '.codex-2',
    program: 'codex',
    wsl: 'Ubuntu',
    wslUser: 'me',
  };
  const { argv } = launchCommand(codex, {
    agents,
    cwd: 'E:/work',
    platform: 'windows',
  });
  assert.deepEqual(argv.slice(0, 7), [
    'wsl.exe',
    '-d',
    'Ubuntu',
    '-u',
    'me',
    '--cd',
    '/mnt/e/work',
  ]);
  assert.deepEqual(argv.slice(-3), [
    '/usr/bin/env',
    'CODEX_HOME=/home/me/.codex-2',
    'codex',
  ]);
  const props = { launch: { 'codex:wsl': ['my-codex'] } };
  assert.deepEqual(
    launchCommand(codex, { agents, platform: 'windows', props }).argv,
    ['my-codex'],
  );
  // A folder's command is for the one on Windows.
  const both = { launch: { 'codex:.codex-2': ['win'], ...props.launch } };
  assert.deepEqual(
    launchCommand(codex, { agents, platform: 'windows', props: both }).argv,
    ['my-codex'],
  );
});

test('moved puts a card where another one is', () => {
  assert.deepEqual(moved(['a', 'b', 'c'], 'a', 'c'), ['b', 'c', 'a']);
  assert.deepEqual(moved(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b']);
  assert.equal(moved(['a', 'b'], 'a', 'a'), null);
  assert.equal(moved(['a', 'b'], 'a', 'x'), null);
});

const card = (id, name, status = 'ok') => ({ id, name, status, windows: [] });

test('sortProviders follows the dragged order, new cards by name, attention last', () => {
  const cards = [
    card('codex', 'Codex'),
    card('claude', 'Claude'),
    card('copilot', 'Copilot'),
    card('cursor', 'Cursor', 'unavailable'),
  ];
  assert.deepEqual(
    sortProviders(cards, ['codex', 'cursor']).map((c) => c.id),
    ['codex', 'claude', 'copilot', 'cursor'],
  );
  assert.deepEqual(
    sortProviders(cards).map((c) => c.id),
    ['claude', 'codex', 'copilot', 'cursor'],
  );
});

test('launchPlace stays on this computer', () => {
  const home = 'C:/Users/me';
  const here = { active: false, id: 's1', machine: null };
  const mac = { active: true, id: 'mac/s1', machine: 'mac' };
  const place = (focused, ...spaces) => launchPlace({ focused, home, spaces });
  assert.deepEqual(place({ cwd: 'E:/work', space: 's1' }, here), {
    command: 'tab.new',
    cwd: 'E:/work',
    target: {},
  });
  assert.deepEqual(place(null), { command: 'tab.new', cwd: null, target: {} });
  // A Mac terminal, or only its space, is shown.
  for (const focused of [{ cwd: '/Users/me', space: 'mac/s1' }, null]) {
    assert.deepEqual(place(focused, mac, here), {
      command: 'tab.new',
      cwd: null,
      target: { folder: home, space: 's1' },
    });
  }
  assert.deepEqual(place(null, mac), {
    command: 'space.new',
    cwd: null,
    target: { folder: home, machine: '' },
  });
});

test('a terminal on another machine lights no card', () => {
  const program = { agent: true, key: 'claude' };
  const agent = focusedAgent({ terminal: 'mac/t1' }, [
    { address: 'mac/t1', program },
  ]);
  assert.equal(agent, null);
  assert.equal(isDimmed({ program: 'claude' }, agent), true);
});
