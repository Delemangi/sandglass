// Card launch: ctrl-click (cmd-click on macOS) on a card opens a new tab in
// the focused terminal's folder, running that card's agent.
//
// A card runs the agent Herdr's new-tab menu knows for its program, when
// installed. A Claude card for another login folder needs its own command;
// a layout block's props can add or replace entries, keyed `<program>` or
// `claude:<folder>`:
//   "launch": {
//     "claude:.claude-work": ["claude-work"],
//     "claude:.claude": ["wsl.exe", "--cd", "{cwd}", "-e", "bash", "-lic", "claude"]
//   }
// `{cwd}` becomes the focused terminal's folder (`~` when there is none).
import { focused, knownAgents, run } from 'herdr';

const CWD = '{cwd}';

// The default Claude login folder runs the agent Herdr knows, like any other card.
const DEFAULT_PROFILE = '.claude';

const isArgv = (value) =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((part) => typeof part === 'string');

const launchArgv = async (provider, props) => {
  const table = props?.launch ?? {};
  const hasProfile = typeof provider.profile === 'string';
  const own = hasProfile
    ? table[`${provider.program}:${provider.profile}`]
    : undefined;
  if (isArgv(own)) return own;
  // Another login without its own entry (or the desktop app) has no command.
  if (hasProfile && provider.profile !== DEFAULT_PROFILE) return null;
  if (isArgv(table[provider.program])) return table[provider.program];
  const agents = await knownAgents();
  const agent = agents.find((a) => a.key === provider.program && a.installed);
  return isArgv(agent?.run) ? agent.run : null;
};

// Whether a click should open the agent rather than the usage page.
export const wantsLaunch = (event) =>
  Boolean(event?.modifiers?.control || event?.modifiers?.platform);

export const launchAgent = async (provider, props) => {
  try {
    const argv = await launchArgv(provider, props);
    if (!argv) return;
    const cwd = focused()?.cwd ?? null;
    run('tab.new', {
      argv: argv.map((part) => (part === CWD ? (cwd ?? '~') : part)),
      ...(cwd ? { folder: cwd } : {}),
      focus: true,
    });
  } catch {
    // Herdr refused the tab; the click does nothing.
  }
};
