// Card launch: ctrl-click (cmd-click on macOS) on a card opens a new tab in
// the focused terminal's folder, running that card's agent. Free of Herdr
// imports, so the Node tests can load it; actions.js opens the tab.
//
// A card runs the agent Herdr's new-tab menu knows for its program. Another
// login folder runs it with the folder in the CLI's variable (through `env`,
// or with-env.ps1 on Windows), and a WSL card runs it inside its distribution. A
// layout block's props can add or replace commands, keyed `<program>`,
// `<program>:<folder>` or `<program>:wsl`:
//   "launch": {
//     "claude:.claude-work": ["claude-work"],
//     "codex:wsl": ["wsl.exe", "--cd", "{cwd}", "-e", "bash", "-lic", "codex"]
//   }
// `{cwd}` becomes the focused terminal's folder (`~` when there is none).
import { POWERSHELL_ARGS } from './providers/shared.js';
import { wslArgs } from './wsl.js';

const CWD = '{cwd}';
// Where each CLI takes another login folder from.
const CONFIG_VARIABLES = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };

const isArgv = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((part) => typeof part === 'string');

// Whether a click should open the agent rather than the usage page.
export const wantsLaunch = (event) =>
  Boolean(event?.modifiers?.control || event?.modifiers?.platform);

// The agent's own command: from the props, or Herdr's. Herdr's is used for
// a WSL card even when the CLI isn't installed on Windows.
const agentArgv = (provider, { agents = [], table }) => {
  if (isArgv(table[provider.program])) return table[provider.program];
  const agent = agents.find((a) => a.key === provider.program);
  if (!isArgv(agent?.run)) return null;
  return provider.wsl || agent.installed ? agent.run : null;
};

// The command for a card that isn't in the props: Herdr's agent, given its
// login folder when it isn't the default one, inside WSL for a WSL card.
const defaultArgv = (provider, { agents, cwd, envHelper, platform, table }) => {
  const argv = agentArgv(provider, { agents, table });
  if (!argv) return null;
  const variable = CONFIG_VARIABLES[provider.program];
  const folder = provider.configDir ?? null;
  if (folder && !variable) return null;
  const assign = `${variable}=${folder}`;
  const env = folder ? ['/usr/bin/env', assign] : [];
  if (provider.wsl) {
    return [
      'wsl.exe',
      ...wslArgs(provider.wsl, [...env, ...argv], {
        cwd,
        user: provider.wslUser,
      }),
    ];
  }
  // Windows has no `env`. The assignment stays an argument of its own, so
  // focus.js can read the folder from the command line there too.
  return folder && platform === 'windows'
    ? ['powershell', ...POWERSHELL_ARGS, envHelper, assign, ...argv]
    : [...env, ...argv];
};

// Where the new tab goes: the focused terminal's folder, or, while a space on
// another machine is shown, the home folder in this computer's first space
// (a new one when it has none), as the logins and commands are this
// computer's. `cwd` is for launchCommand; `folder` and `space` are for Herdr.
export const launchPlace = ({ focused, home, spaces }) => {
  const shown =
    spaces.find((s) => s.id === focused?.space) ?? spaces.find((s) => s.active);
  const cwd = focused?.cwd ?? null;
  if (!shown?.machine) return { command: 'tab.new', cwd, target: {} };
  const own = spaces.find((s) => !s.machine);
  return own
    ? { command: 'tab.new', cwd: null, target: { folder: home, space: own.id } }
    : {
        command: 'space.new',
        cwd: null,
        target: { folder: home, machine: '' },
      };
};

// `envHelper` is with-env.ps1's path, used on Windows.
// `{ argv, folder }` for the new tab, or null when the card has no command.
export const launchCommand = (
  provider,
  { agents, cwd = null, envHelper, platform, props },
) => {
  if (provider.launch === false) return null;
  const table = props?.launch ?? {};
  const profile =
    typeof provider.profile === 'string' ? provider.profile : null;
  // A folder's command is for the folder on this computer, not for one of the
  // same name in WSL.
  const name = provider.wsl ? 'wsl' : profile;
  const entry = name && table[`${provider.program}:${name}`];
  const own = isArgv(entry) ? entry : null;
  const argv =
    own ?? defaultArgv(provider, { agents, cwd, envHelper, platform, table });
  if (!argv) return null;
  return {
    argv: argv.map((part) => (part === CWD ? (cwd ?? '~') : part)),
    folder: cwd,
  };
};
