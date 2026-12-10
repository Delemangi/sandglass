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

const focusedAgent = () => {
  const now = focused();
  const id = now?.shown ?? now?.terminal;
  if (!id) return null;
  const term = terminals().find((t) => t.address === id);
  if (!term?.program?.agent) return null;
  const label = term.labels?.[PROFILE_LABEL];
  return {
    profile:
      typeof label === 'string' && label !== ''
        ? label
        : `.${term.program.key}`,
    program: term.program.key,
  };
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
import { CHIP_GAP, chipValue, fitChips, stripCards } from './strip.js';
import { soonestRunOut, stripChip } from './widgets.js';

const CACHE_KEY = 'sandglass.cache.v1';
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
      open: (provider, event) =>
        wantsLaunch(event)
          ? launchAgent(provider, block.props)
          : openUrl(usageUrlOf(provider.id)),
      pending: this.pending,
      renew: (provider, cx) => this.renewLogin(provider, cx),
      renewing: this.renewing,
      t,
    };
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
