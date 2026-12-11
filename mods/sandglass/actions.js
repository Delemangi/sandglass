// What the panel does to Herdr: its layout block, the status-bar strip, the
// palette commands and opening usage pages.
import {
  closeOverlay,
  exec,
  focused,
  knownAgents,
  layout,
  layouts,
  nextCommand,
  run,
  shared,
  window,
} from 'herdr';

import { launchCommand } from './launch.js';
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
export const listenForCommands = (cx, overlay, view) => {
  const listen = async (later) => {
    let command;
    try {
      command = await nextCommand();
    } catch {
      return;
    }
    switch (command) {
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
      case 'reset-order':
        setPrefs({ order: [] });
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
    await exec(OPENERS[window()?.platform] ?? 'xdg-open', [url]);
  } catch {
    // No browser opener on this machine; the click does nothing.
  }
};

// Opens a new tab in the focused terminal's folder running the card's agent
// (launch.js); a card without one does nothing.
export const launchAgent = async (provider, props) => {
  try {
    const next = launchCommand(provider, {
      agents: await knownAgents(),
      cwd: focused()?.cwd ?? null,
      platform: window()?.platform,
      props,
    });
    if (!next) return;
    run('tab.new', {
      argv: next.argv,
      ...(next.folder && { folder: next.folder }),
      focus: true,
    });
  } catch {
    // Herdr refused the tab; the click does nothing.
  }
};
