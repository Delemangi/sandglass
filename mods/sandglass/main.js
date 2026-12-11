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
  listenForCommands,
  nameBlock,
  openUrl,
  shownLayout,
  togglePanel,
} from './actions.js';
import { card, compactRow, emptyBody, SPINNER_ICON } from './cards.js';
import { launchAgent, wantsLaunch } from './launch.js';

// Focus dimming: the cards of the agent in the focused terminal stay lit;
// every other card is dimmed, and all of them when the focused terminal runs
// no agent. A terminal says which login it uses with the label
// `sandglass.profile=<folder>` (e.g. `.claude-work`, set by a launcher script
// with `hc`); without it, the CLI's default folder (`.claude`). Turn off with
// `"focus": false` in the layout block's props.
const PROFILE_LABEL = 'sandglass.profile';

// Card order: while the focus is on something that is not a
// terminal (pressing a card focuses this panel), the cards keep the last
// terminal's choice instead of all dimming.
let lastAgent = null;

const focusedAgent = () => {
  const now = focused();
  const id = now?.shown ?? now?.terminal;
  if (!id) return lastAgent;
  const term = terminals().find((t) => t.address === id);
  if (!term?.program?.agent) {
    lastAgent = null;
    return null;
  }
  const label = term.labels?.[PROFILE_LABEL];
  lastAgent = {
    profile:
      typeof label === 'string' && label !== ''
        ? label
        : `.${term.program.key}`,
    program: term.program.key,
  };
  return lastAgent;
};

// Which cards to dim, or null for none.
const dimmer = (props) => {
  if (props?.focus === false) return null;
  let agent = null;
  try {
    agent = focusedAgent();
  } catch {
    return null;
  }
  return (provider) =>
    agent === null ||
    provider.program !== agent.program ||
    (typeof provider.profile === 'string' && provider.profile !== agent.profile);
};
import { ago, stamp } from './format.js';
import { copyName, isShipped } from './layout.js';
import { createCollectors, usageUrlOf } from './providers/index.js';
import {
  cachedProviders,
  isStale,
  mergeProgram,
  settleRenewals,
  sortProviders,
  staleCount,
} from './state.js';
import { CHIP_GAP, chipFor, fitChips, stripCards } from './strip.js';
import { soonestRunOut, stripChip } from './widgets.js';

const CACHE_KEY = 'sandglass.cache.v1';
// Card order: the card ids in the order the person dragged them.
const ORDER_KEY = 'sandglass.order.v1';
const POLL_MS = 5 * 60 * 1_000;
const SLOW_EVERY_MS = 10 * 60 * 1_000;
const COMPACT_WIDTH = 260;
const HIDE_ICON = 'mods/workspace-chrome/panel-right.svg';
const CLOSE_ICON = 'mods/workspace-chrome/x.svg';
const REFRESH_ICON = 'mods/sandglass/refresh.svg';
const BUTTON_ICON = 'mods/sandglass/sandglass.svg';
// The cards' limits, published by the panel for the status-bar strip.
const STRIP_KEY = 'sandglass.strip';
// The widest the strip makes its block, in px.
const STRIP_MAX_PX = 560;
const STRIP_REDRAW_MS = 60 * 1_000;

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
      // Redraws now and then so a reading that grows old is dimmed even when
      // the panel publishes nothing new.
      if (!checking()) {
        // eslint-disable-next-line unicorn/no-array-method-this-argument -- Herdr's timer, not Array#every.
        cx.timer.every(STRIP_REDRAW_MS, (later) => later.notify());
      }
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
    this.order = this.loadOrder();
    // Id of the card the mouse went down on, while a drag may be under way.
    // Drag state: `drag` while the button is down on a card, `settle` while a
    // released card glides back to its slot, `rects` where each card is drawn
    // (window px), `root` where the panel is, `held` the card's size.
    this.drag = null;
    this.settle = null;
    this.settleToken = 0;
    this.rects = new Map();
    this.root = null;
    this.held = null;
    this.pointerY = 0;
    // True once a press has moved a card: the click that ends it is not a click.
    this.moved = false;
    this.at = 0;
    this.loading = false;
    this.docking = false;
    this.dockError = null;
    // Programs whose provider is being read right now.
    this.pending = new Set();
    // Card ids whose login Claude Code is renewing: 'running', 'reading'
    // (renewed, usage being read again) or 'failed'. See settleRenewals.
    this.renewing = new Map();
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

  loadOrder() {
    try {
      const raw = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]');
      return Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  // Moves the card `from` to where the card `to` is, and keeps that order.
  moveCard(from, to, cx) {
    if (from === null || from === to) return;
    const ids = sortProviders(this.providers, this.order).map((p) => p.id);
    const start = ids.indexOf(from);
    const end = ids.indexOf(to);
    if (start < 0 || end < 0) return;
    ids.splice(end, 0, ...ids.splice(start, 1));
    this.moved = true;
    this.order = ids;
    try {
      localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
    } catch {
      // The order still holds until the panel closes.
    }
    this.publishStrip();
    cx.notify();
  }

  listItems(view, render) {
    return sortProviders(this.providers, this.order).map((p) =>
      p.id === view.held
        ? div()
            .id(`usage-slot-${p.id}`)
            .flex_none()
            .h((this.held?.h ?? 0) / view.zoom)
            .on_window_mouse_move((event) => view.rect(p.id, event))
        : render(p, view),
    );
  }

  noteRect(id, event) {
    if (!event.local_position) return;
    this.rects.set(id, {
      h: event.bounds?.height ?? 0,
      top: event.position.y - event.local_position.y,
    });
  }

  press(provider, event, cx) {
    this.moved = false;
    this.settleToken += 1;
    this.settle = null;
    const local = event.local_position;
    if (!local) return;
    this.noteRect(provider.id, event);
    this.held = {
      h: event.bounds?.height ?? 0,
      left: event.position.x - local.x,
      w: event.bounds?.width ?? 0,
    };
    this.drag = {
      grab: local.y,
      id: provider.id,
      lifted: false,
      sawButton: false,
      y0: event.position.y,
    };
    this.pointerY = event.position.y;
    cx.notify();
  }

  // Every pointer move in the window: the held card follows it, and swaps
  // places with a neighbour once its middle passes that neighbour's middle.
  onMove(event, cx) {
    if (event.local_position) {
      this.root = {
        left: event.position.x - event.local_position.x,
        top: event.position.y - event.local_position.y,
      };
    }
    const drag = this.drag;
    if (drag === null) return;
    if (event.pressed_button) drag.sawButton = true;
    else if (drag.sawButton) {
      this.release(cx);
      return;
    }
    this.pointerY = event.position.y;
    if (!drag.lifted) {
      if (Math.abs(event.position.y - drag.y0) < 4 || !this.root) return;
      drag.lifted = true;
      this.moved = true;
      cx.notify();
      return;
    }
    const ids = sortProviders(this.providers, this.order).map((p) => p.id);
    const at = ids.indexOf(drag.id);
    if (at >= 0) {
      const centre = this.pointerY - drag.grab + (this.held?.h ?? 0) / 2;
      const next = this.rects.get(ids[at + 1]);
      const prev = this.rects.get(ids[at - 1]);
      if (next && centre > next.top + next.h / 2) {
        this.moveCard(drag.id, ids[at + 1], cx);
      } else if (prev && centre < prev.top + prev.h / 2) {
        this.moveCard(drag.id, ids[at - 1], cx);
      }
    }
    cx.notify();
  }

  // The button is up: a lifted card glides back to its slot.
  release(cx) {
    const drag = this.drag;
    this.drag = null;
    if (drag === null) return;
    if (!drag.lifted) {
      cx.notify();
      return;
    }
    this.settle = { from: this.pointerY - drag.grab, id: drag.id, p: 0 };
    this.settleToken += 1;
    const token = this.settleToken;
    cx.notify();
    cx.spawn(async (later) => {
      for (let step = 1; step <= 9; step += 1) {
        await later.sleep(16);
        if (token !== this.settleToken || this.settle === null) return;
        this.settle.p = step / 9;
        later.notify();
      }
      if (token === this.settleToken) this.settle = null;
      later.notify();
    });
  }

  // The held card, drawn above everything else, or null.
  heldOverlay(view, narrow) {
    const id = view.held;
    const rect = id === null ? null : this.rects.get(id);
    const provider = this.providers.find((p) => p.id === id);
    if (!rect || !provider || !this.root || !this.held) return null;
    let top = rect.top;
    if (this.drag?.lifted) top = this.pointerY - this.drag.grab;
    else if (this.settle) {
      const ease = 1 - (1 - this.settle.p) ** 3;
      top = this.settle.from + (rect.top - this.settle.from) * ease;
    }
    const z = view.zoom;
    return div()
      .absolute()
      .top((top - this.root.top) / z)
      .left((this.held.left - this.root.left) / z)
      .w(this.held.w / z)
      .shadow_2xl()
      .child(
        (narrow ? compactRow : card)(provider, {
          ...view,
          dragging: id,
          held: null,
          rect: () => {},
        }),
      );
  }

  // Shares the cards with the status-bar strip when they changed.
  publishStrip() {
    const next = stripCards(this.providers, this.order);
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
        this.renewing = settleRenewals(this.renewing, this.providers);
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
    const view = {
      barWidth,
      dim: dimmer(block.props),
      now,
      // Card launch: ctrl-click opens the agent in a new tab (launch.js).
      open: (provider, event) => {
        // Card order: the release that ends a drag is no click.
        if (this.moved) {
          this.moved = false;
          return;
        }
        if (wantsLaunch(event)) launchAgent(provider, block.props);
        else openUrl(usageUrlOf(provider.id));
      },
      // Card order: the held card follows the pointer.
      dragging: this.drag?.lifted ? this.drag.id : null,
      held: this.drag?.lifted ? this.drag.id : (this.settle?.id ?? null),
      press: (provider, event, cx) => this.press(provider, event, cx),
      rect: (id, event) => this.noteRect(id, event),
      release: (cx) => this.release(cx),
      zoom: Number(herdrSettings()?.zoom) || 1,
      pending: this.pending,
      renew: (provider, cx) => this.renewLogin(provider, cx),
      renewing: this.renewing,
      t,
    };
    const overlay = this.heldOverlay(view, narrow);
    if (overlay === null) view.held = null;
    return vFlex()
      .id('sandglass-root')
      .size_full()
      .min_h(0)
      .relative()
      .bg(t.chrome)
      // A release anywhere ends the drag; the order stays as shown.
      .on_mouse_up('left', (_event, cx) => this.release(cx))
      .on_window_mouse_move((event, cx) => this.onMove(event, cx))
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
      .child(this.footer(t, now, narrow))
      .when(overlay !== null, (el) => el.child(overlay));
  }

  // Has Claude Code renew the card's login, then reads usage again.
  renewLogin(provider, cx) {
    const state = this.renewing.get(provider.id);
    if (state === 'running' || state === 'reading') return;
    this.renewing.set(provider.id, 'running');
    cx.notify();
    cx.spawn(async (later) => {
      let renewed = false;
      try {
        renewed = await collectors.renewClaude(provider.renew?.dir ?? '');
      } catch {
        // Reported as not renewed.
      }
      // Until the next reading shows the card again, no second click: each
      // one is a paid request.
      this.renewing.set(provider.id, renewed ? 'reading' : 'failed');
      later.notify();
      if (!renewed) return;
      // A read already under way may have used the old login.
      while (this.loading) await later.sleep(250);
      this.refresh(later, true);
    });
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
      const chip = chipFor(entry, this.show, now);
      if (!chip) continue;
      all.push({
        ...chip,
        entry,
        label: entry.label ?? null,
        warn: !chip.stale && !chip.alert && soonestRunOut(entry, now) !== null,
      });
    }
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
