import { h_flex as hFlex, v_flex as vFlex } from 'gpui-base';
import { div, svg, View } from 'gpui-kit';
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  props as herdrProps,
  settings as herdrSettings,
  home,
  knownAgents,
  layout,
  readTextFile,
  run,
  setShared,
  shared,
  terminals,
  theme,
  window,
} from 'herdr';

import {
  addToLayout,
  BUTTON_ID,
  dockedId,
  isHidden,
  launchAgent,
  listenForCommands,
  nameBlock,
  openSettings,
  openUrl,
  shownLayout,
  togglePanel,
} from './actions.js';
import {
  card,
  compactRow,
  emptyBody,
  REFRESH_ICON,
  SPINNER_ICON,
} from './cards.js';
import { CardDrag, savedOrder } from './drag.js';
import { dimmingOn, focusedAgent, isDimmed, NO_TERMINAL } from './focus.js';
import { ago, stamp } from './format.js';
import { wantsLaunch } from './launch.js';
import { copyName, isShipped, stripShowProp } from './layout.js';
import { applyPrefs, isCardHidden, stripShow } from './options.js';
import { currentOutage, Outages, statusUrlOf, withOutages } from './outages.js';
import { prefs, setPrefs } from './prefs.js';
import {
  createCollectors,
  providerKinds,
  usageUrlOf,
} from './providers/index.js';
import { Reader } from './reader.js';
import { Renewals } from './renewals.js';
import { settingsPage } from './settings-page.js';
import {
  isSpent,
  isStale,
  needsAttention,
  sortProviders,
  staleCount,
} from './state.js';
import {
  CHIP_GAP,
  chipFor,
  fitChips,
  STRIP_PADDING,
  STRIP_TEXT,
  stripCards,
  stripMaxPx,
} from './strip.js';
import { soonestRunOut, stripChip } from './widgets.js';

const CACHE_KEY = 'sandglass.cache.v1';
// How often each copy of the panel checks whether a read is due, so one that
// came due while the window was hidden starts soon after it is shown.
const TICK_MS = 10 * 1_000;
// How often a copy shows what a read under way has brought.
const FOLLOW_MS = 200;
// How often a copy looks for logins to renew, and shows what became of them.
const RENEW_MS = 1_000;
const COMPACT_WIDTH = 260;
const HIDE_ICON = 'mods/workspace-chrome/panel-right.svg';
const CLOSE_ICON = 'mods/workspace-chrome/x.svg';
const BUTTON_ICON = 'mods/sandglass/sandglass.svg';
// The cards' limits, published by the panel for the status-bar strip.
const STRIP_KEY = 'sandglass.strip';
const REDRAW_MS = 60 * 1_000;

// The layout block's props (see readSettings in context.js).
const block = { props: null };

// The agent the focused terminal ran last, for focus dimming while the focus is
// on no terminal. Every copy's, so a dialog opened then knows it too.
const lastFocus = { agent: null };
const zoomOf = () => Number(herdrSettings()?.zoom) || 1;
// The window's width in layout px; Herdr only promises it while drawing.
const windowPx = () =>
  (globalThis.window?.viewport_size().width ?? 0) / zoomOf();
// The props with the settings page's choices where the props are silent.
const settingsNow = () => applyPrefs(block.props, prefs());
const isShown = (provider) => !isCardHidden(provider, settingsNow().hide);

const collectors = createCollectors({
  appHome,
  exec,
  fetch: (url, options) => fetch(url, options),
  home,
  keep: (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Storage is full: only kept until Herdr closes.
    }
  },
  knownAgents,
  now: () => Date.now(),
  platform: () => window()?.platform,
  readTextFile,
  recall: (key) => localStorage.getItem(key),
  settings: settingsNow,
});

const reader = new Reader({
  collectAll: collectors.collectAll,
  now: () => Date.now(),
  settingsKey: () => JSON.stringify(settingsNow()),
});

const outages = new Outages({
  fetch: (url, options) => fetch(url, options),
  now: () => Date.now(),
});
const outageOf = ({ program }) => outages.of(program);

// Counts every change to what the panel draws (sync).
const versionNow = () => reader.version + outages.version;

const renewals = new Renewals({ now: () => Date.now() });

// The cards the settings don't hide; a card hidden on the settings page goes
// at once, before the next read drops it.
const visibleCards = () => reader.providers.filter((p) => isShown(p));

// The cards in the order they are drawn.
const spentAt = () => (prefs().sinkSpent ? Date.now() : null);
const sortedCards = () =>
  sortProviders(visibleCards(), prefs().order, spentAt());

// Shares the cards with the status-bar strip when they changed.
const publishStrip = () => {
  // On each card: which chip of a provider says it depends on those that fit.
  const next = stripCards(visibleCards(), prefs().order, spentAt()).map(
    (entry) => ({ ...entry, outage: outageOf(entry) }),
  );
  const same =
    JSON.stringify(next) === JSON.stringify(shared(STRIP_KEY) ?? null);
  // Before the first read, a copy with nothing to show leaves the last cards.
  if (!same && (next.length > 0 || reader.reads > 0)) {
    setShared(STRIP_KEY, next);
  }
};

const saveCache = () => {
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ at: reader.at, providers: reader.providers }),
    );
  } catch {
    // The panel still works from memory if storage is full.
  }
};

const loadCache = () => {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) reader.load(JSON.parse(raw));
  } catch {
    // A malformed cache is simply ignored.
  }
};

reader.onRead = () => {
  // A read of some providers says nothing about the other cards' logins.
  if (!reader.current.only) {
    renewals.settle(reader.providers, reader.current.startedAt);
  }
  saveCache();
  publishStrip();
};

const isHiding = () => settingsNow().hide.length > 0;

const footerText = (stale, narrow) => {
  if (reader.loading) return 'Refreshing';
  if (stale) return 'Stale reading';
  if (visibleCards().length === 0) {
    return isHiding() ? 'Cards hidden' : 'No local logins';
  }
  return narrow ? 'Local logins' : 'Local logins · refresh 5m';
};

const orderedIds = () => sortedCards().map((p) => p.id);

const headerLabel = (count, now) => {
  if (reader.loading) return 'refreshing';
  if (count > 0) return `${count} stale`;
  return reader.at ? ago(reader.at, now) : 'waiting';
};

const footer = (t, now, narrow) => {
  const stale = isStale(reader.at, now);
  const muted = reader.loading || visibleCards().length === 0;
  const warn = stale || staleCount(visibleCards(), now) > 0;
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
        .child(footerText(stale, narrow)),
    );
};

// Moves the card `from` to where the card `to` is, and keeps that order.
const moveCard = (from, to, cx) => {
  // Used-up cards kept last are ordered by when they are back.
  const now = spentAt();
  const isPlaced = (p) => now !== null && isSpent(p, now);
  if (visibleCards().some((p) => [from, to].includes(p.id) && isPlaced(p))) {
    return;
  }
  const order = savedOrder({
    from,
    last: new Set(
      visibleCards()
        .filter((p) => needsAttention(p) || isPlaced(p))
        .map((p) => p.id),
    ),
    saved: prefs().order,
    shown: orderedIds(),
    to,
  });
  if (!order) return;
  setPrefs({ order });
  publishStrip();
  cx.notify();
};

const SETTINGS_ICON = 'mods/workspace-chrome/settings.svg';

// Whether a card dims: focus dimming is on and the focused terminal runs
// another agent (focus.js).
const dimmer = () => {
  if (!dimmingOn(block.props, prefs())) return null;
  let agent;
  try {
    agent = focusedAgent(focused(), terminals());
  } catch {
    return null;
  }
  if (agent === NO_TERMINAL) agent = lastFocus.agent;
  else lastFocus.agent = agent;
  return (provider) => isDimmed(provider, agent);
};

export default class AgentUsage extends View {
  body(view) {
    return vFlex()
      .id('usage-body')
      .flex_1()
      .min_h(0)
      .p(10)
      .gap(9)
      .overflow_y_scrollbar()
      .children(this.listItems(view, card));
  }

  compact(view) {
    return vFlex()
      .id('usage-compact')
      .flex_1()
      .min_h(0)
      .p(8)
      .gap(3)
      .overflow_y_scrollbar()
      .children(this.listItems(view, compactRow));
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
    if (Math.abs(px - (this.fitted ?? 0)) < 2) return;
    try {
      run('layout.resize', { id: BUTTON_ID, px });
      this.fitted = px;
    } catch {
      // The strip keeps its layout width.
    }
  }

  // Shows a read's cards as they come in, until it is done.
  follow(cx) {
    this.sync();
    cx.notify();
    if (this.following || !reader.loading) return;
    this.following = true;
    cx.spawn(async (later) => {
      while (reader.loading) {
        await later.sleep(FOLLOW_MS);
        reader.beat(this);
        // The copy that read was closed: this one goes on.
        if (reader.isAbandoned()) void reader.read({ owner: this });
        if (this.sync()) later.notify();
      }
      this.following = false;
    });
  }

  header(t, now, blockId) {
    const stale = isStale(reader.at, now);
    const count = staleCount(visibleCards(), now);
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
          .tooltip(reader.at ? `Updated ${stamp(reader.at)}` : 'Not read yet')
          .child(headerLabel(count, now)),
      )
      .child(
        div()
          .id('usage-settings')
          .size(22)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(5)
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip('Settings')
          .on_click(() => openSettings())
          .child(svg(SETTINGS_ICON).size(13)),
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
          .on_click((_event, later) =>
            this.refresh(later, { manual: true, retryRefused: true }),
          )
          .child(
            reader.loading
              ? svg(SPINNER_ICON).size(13).spin(900)
              : svg(REFRESH_ICON).size(13),
          ),
      )
      .when(Boolean(hide), (el) => el.child(hide));
  }

  // The card being dragged, drawn above everything else, or null.
  heldCard(view, narrow) {
    const id = this.drag.held();
    const provider = reader.providers.find((p) => p.id === id);
    const top = this.drag.top();
    const { root, size } = this.drag;
    if (!provider || top === null) return null;
    const z = view.zoom;
    return div()
      .absolute()
      .top((top - root.top) / z)
      .left((size.left - root.left) / z)
      .w(size.w / z)
      .shadow_2xl()
      .child(
        (narrow ? compactRow : card)(provider, {
          ...view,
          dragging: id,
          note: null,
        }),
      );
  }

  // Hides the docked panel (the shortcut or "Toggle Sandglass" brings it
  // back), or closes the dialog or pane.
  hideButton(t, blockId) {
    const isOwn = Boolean(this.overlay || this.pane);
    if (!blockId && !isOwn) return null;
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
        isOwn
          ? 'Close'
          : 'Hide the panel (bring it back with "Toggle Sandglass")',
      )
      .on_click(() => {
        if (this.overlay) closeOverlay(this.overlay);
        else if (this.pane) run('pane.close', { pane: this.pane });
        else run('layout.hide', { id: blockId });
      })
      .child(svg(isOwn ? CLOSE_ICON : HIDE_ICON).size(13));
  }

  init(props, cx) {
    const given = props ?? herdrProps();
    // The status-bar button only reads what the panel publishes.
    this.button = given?.button === true;
    if (this.button) {
      // Its own `show` prop, else the settings page's choice (stripShow).
      this.show = given.show ?? null;
      // Redraws now and then so a reading that grows old is dimmed even when
      // the panel publishes nothing new.
      if (!checking()) {
        // eslint-disable-next-line unicorn/no-array-method-this-argument -- Herdr's timer, not Array#every.
        cx.timer.every(REDRAW_MS, (later) => later.notify());
      }
      if (!checking()) listenForCommands(cx, null, this);
      return;
    }
    // Set when the panel is open as a dialog (palette → "Sandglass").
    this.overlay = typeof given?.overlay === 'string' ? given.overlay : null;
    // The settings page (settings-page.js) only reads the cards cached.
    this.page = given?.page === 'settings';
    if (this.page) {
      loadCache();
      return;
    }
    // Set when it is open as a pane (`pane.split`).
    this.pane = typeof given?.pane === 'string' ? given.pane : null;
    // Copies share this module, so only the docked panel's props are settings.
    if (given && typeof given === 'object' && !this.overlay && !this.pane) {
      block.props = given;
    }
    this.width = 300;
    // Dragging a card onto another reorders the cards (drag.js).
    this.drag = new CardDrag({
      ids: () => orderedIds(),
      reorder: (from, to, later) => moveCard(from, to, later),
    });
    this.docking = false;
    this.dockError = null;
    // For the palette's "Reset Sandglass card order" (actions.js).
    this.publishStrip = publishStrip;
    // What this copy drew last (sync).
    this.following = false;
    this.renewed = renewals.version;
    this.version = 0;
    loadCache();
    publishStrip();
    if (checking()) return;

    nameBlock();
    listenForCommands(cx, this.overlay, this);
    // A dialog opened soon after a read shows that one.
    this.tick(cx);
    // eslint-disable-next-line unicorn/no-array-method-this-argument -- Herdr's timer, not Array#every.
    cx.timer.every(TICK_MS, (later) => this.tick(later));
    // So "2m ago" and the time left on a limit stay right between reads.
    // eslint-disable-next-line unicorn/no-array-method-this-argument -- Herdr's timer, not Array#every.
    cx.timer.every(REDRAW_MS, (later) => {
      if (!isHidden()) later.notify();
    });
    // eslint-disable-next-line unicorn/no-array-method-this-argument -- Herdr's timer, not Array#every.
    cx.timer.every(RENEW_MS, (later) => this.renewLogins(later));
  }

  list(view, narrow) {
    if (visibleCards().length === 0) {
      return emptyBody(
        view.t,
        reader.loading,
        isHiding() ? () => openSettings() : null,
      );
    }
    return narrow ? this.compact(view) : this.body(view);
  }

  // The cards in order; the held one leaves a gap of its height, as it is
  // drawn above the others (heldCard).
  listItems(view, render) {
    const held = this.drag.held();
    return sortedCards().map((p) =>
      p.id === held
        ? div()
            .id(`usage-slot-${p.id}`)
            .flex_none()
            .h((this.drag.size?.h ?? 0) / view.zoom)
            .on_window_mouse_move((event) => this.drag.note(p.id, event))
        : render(p, view),
    );
  }

  // Asks the status pages of the providers shown, when due.
  readOutages(cx, options) {
    const due = outages.due(
      visibleCards().map(({ program }) => program),
      options,
    );
    if (due.length === 0) return;
    cx.spawn(async (later) => {
      await outages.read(due);
      publishStrip();
      if (this.sync()) later.notify();
    });
  }

  refresh(cx, options) {
    if (options?.manual) this.readOutages(cx, { manual: true });
    void reader.read({ ...options, owner: this });
    this.follow(cx);
  }

  refreshChanged(cx) {
    void reader.readChanged(this);
    // A card hidden on the settings page leaves the strip without a read.
    publishStrip();
    this.follow(cx);
  }

  render() {
    const t = theme();
    if (this.button) return this.strip(t);
    if (this.page) {
      // The cards the panel published, as this copy's cache may be empty.
      const published = shared(STRIP_KEY);
      return settingsPage({
        cards: [
          ...reader.providers,
          ...(Array.isArray(published) ? published : []),
        ],
        isWindows: window()?.platform === 'windows',
        kinds: providerKinds,
        overlay: this.overlay,
        prefs: prefs(),
        props: block.props,
        stripShow: stripShowProp(layout(), 'sandglass'),
        t,
      });
    }
    const now = Date.now();
    const width = this.width || 300;
    const narrow = width < COMPACT_WIDTH;
    const blockId = dockedId();
    const barWidth = Math.max(38, Math.min(220, width - 218));
    const view = {
      barWidth,
      dim: dimmer(),
      dragging: this.drag.drag?.lifted ? this.drag.drag.id : null,
      note: (id, event) => this.drag.note(id, event),
      now,
      // A plain click opens the usage page; ctrl-click (cmd-click on macOS)
      // opens the agent in a new tab. The release that ends a drag is none.
      open: (provider, event) => {
        if (this.drag.swallowClick()) return;
        if (wantsLaunch(event)) void launchAgent(provider, block.props);
        else if (usageUrlOf(provider.id)) void openUrl(usageUrlOf(provider.id));
      },
      openStatus({ program }) {
        void openUrl(statusUrlOf(program));
      },
      outages: new Map(
        withOutages(sortedCards(), outageOf).map(({ card: { id }, outage }) => [
          id,
          outage,
        ]),
      ),
      pending: reader.pending,
      press: (provider, event, cx) => this.drag.press(provider.id, event, cx),
      release: (cx) => this.drag.release(cx),
      renew: (provider, cx) => {
        renewals.request(provider);
        this.renewLogins(cx);
      },
      renewing: renewals.states(),
      t,
      zoom: zoomOf(),
    };
    const held = this.heldCard(view, narrow);
    // A release anywhere in the panel ends a drag; the order stays as shown.
    return vFlex()
      .id('sandglass-root')
      .size_full()
      .min_h(0)
      .relative()
      .bg(t.chrome)
      .on_mouse_up('left', (_event, cx) => this.drag.release(cx))
      .on_window_mouse_move((event, cx) => this.drag.move(event, cx))
      .on_size_change((size, later) => {
        // Reported in window px; the layout is in px before the zoom.
        const next = Math.round(size.width / zoomOf());
        if (Math.abs(next - this.width) < 4) {
          return;
        }

        this.width = next;
        later.notify();
      })
      .child(this.header(t, now, blockId))
      .when(!narrow && blockId === null, (el) => el.child(this.dockNotice(t)))
      .child(this.list(view, narrow))
      .child(footer(t, now, narrow))
      .when(held !== null, (el) => el.child(held));
  }

  // Has Claude Code renew the logins asked for, when this is the copy to do
  // it (renewals.js), then reads usage again.
  renewLogins(cx) {
    const docked = !this.overlay;
    renewals.beat(this, { docked });
    const asked = renewals.take(this, { docked });
    for (const entry of asked) {
      cx.spawn(async (later) => {
        try {
          await collectors.renewClaude(entry.renew);
        } catch {
          // The reading tells that the login wasn't renewed.
        }
        renewals.finish(entry);
        // A read already under way may have used the old login.
        while (reader.loading) await later.sleep(250);
        this.refresh(later, { manual: true });
      });
    }
    if (this.renewed === renewals.version) return;
    this.renewed = renewals.version;
    cx.notify();
  }

  // The status-bar strip: one chip per card (the lowest limit, or the lowest
  // of a week or longer with `show: "weekly"`; "!" for a card that only says
  // what is wrong), sized to fit; clicking toggles the panel. It reads what
  // the panel publishes and polls nothing itself.
  strip(t) {
    const now = Date.now();
    const cards = shared(STRIP_KEY);
    const entries = Array.isArray(cards) ? cards : [];
    const all = [];
    for (const entry of entries) {
      const chip = chipFor(entry, stripShow(this.show, prefs()), now);
      if (!chip) continue;
      all.push({
        ...chip,
        entry,
        label: entry.label ?? null,
        program: entry.program,
        warn: !chip.stale && !chip.alert && soonestRunOut(entry, now) !== null,
      });
    }
    const { chips, width } = fitChips(all, stripMaxPx(windowPx()));
    // Until the chips are drawn and measured, their rough width will do.
    if (chips.length === 0) this.fit(40);
    else if (!this.isMeasured) this.fit(width);
    this.isMeasured = chips.length > 0;
    const dropped = all.length - chips.length;
    return hFlex()
      .id('sandglass-strip')
      .size_full()
      .px(STRIP_PADDING / 2)
      .items_center()
      .justify_end()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(STRIP_TEXT)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => togglePanel())
      .when(chips.length === 0, (el) =>
        el
          .tooltip('Show or hide Sandglass')
          .child(svg(BUTTON_ICON).size(13).text_color(t.muted)),
      )
      .when(chips.length > 0, (el) =>
        el.child(
          hFlex()
            .id('sandglass-chips')
            .flex_none()
            .gap(CHIP_GAP)
            .items_center()
            // In window px; the layout is in px before the zoom.
            .on_size_change((size) =>
              this.fit(size.width / zoomOf() + STRIP_PADDING),
            )
            .children(
              withOutages(chips, ({ entry }) =>
                currentOutage(entry.outage, now),
              ).map(({ card: chip, outage }) =>
                stripChip({ ...chip, outage }, t, now),
              ),
            ),
        ),
      )
      .when(dropped > 0, (el) =>
        el.tooltip(`${dropped} healthier cards hidden for room`),
      );
  }

  // Whether the cards changed since this copy last drew them.
  sync() {
    if (this.version === versionNow()) return false;
    this.version = versionNow();
    return true;
  }

  // Reads when a poll is due, and shows what another copy read.
  tick(cx) {
    if (!isHidden()) this.readOutages(cx);
    if (!isHidden() && !reader.isFresh()) this.refresh(cx);
    else if (reader.loading || this.version !== versionNow()) this.follow(cx);
  }
}
