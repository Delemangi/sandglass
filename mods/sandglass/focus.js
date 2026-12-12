// Focus dimming (off unless turned on): the cards of the agent in the
// focused terminal stay lit and the others dim, all of them when the focused
// terminal runs no agent. A terminal says which login it uses with the label
// `sandglass.profile=<folder>` (e.g. `.claude-work`, set by a launcher script
// with `hc`); without one, Herdr can't tell which login the terminal uses,
// so every login of its program stays lit. Free of Herdr imports, so the
// Node tests can load it.
export const PROFILE_LABEL = 'sandglass.profile';
// focusedAgent's answer while the focus is on no terminal.
export const NO_TERMINAL = 'no terminal';

// What the focused terminal runs: `{ program, profile }`, null when it runs
// no agent, and NO_TERMINAL when the focus is on no terminal (pressing a
// card focuses the panel), so the last answer can stand.
export const focusedAgent = (focus, terminals) => {
  const id = focus?.shown ?? focus?.terminal;
  if (!id) return NO_TERMINAL;
  const term = (terminals ?? []).find((t) => t.address === id);
  if (!term?.program?.agent) return null;
  const label = term.labels?.[PROFILE_LABEL];
  return {
    profile: typeof label === 'string' && label !== '' ? label : null,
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
