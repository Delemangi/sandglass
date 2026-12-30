// Focus dimming (off unless turned on): the cards of the agent in the
// focused terminal stay lit and the others dim, all of them when the focused
// terminal runs no agent. A terminal says which login it uses with the label
// `sandglass.profile=<folder>` (e.g. `.claude-work`, set by a launcher script
// with `hc`), or by starting its CLI with CLAUDE_CONFIG_DIR or CODEX_HOME on
// its command line, as ctrl-click does; otherwise Herdr can't tell which
// login the terminal uses, so every login of its program stays lit. Free of
// Herdr imports, so the Node tests can load it.
export const PROFILE_LABEL = 'sandglass.profile';
// The variables that point a CLI at another login folder (launch.js sets
// them when ctrl-click opens one).
const FOLDER_VARIABLES = new Set(['CLAUDE_CONFIG_DIR', 'CODEX_HOME']);
// On Windows, Herdr starts a tab's command through PowerShell, in one
// argument with every word quoted: `pwsh -Command "& 'claude' '--resume'"`.
const POWERSHELL_COMMAND = /^-command$/iu;
const QUOTED_WORD = /'(?<word>(?:[^']|'')*)'/gu;

// The words of a command line, with those of such a command taken apart.
const wordsOf = (argv) =>
  argv.flatMap((arg, i) => {
    const text = String(arg);
    return POWERSHELL_COMMAND.test(argv[i - 1]) && text.startsWith("& '")
      ? Array.from(text.matchAll(QUOTED_WORD), ({ groups }) =>
          groups.word.replaceAll("''", "'"),
        )
      : [text];
  });
const PATH_SEPARATOR = /[/\\]/u;

// The login folder a terminal's command line names, as "NAME=<folder>" (an
// `env`, `with-env.ps1` or `wsl.exe` argument), else null.
export const profileFromArgv = (argv) => {
  if (!Array.isArray(argv)) return null;
  for (const text of wordsOf(argv)) {
    const at = text.indexOf('=');
    if (at <= 0 || !FOLDER_VARIABLES.has(text.slice(0, at))) continue;
    const name = text
      .slice(at + 1)
      .split(PATH_SEPARATOR)
      .findLast(Boolean);
    if (name) return name;
  }
  return null;
};

// focusedAgent's answer while the focus is on no terminal.
export const NO_TERMINAL = 'no terminal';

// What the focused terminal runs: `{ program, profile }`, null when it runs
// no agent (or is on another machine), and NO_TERMINAL when the focus is on no terminal (pressing a
// card focuses the panel), so the last answer can stand.
export const focusedAgent = (focus, terminals = []) => {
  const id = focus?.shown ?? focus?.terminal;
  if (!id) return NO_TERMINAL;
  const term = terminals.find((t) => t.address === id);
  // A terminal on another machine ("mac/...") uses that machine's logins.
  if (!term?.program?.agent || String(id).includes('/')) return null;
  const label = term.labels?.[PROFILE_LABEL];
  return {
    profile:
      typeof label === 'string' && label !== ''
        ? label
        : profileFromArgv(term.argv),
    program: term.program.key,
  };
};

// Whether a card dims while `agent` (from focusedAgent) has the focus: a
// labelled terminal keeps only its login lit, an unlabelled one every login
// of its program. The Claude desktop app's card, run by no terminal
// (`launch: false`), always dims.
export const isDimmed = (provider, agent) =>
  !agent ||
  provider.program !== agent.program ||
  provider.launch === false ||
  (agent.profile !== null &&
    typeof provider.profile === 'string' &&
    provider.profile !== agent.profile);

// Whether dimming is on: the layout block's `focus` prop when it has one,
// else the palette's toggle.
export const dimmingOn = (props, prefs) =>
  typeof props?.focus === 'boolean' ? props.focus : prefs.focus === true;
