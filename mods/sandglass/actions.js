// What the panel does to Herdr: its layout block, the status-bar strip, the
// palette commands and opening usage pages.
import {
  appHome,
  closeOverlay,
  exec,
  focused,
  home,
  knownAgents,
  layout,
  layouts,
  nextCommand,
  openOverlay,
  run,
  settings,
  shared,
  spaces,
  window,
} from 'herdr';

import { launchCommand, launchPlace } from './launch.js';
import {
  blockIdOf,
  copyName,
  hasBlock,
  hasNode,
  isShipped,
  withBlockAdded,
  withBlockId,
  withButtonAdded,
} from './layout.js';
import { setPrefs, toggleFocus } from './prefs.js';

const MOD = 'sandglass';
const BLOCK_ID = 'sandglass';
export const BUTTON_ID = 'sandglass-button';
// How long to wait for a cloned layout to become the shown one.
const SWITCH_WAIT_MS = 3_000;
const SWITCH_STEP_MS = 100;

// The WSL distribution Herdr itself works in (its `wsl` setting on Windows),
// or null. The home folder, the programs and the terminals are then the
// distribution's; only the window and `appHome()` stay on Windows.
export const guestDistro = () => {
  const distro = settings()?.wsl;
  return typeof distro === 'string' && distro !== '' ? distro : null;
};

// The system the logins, programs and terminals are on.
export const machinePlatform = () =>
  guestDistro() ? 'linux' : window()?.platform;

export const isHidden = () => window()?.visible === false;

// Gives this mod's layout block the id "Toggle Sandglass" toggles.
export const nameBlock = () => {
  try {
    const renamed = withBlockId(layout(), MOD, BLOCK_ID);
    if (renamed) run('layout.set', { layout: renamed });
  } catch {
    // The toggle then needs the id set by hand; the panel still works.
  }
};

// The id of the shown layout's Sandglass block ('' when it has none), or null
// when it has no such block. When the layout can't be read, the panel is
// assumed docked without an id, so nothing is offered.
export const dockedId = () => {
  try {
    return blockIdOf(layout(), MOD);
  } catch {
    return '';
  }
};

export const shownLayout = () => String(shared('layout') ?? '');

const waitForLayout = async (later, name) => {
  for (let waited = 0; waited < SWITCH_WAIT_MS; waited += SWITCH_STEP_MS) {
    if (shownLayout() === name) return true;
    await later.sleep(SWITCH_STEP_MS);
  }
  return shownLayout() === name;
};

// Adds the panel to the shown layout. Herdr's own layouts can't take a new
// block, so for those it switches to a personal copy first, made once.
// Resolves to null when the panel is there, else why it isn't.
export const addToLayout = async (later) => {
  const name = shownLayout();
  if (isShipped(name)) {
    const copy = copyName(name);
    if (layouts().includes(copy)) run('layout.switch', { name: copy });
    else run('layout.clone', { as: copy, name });
    if (!(await waitForLayout(later, copy))) {
      return `Herdr didn't switch to "${copy}".`;
    }
  }
  if (hasBlock(layout(), MOD)) return null;
  const added = withBlockAdded(layout(), MOD, BLOCK_ID);
  if (!added) return 'No place for the panel in this layout; see the README.';
  run('layout.set', {
    layout: withButtonAdded(added, MOD, BUTTON_ID) ?? added,
  });
  return hasBlock(layout(), MOD)
    ? null
    : "Herdr didn't take the change; see the README.";
};

// Adds the status-bar button; on Herdr's own layouts, to the personal copy
// with the panel. Resolves to null when it is there, else why it isn't: it
// needs Herdr's status bar, which Herdr's own layouts lost in 0.1.19.
const addButton = async (later) => {
  const tree = layout();
  if (hasNode(tree, BUTTON_ID)) return null;
  if (!withButtonAdded(tree, MOD, BUTTON_ID)) {
    return 'This layout has no status bar for the Sandglass strip.';
  }
  if (isShipped(shownLayout())) {
    const error = await addToLayout(later);
    if (error) return error;
  }
  const next = withButtonAdded(layout(), MOD, BUTTON_ID);
  if (next) run('layout.set', { layout: next });
  return null;
};

// The button shows or hides the docked panel, or opens it as a dialog when
// this layout has none.
export const togglePanel = () => {
  const id = dockedId();
  if (id) run('layout.toggle', { id });
  else run('mod.open', { name: MOD });
};

// Palette commands for this mod, read by the panel and dialog copies. Each
// command asks for the next one; closing the copy cancels the wait.
// Copies of the mod share this module: one palette command reaches each
// copy, and the first one opens the page.
const opened = { at: 0 };
const OPEN_GAP_MS = 1_000;

export const openSettings = (now = Date.now()) => {
  if (now - opened.at < OPEN_GAP_MS) return;
  opened.at = now;
  openOverlay({
    height: 640,
    kind: 'dialog',
    mod: MOD,
    props: { page: 'settings' },
    width: 380,
  });
};

// The status-bar strip only opens the settings page, so the palette can open
// it without the panel; the panel copies handle the rest.
const STRIP_COMMANDS = new Set(['settings']);

export const listenForCommands = (cx, overlay, view) => {
  // The strip handles only its own commands.
  const isStrip = view.button === true;
  const listen = async (later) => {
    let command;
    try {
      command = await nextCommand();
    } catch {
      return;
    }
    switch (!isStrip || STRIP_COMMANDS.has(command) ? command : null) {
      case 'add-button': {
        const error = await addButton(later);
        if (overlay && error === null) closeOverlay(overlay);
        // The dialog's notice says why; the docked panel has none.
        if (overlay && error) {
          view.dockError = error;
          later.notify();
        }

        break;
      }
      // The settings page changed what is read: the docked panel (or, with
      // none, the dialog) reads again, once.
      case 'refresh':
        if (!overlay || dockedId() === null) view.refreshChanged(later);
        break;
      case 'reset-order':
        setPrefs({ order: [] });
        view.publishStrip();
        break;
      case 'settings':
        openSettings();
        break;
      case 'toggle-focus':
        toggleFocus();
        break;
      // No default
    }
    // Not awaited, so the waits don't pile up into one chain.
    if (typeof command === 'string') void listen(later);
  };
  cx.spawn(listen);
};

const OPENERS = {
  macos: 'open',
  windows: 'explorer',
};

export const openUrl = async (url) => {
  try {
    // A distribution has no browser of its own, but can start Windows'.
    const opener = guestDistro()
      ? 'explorer.exe'
      : (OPENERS[window()?.platform] ?? 'xdg-open');
    await exec(opener, [url]);
  } catch {
    // No browser opener on this machine; the click does nothing.
  }
};

// Opens a new tab running the card's agent, in the focused terminal's folder
// when that is on this computer (launch.js); a card without one does nothing.
export const launchAgent = async (provider, props) => {
  try {
    const place = launchPlace({
      focused: focused(),
      home: home(),
      spaces: spaces(),
    });
    const next = launchCommand(provider, {
      agents: await knownAgents(),
      cwd: place.cwd,
      envHelper: `${appHome()}/mods/sandglass/with-env.ps1`,
      platform: machinePlatform(),
      props,
    });
    if (!next) return;
    run(place.command, {
      argv: next.argv,
      ...(next.folder && { folder: next.folder }),
      ...place.target,
      focus: true,
    });
  } catch {
    // Herdr refused the tab; the click does nothing.
  }
};
