import { h_flex as hFlex, v_flex as vFlex } from 'gpui-base';
import { div, svg, View } from 'gpui-kit';
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  props as herdrProps,
  settings as herdrSettings,
  home,
  knownAgents,
  layout,
  layouts,
  nextCommand,
  readTextFile,
  run,
  setShared,
  shared,
  theme,
  window,
} from 'herdr';

import { ago, resetIn, stamp } from './format.js';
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
import { createCollectors, usageUrlOf } from './providers/index.js';
import {
  cachedProviders,
  CHIP_GAP,
  chipValue,
  fitChips,
  isStale,
  levelOf,
  mergeProgram,
  pace,
  runsOutIn,
  sortProviders,
  staleCount,
  stripCards,
  tightest,
} from './state.js';
import {
  backLabel,
  iconTile,
  levelColor,
  runOutText,
  soonestRunOut,
  stripChip,
} from './widgets.js';

const CACHE_KEY = 'sandglass.cache.v1';
const POLL_MS = 5 * 60 * 1_000;
const SLOW_EVERY_MS = 10 * 60 * 1_000;
const COMPACT_WIDTH = 260;
// Herdr's built-in spinner, shared by its own mods.
const SPINNER_ICON = 'mods/workspace-chrome/spinner.svg';
const HIDE_ICON = 'mods/workspace-chrome/panel-right.svg';
const CLOSE_ICON = 'mods/workspace-chrome/x.svg';
const REFRESH_ICON = 'mods/sandglass/refresh.svg';
const MOD = 'sandglass';
const BLOCK_ID = 'sandglass';
const BUTTON_ID = 'sandglass-button';
const BUTTON_ICON = 'mods/sandglass/sandglass.svg';
// The cards' limits, published by the panel for the status-bar strip.
const STRIP_KEY = 'sandglass.strip';
// The widest the strip makes its block, in px.
const STRIP_MAX_PX = 560;
// How long to wait for a cloned layout to become the shown one.
const SWITCH_WAIT_MS = 3_000;
const SWITCH_STEP_MS = 100;

// The layout block's props (see readSettings in context.js).
const block = { props: null };

const collectors = createCollectors({
  appHome,
  exec,
  fetch: (url, options) => fetch(url, options),
  home,
  knownAgents,
  now: () => Date.now(),
  platform: () => window()?.platform,
  readTextFile,
  settings: () => block.props,
});

const isHidden = () => window()?.visible === false;

// Gives this mod's layout block the id "Toggle Sandglass" toggles.
const nameBlock = () => {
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
const dockedId = () => {
  try {
    return blockIdOf(layout(), MOD);
  } catch {
    return '';
  }
};

const shownLayout = () => String(shared('layout') ?? '');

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
const addToLayout = async (later) => {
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
const togglePanel = () => {
  const id = dockedId();
  if (id) run('layout.toggle', { id });
  else run('mod.open', { name: MOD });
};

// Palette commands for this mod, read by the panel and dialog copies. Each
// command asks for the next one; closing the copy cancels the wait.
const listenForCommands = (cx, overlay, view) => {
  const listen = async (later) => {
    let command;
    try {
      command = await nextCommand();
    } catch {
      return;
    }
    if (command === 'add-button') {
      const error = await addButton(later);
      if (overlay && error === null) closeOverlay(overlay);
      // The dialog's notice says why; the docked panel has none.
      if (overlay && error) {
        view.dockError = error;
        later.notify();
      }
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

const openUrl = async (url) => {
  try {
    await exec(OPENERS[window()?.platform] ?? 'xdg-open', [url]);
  } catch {
    // No browser opener on this machine; the click does nothing.
  }
};

const pill = (text, t) =>
  div()
    .h(17)
    .max_w(84)
    .px(5)
    .flex_none()
    .flex()
    .items_center()
    .rounded(4)
    .bg(t.raised)
    .text_size(9.5)
    .text_color(t.muted)
    .truncate()
    .tooltip(String(text))
    .child(String(text).toUpperCase());

// Shown on a card while its provider is being read.
const cardSpinner = (t) =>
  svg(SPINNER_ICON)
    .size(12)
    .flex_none()
    .text_color(t.dim)
    .spin(900)
    .tooltip('Refreshing');

const chip = (provider, t, now) => {
  const left = tightest(provider, now);
  if (left === null) return null;
  const color = levelColor(left, t);
  const label = `${Math.round(left)}%`;
  return div()
    .h(18)
    .px(6)
    .flex_none()
    .flex()
    .items_center()
    .rounded(5)
    .bg(t.raised)
    .when(levelOf(left) === 'low', (el) => el.border(1).border_color(color))
    .text_color(color)
    .text_size(9.5)
    .font_semibold()
    .tooltip(`Tightest limit: ${label} remaining`)
    .child(label);
};

const bar = ({ hint, left, now, t, w, width }) => {
  const fill = Math.max(0, Math.min(100, left));
  const expected = pace(w, now);
  const marker =
    expected === null
      ? null
      : Math.max(0, Math.min(width - 2, Math.round((width * expected) / 100)));
  return div()
    .relative()
    .w(width)
    .h(5)
    .flex_none()
    .rounded(3)
    .bg(t.border)
    .tooltip(hint)
    .child(
      div()
        .absolute()
        .left(0)
        .top(0)
        .h(5)
        .rounded(3)
        .w(Math.max(fill > 0 ? 2 : 0, Math.round((width * fill) / 100)))
        .bg(levelColor(fill, t)),
    )
    .when(marker !== null, (el) =>
      el.child(
        div()
          .absolute()
          .top(-2)
          .h(9)
          .w(1)
          .left(marker)
          .bg(t.foreground)
          .opacity(0.35),
      ),
    );
};

const windowDetails = (w, left, now) => {
  const expected = pace(w, now);
  const out = runsOutIn(w, now);
  return [
    `${w.label}: ${Math.round(left)}% remaining`,
    ...(w.details ?? []),
    w.resetsAt ? `Resets ${stamp(w.resetsAt)}` : null,
    expected === null
      ? null
      : `Pace mark: ${Math.round(100 - expected)}% of the window elapsed`,
    out === null ? null : `${runOutText(out, now)}, before it resets`,
  ]
    .filter(Boolean)
    .join('\n');
};

const resetTooltip = (w, passed) => {
  if (passed) return 'Window reset; refresh for a new reading';
  return w.resetsAt ? `Resets ${stamp(w.resetsAt)}` : '';
};

const windowRow = (w, { barWidth, now, t }) => {
  const passed = Boolean(w.resetsAt) && w.resetsAt <= now;
  const left = passed ? 0 : w.remaining;
  const color = passed ? t.dim : levelColor(left, t);
  const details = windowDetails(w, left, now);
  // An empty limit shows when it is back in place of its bar.
  const empty = Boolean(w.resetsAt) && !passed && left <= 0;
  const slot = { hint: details, left, now, t, w, width: barWidth };
  // A limit that runs out early gets the strip's amber dot beside its name.
  const out = passed ? null : runsOutIn(w, now);
  return vFlex()
    .gap(2)
    .child(
      hFlex()
        .gap(6)
        .items_center()
        .child(
          hFlex()
            .w(56)
            .flex_none()
            .gap(4)
            .items_center()
            .text_size(10.5)
            .text_color(t.muted)
            .tooltip(
              out === null
                ? w.label
                : `${w.label}
${runOutText(out, now)}`,
            )
            .child(
              div()
                .min_w(0)
                .truncate()
                .child(w.short ?? w.label),
            )
            .when(out !== null, (el) =>
              el.child(div().size(5).flex_none().rounded(3).bg(t.ansi3)),
            ),
        )
        .child(empty ? backLabel(slot) : bar(slot))
        .child(
          div()
            .w(52)
            .flex_none()
            .whitespace_nowrap()
            .text_right()
            .text_size(11)
            .text_color(color)
            .tooltip(details)
            .child(passed ? 'reset' : `${Math.round(left)}% left`),
        )
        .child(
          div()
            .w(42)
            .flex_none()
            .whitespace_nowrap()
            .text_right()
            .text_size(10)
            .text_color(t.dim)
            .tooltip(resetTooltip(w, passed))
            .child(passed ? '' : resetIn(w.resetsAt, now)),
        ),
    )
    .when(Boolean(w.note) && !passed, (el) =>
      el.child(div().text_size(9.5).text_color(t.dim).child(w.note)),
    );
};

// One amber line under the card's name when it has no reading to show.
const unavailableNotice = (provider, t) =>
  div()
    .min_w(0)
    .truncate()
    .text_size(10.5)
    .text_color(t.ansi3)
    .tooltip(
      provider.id === 'cursor'
        ? 'Sign in to Cursor, or run `agent login` if the CLI is installed.'
        : (provider.message ?? 'Usage unavailable'),
    )
    .child(provider.message ?? 'Usage unavailable');

// The card's second row: which login it is, and whether it is stale.
const accountLine = (provider, t) => {
  const parts = [provider.account, provider.stale ? 'stale' : null].filter(
    Boolean,
  );
  return parts.length === 0
    ? null
    : div()
        .id(`usage-account-${provider.id}`)
        .min_w(0)
        .truncate()
        .text_size(10.5)
        .text_color(t.dim)
        .tooltip(
          [
            provider.account,
            provider.stale ? (provider.message ?? 'Stale reading') : null,
          ]
            .filter(Boolean)
            .join('\n'),
        )
        .child(parts.join(' · '));
};

const cardHeader = (provider, { now, pending, t }) => {
  const tight = chip(provider, t, now);
  const account = accountLine(provider, t);
  return hFlex()
    .gap(8)
    .items_center()
    .child(iconTile(provider, t))
    .child(
      vFlex()
        .flex_1()
        .min_w(0)
        .gap(1)
        .child(
          hFlex()
            .gap(5)
            .items_center()
            .child(
              div()
                .id(`usage-name-${provider.id}`)
                .min_w(0)
                .truncate()
                .font_semibold()
                .text_size(12.5)
                .text_color(t.foreground)
                .tooltip(provider.name)
                .child(provider.name),
            )
            .when(Boolean(provider.plan), (el) =>
              el.child(pill(provider.plan, t)),
            ),
        )
        .when(account !== null, (el) => el.child(account))
        .when(provider.status === 'unavailable', (el) =>
          el.child(unavailableNotice(provider, t)),
        ),
    )
    .when(pending.has(provider.program), (el) => el.child(cardSpinner(t)))
    .when(tight !== null, (el) => el.child(tight));
};

const card = (provider, view) => {
  const { t } = view;
  return vFlex()
    .id(`usage-card-${provider.id}`)
    .p(10)
    .gap(6)
    .rounded(8)
    .bg(t.surface)
    .border(1)
    .border_color(t.border)
    .when(Boolean(usageUrlOf(provider.id)), (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.border_color(t.accent))
        .on_click(() => openUrl(usageUrlOf(provider.id))),
    )
    .when(provider.stale, (el) => el.opacity(0.82))
    .child(cardHeader(provider, view))
    .when(provider.windows.length > 0, (el) =>
      el.child(
        vFlex()
          .gap(6)
          .children(provider.windows.map((w) => windowRow(w, view))),
      ),
    )
    .when(provider.stale, (el) =>
      el.child(
        div()
          .text_size(9.5)
          .text_color(t.ansi3)
          .child(provider.message ?? 'Stale reading'),
      ),
    )
    .when(!provider.stale && Boolean(provider.note), (el) =>
      el.child(div().text_size(9.5).text_color(t.dim).child(provider.note)),
    );
};

const compactRow = (provider, { now, pending, t }) => {
  const left = tightest(provider, now);
  const tip = [
    provider.name,
    provider.account,
    provider.plan,
    provider.message ?? provider.note,
  ]
    .filter(Boolean)
    .join(' · ');
  return hFlex()
    .id(`usage-${provider.id}`)
    .h(32)
    .px(4)
    .gap(7)
    .items_center()
    .rounded(6)
    .hover((s) => s.bg(t.hover))
    .when(Boolean(usageUrlOf(provider.id)), (el) =>
      el.cursor_pointer().on_click(() => openUrl(usageUrlOf(provider.id))),
    )
    .tooltip(tip)
    .child(iconTile(provider, t))
    .child(
      hFlex()
        .flex_1()
        .min_w(0)
        .gap(5)
        .items_center()
        .child(
          div()
            .min_w(0)
            .truncate()
            .text_size(11.5)
            .text_color(t.foreground)
            .child(provider.name),
        )
        .when(Boolean(provider.account), (el) =>
          el.child(
            div()
              .min_w(0)
              .truncate()
              .text_size(10.5)
              .text_color(t.dim)
              .child(provider.account),
          ),
        ),
    )
    .when(pending.has(provider.program), (el) => el.child(cardSpinner(t)))
    .child(
      left === null
        ? div().text_size(10).text_color(t.dim).child('—')
        : chip(provider, t, now),
    );
};

const emptyBody = (t, loading) =>
  vFlex()
    .flex_1()
    .min_h(0)
    .p(14)
    .gap(7)
    .items_center()
    .justify_center()
    .child(
      div()
        .text_size(12)
        .text_color(t.muted)
        .child(loading ? 'Reading usage…' : 'No usage found'),
    )
    .child(
      div()
        .text_size(10.5)
        .text_color(t.dim)
        .child('Sign in to an agent CLI, then refresh.'),
    );

export default class AgentUsage extends View {
  body(view) {
    const { t } = view;
    return this.providers.length === 0
      ? emptyBody(t, this.loading)
      : vFlex()
          .id('usage-body')
          .flex_1()
          .min_h(0)
          .p(10)
          .gap(9)
          .overflow_y_scrollbar()
          .children(sortProviders(this.providers).map((p) => card(p, view)));
  }

  compact(view) {
    return vFlex()
      .id('usage-compact')
      .flex_1()
      .min_h(0)
      .p(8)
      .gap(3)
      .overflow_y_scrollbar()
      .children(sortProviders(this.providers).map((p) => compactRow(p, view)));
  }

  // One add at a time; a failure replaces the notice's text.
  dock(cx) {
    if (this.docking) return;
    this.docking = true;
    this.dockError = null;
    cx.notify();
    cx.spawn(async (later) => {
      try {
        this.dockError = await addToLayout(later);
        if (!this.dockError && this.overlay) closeOverlay(this.overlay);
      } catch {
        this.dockError = "Couldn't change the layout; see the README.";
      } finally {
        this.docking = false;
        later.notify();
      }
    });
  }

  // Shown when the shown layout has no Sandglass panel: adds one.
  dockNotice(t) {
    const name = shownLayout();
    const shipped = isShipped(name);
    return hFlex()
      .flex_none()
      .mx(10)
      .mt(10)
      .p(8)
      .gap(8)
      .items_center()
      .rounded(6)
      .bg(t.raised)
      .border(1)
      .border_color(t.border)
      .child(
        div()
          .flex_1()
          .min_w(0)
          .text_size(10.5)
          .text_color(t.muted)
          .child(this.dockError ?? 'This layout has no Sandglass panel.'),
      )
      .child(
        div()
          .id('usage-dock')
          .flex_none()
          .px(8)
          .py(4)
          .rounded(5)
          .bg(t.solid)
          .text_color(t.solid_foreground)
          .text_size(10.5)
          .when(this.docking, (el) => el.opacity(0.6))
          .hover((s) => s.opacity(0.85))
          .tooltip(
            shipped
              ? `Herdr's own layouts can't be changed, so this switches to a personal copy, "${copyName(name)}", with the panel on the right. Herdr doesn't update copies.`
              : 'Adds the panel on the right of this layout.',
          )
          .on_click((_event, cx) => this.dock(cx))
          .child(shipped ? 'Add to a copy' : 'Add to layout'),
      );
  }

  // Sizes the strip's block to its chips (once per change).
  fit(width) {
    const px = Math.ceil(width);
    if (Math.abs(px - (this.fitted ?? 0)) < 4) return;
    try {
      run('layout.resize', { id: BUTTON_ID, px });
      this.fitted = px;
    } catch {
      // The strip keeps its layout width.
    }
  }

  footer(t, now, narrow) {
    const stale = isStale(this.at, now);
    const muted = this.loading || this.providers.length === 0;
    const warn = stale || staleCount(this.providers) > 0;
    let color = t.ansi2;
    if (muted) color = t.dim;
    else if (warn) color = t.ansi3;
    return hFlex()
      .h(26)
      .px(12)
      .gap(6)
      .flex_none()
      .items_center()
      .border_t(1)
      .border_color(t.border)
      .tooltip("Usage is read from each CLI's local login; no token is stored.")
      .child(div().size(5).rounded(3).bg(color))
      .child(
        div()
          .text_size(9)
          .text_color(muted || stale ? color : t.dim)
          .child(this.footerText(stale, narrow)),
      );
  }

  footerText(stale, narrow) {
    if (this.loading) return 'Refreshing';
    if (stale) return 'Stale reading';
    if (this.providers.length === 0) return 'No local logins';
    return narrow ? 'Local logins' : 'Local logins · refresh 5m';
  }

  header(t, now, blockId) {
    const stale = isStale(this.at, now);
    const count = staleCount(this.providers);
    const hide = this.hideButton(t, blockId);
    return hFlex()
      .h(42)
      .px(12)
      .gap(8)
      .flex_none()
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(
        div()
          .text_size(13)
          .font_semibold()
          .text_color(t.foreground)
          .child('Usage'),
      )
      .child(div().flex_1())
      .child(
        div()
          .text_size(10)
          .text_color(stale || count > 0 ? t.ansi3 : t.dim)
          .tooltip(this.at ? `Updated ${stamp(this.at)}` : 'Not read yet')
          .child(this.headerLabel(count, now)),
      )
      .child(
        div()
          .id('usage-refresh')
          .size(22)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(5)
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip('Refresh usage')
          .on_click((_event, later) => this.refresh(later, true))
          .child(
            this.loading
              ? svg(SPINNER_ICON).size(13).spin(900)
              : svg(REFRESH_ICON).size(13),
          ),
      )
      .when(Boolean(hide), (el) => el.child(hide));
  }

  headerLabel(count, now) {
    if (this.loading) return 'refreshing';
    if (count > 0) return `${count} stale`;
    return this.at ? ago(this.at, now) : 'waiting';
  }

  // Hides the docked panel (the shortcut or "Toggle Sandglass" brings it
  // back), or closes the dialog.
  hideButton(t, blockId) {
    if (!blockId && !this.overlay) return null;
    return div()
      .id('usage-hide')
      .size(22)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(
        this.overlay
          ? 'Close'
          : 'Hide the panel (bring it back with "Toggle Sandglass")',
      )
      .on_click(() => {
        if (this.overlay) closeOverlay(this.overlay);
        else run('layout.hide', { id: blockId });
      })
      .child(svg(this.overlay ? CLOSE_ICON : HIDE_ICON).size(13));
  }

  init(props, cx) {
    const given = props ?? herdrProps();
    // The status-bar button only reads what the panel publishes.
    this.button = given?.button === true;
    if (this.button) {
      this.show = given.show === 'weekly' ? 'weekly' : 'lowest';
      return;
    }
    // Set when the panel is open as a dialog (palette → "Sandglass").
    this.overlay = typeof given?.overlay === 'string' ? given.overlay : null;
    // Copies share this module, so only the docked panel's props are settings.
    if (given && typeof given === 'object' && !this.overlay) {
      block.props = given;
    }
    this.width = 300;
    this.providers = [];
    this.at = 0;
    this.loading = false;
    this.docking = false;
    this.dockError = null;
    // Programs whose provider is being read right now.
    this.pending = new Set();
    this.slowAt = 0;
    this.loadCache();
    if (checking()) return;

    nameBlock();
    listenForCommands(cx, this.overlay, this);
    this.refresh(cx);
    // eslint-disable-next-line unicorn/no-array-method-this-argument -- Herdr's timer, not Array#every.
    cx.timer.every(POLL_MS, (later) => this.refresh(later));
  }

  loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return;
      const cached = JSON.parse(raw);
      this.providers = cachedProviders(cached);
      if (Number.isFinite(cached?.at)) this.at = cached.at;
      this.publishStrip();
    } catch {
      // A malformed cache is simply ignored.
    }
  }

  // Shares the cards with the status-bar strip when they changed.
  publishStrip() {
    const next = stripCards(this.providers);
    // A copy with nothing read yet (a fresh dialog) leaves the last cards.
    const same =
      JSON.stringify(next) === JSON.stringify(shared(STRIP_KEY) ?? null);
    if (!same && next.length > 0) setShared(STRIP_KEY, next);
  }

  refresh(cx, manual = false) {
    if (this.loading) return;
    if (!manual && isHidden()) return;
    this.loading = true;
    cx.notify();

    cx.spawn(async (later) => {
      const slow =
        manual || this.slowAt === 0 || Date.now() - this.slowAt > SLOW_EVERY_MS;
      // Providers that read nothing; handled once every provider answered.
      const empty = [];
      try {
        const { providers: list, removed } = await collectors.collectAll({
          onResult: (program, cards) => {
            this.pending.delete(program);
            if (cards.length > 0) {
              this.providers = mergeProgram(this.providers, cards, {
                now: Date.now(),
                program,
                slow,
              });
            } else {
              empty.push(program);
            }
            later.notify();
          },
          onStart: (programs) => {
            this.pending = new Set(programs);
            later.notify();
          },
          slow,
        });
        const now = Date.now();
        if (slow) this.slowAt = now;
        this.providers = this.providers.filter(
          (p) => !removed.includes(p.id) && !removed.includes(p.program),
        );
        // An empty refresh (offline, files mid-write) keeps the last cards.
        if (list.length > 0) {
          for (const program of empty) {
            this.providers = mergeProgram(this.providers, [], {
              now,
              program,
              slow,
            });
          }
          this.at = now;
        }
      } catch {
        // Keep the last reading; the next poll tries again.
      } finally {
        // Also keeps the cards that answered before a failure.
        this.saveCache();
        this.publishStrip();
        this.loading = false;
        this.pending = new Set();
        later.notify();
      }
    });
  }

  render() {
    const t = theme();
    if (this.button) return this.strip(t);
    const now = Date.now();
    const width = this.width || 300;
    const narrow = width < COMPACT_WIDTH;
    const blockId = dockedId();
    const barWidth = Math.max(38, Math.min(220, width - 218));
    const view = { barWidth, now, pending: this.pending, t };
    return vFlex()
      .id('sandglass-root')
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .on_size_change((size, later) => {
        // Reported in window px; the layout is in px before the zoom.
        const zoom = Number(herdrSettings()?.zoom) || 1;
        const next = Math.round(size.width / zoom);
        if (Math.abs(next - this.width) < 4) {
          return;
        }

        this.width = next;
        later.notify();
      })
      .child(this.header(t, now, blockId))
      .when(!narrow && blockId === null, (el) => el.child(this.dockNotice(t)))
      .child(narrow ? this.compact(view) : this.body(view))
      .child(this.footer(t, now, narrow));
  }

  saveCache() {
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ at: this.at, providers: this.providers }),
      );
    } catch {
      // The panel still works from memory if storage is full.
    }
  }

  // The status-bar strip: one chip per card (the lowest limit, or the
  // weekly one with `show: "weekly"`), sized to fit; clicking toggles the
  // panel. It reads what the panel publishes and polls nothing itself.
  strip(t) {
    const now = Date.now();
    const cards = shared(STRIP_KEY);
    const all = (Array.isArray(cards) ? cards : [])
      .map((entry) => ({
        entry,
        label: entry.label ?? null,
        value: chipValue(entry, this.show, now),
        warn: !entry.stale && soonestRunOut(entry, now) !== null,
      }))
      .filter((c) => c.value !== null);
    const { chips, width } = fitChips(all, STRIP_MAX_PX);
    this.fit(chips.length > 0 ? width : 40);
    const dropped = all.length - chips.length;
    return hFlex()
      .id('sandglass-strip')
      .size_full()
      .px(10)
      .gap(CHIP_GAP)
      .items_center()
      .justify_end()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.8)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => togglePanel())
      .when(chips.length === 0, (el) =>
        el
          .tooltip('Show or hide Sandglass')
          .child(svg(BUTTON_ICON).size(13).text_color(t.muted)),
      )
      .children(chips.map((c) => stripChip(c, t, now)))
      .when(dropped > 0, (el) =>
        el.tooltip(`${dropped} healthier cards hidden for room`),
      );
  }
}
