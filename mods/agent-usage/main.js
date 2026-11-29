// Remaining plan usage for the agent CLIs you run, as a right-side panel.
// Reads each CLI's own local login and asks its usage endpoint. No tokens are
// stored in the mod's state, rendered, or logged.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, theme, window } from "herdr";
import { collectAll } from "./providers.js";
import { ago, resetIn, stamp } from "./format.js";

const CACHE_KEY = "agent-usage.cache.v1";
const POLL_MS = 5 * 60 * 1000;
const SLOW_EVERY_MS = 10 * 60 * 1000;
const STALE_AFTER_MS = 10 * 60 * 1000;
const COMPACT_WIDTH = 260;

export default class AgentUsage extends View {
  init(_props, cx) {
    this.width = 300;
    this.providers = [];
    this.at = 0;
    this.loading = false;
    this.error = null;
    this.slowAt = 0;
    this.loadCache();
    if (checking()) return;

    this.refresh(cx);
    cx.timer.every(POLL_MS, (later) => {
      if (window()?.visible === false) return;
      this.refresh(later);
    });
  }

  loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return;
      const cached = JSON.parse(raw);
      if (Array.isArray(cached?.providers)) {
        this.providers = cached.providers.filter((p) => p && typeof p.id === "string" && Array.isArray(p.windows));
      }
      if (Number.isFinite(cached?.at)) this.at = cached.at;
    } catch {
      // A malformed cache is simply ignored.
    }
  }

  saveCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ at: this.at, providers: this.providers }));
    } catch {
      // The panel still works from memory if storage is full.
    }
  }

  refresh(cx, manual = false) {
    if (this.loading) return;
    if (!manual && window()?.visible === false) return;
    this.loading = true;
    cx.notify();

    cx.spawn(async (later) => {
      const slow = manual || this.slowAt === 0 || Date.now() - this.slowAt > SLOW_EVERY_MS;
      let list = [];
      let error = null;
      try {
        list = await collectAll({ slow, force: manual });
      } catch {
        error = "Could not read usage";
      }
      if (slow) this.slowAt = Date.now();

      const merged = this.merge(list, slow);
      if (list.length || !this.providers.length) {
        this.providers = merged;
        if (list.length) this.at = Date.now();
      }
      this.error = error;
      this.loading = false;
      this.saveCache();
      later.notify();
    });
  }

  merge(list, slow) {
    const previous = new Map(this.providers.map((p) => [p.id, p]));
    const merged = list.map((p) => {
      const old = previous.get(p.id);
      if (p.status === "unavailable" && old?.windows?.length) {
        const message = p.message?.includes("Rate limited")
          ? "Rate limited; showing last known values"
          : p.message
            ? `${p.message} · last known`
            : "Showing last known values";
        return { ...old, stale: true, message };
      }
      return p;
    });
    if (!slow) {
      const old = previous.get("antigravity");
      if (old && !merged.some((p) => p.id === "antigravity")) merged.push(old);
    }
    return merged;
  }

  isStale(now) {
    return this.at > 0 && now - this.at > STALE_AFTER_MS;
  }

  level(left, t) {
    if (left <= 20) return t.ansi1;
    if (left <= 45) return t.ansi3;
    return t.ansi2;
  }

  tightest(provider, now) {
    const lefts = (provider.windows ?? [])
      .filter((w) => !(w.resetsAt && w.resetsAt <= now))
      .map((w) => w.remaining);
    return lefts.length ? Math.min(...lefts) : null;
  }

  sortedProviders() {
    return [...this.providers].sort((a, b) => {
      const an = String(a.name ?? "").toLowerCase();
      const bn = String(b.name ?? "").toLowerCase();
      return an < bn ? -1 : an > bn ? 1 : 0;
    });
  }

  staleCount() {
    return this.providers.filter((p) => p.stale).length;
  }

  icon(provider, size, t) {
    if (!provider.icon) return div().size(size).flex_none().rounded(3).bg(t.raised);
    if (!provider.tint) return image(provider.icon).w(size).h(size).flex_none();
    const color = provider.id === "copilot" ? t.ansi5 : t.foreground;
    return svg(provider.icon).size(size).flex_none().text_color(color);
  }

  iconTile(provider, t) {
    return div().size(24).flex_none().flex().items_center().justify_center()
      .rounded(6).bg(t.raised).border(1).border_color(t.border)
      .child(this.icon(provider, 15, t));
  }

  pill(text, t) {
    return div().h(17).max_w(84).px(5).flex_none().flex().items_center().rounded(4)
      .bg(t.raised).text_size(9.5).text_color(t.muted)
      .truncate().tooltip(String(text))
      .child(String(text).toUpperCase());
  }

  chip(provider, t, now) {
    const tightest = this.tightest(provider, now);
    if (tightest == null) return null;
    const color = this.level(tightest, t);
    const urgent = tightest <= 20;
    const label = `${Math.round(tightest)}%`;
    return div().h(18).px(6).flex_none().flex().items_center().rounded(5)
      .bg(t.raised)
      .when(urgent, (el) => el.border(1).border_color(color))
      .text_color(color).text_size(9.5).font_semibold()
      .tooltip(`Tightest limit: ${label} remaining`)
      .child(label);
  }

  header(t, now) {
    const stale = this.isStale(now);
    const staleCount = this.staleCount();
    const label = this.loading
      ? "refreshing"
      : staleCount
        ? `${staleCount} stale`
        : this.at
          ? ago(this.at, now)
          : "waiting";
    return h_flex().h(42).px(12).gap(8).flex_none().items_center()
      .border_b(1).border_color(t.border)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Usage"))
      .child(div().flex_1())
      .child(div().text_size(10).text_color(stale || staleCount ? t.ansi3 : t.dim)
        .tooltip(this.at ? `Updated ${stamp(this.at)}` : "Not read yet")
        .child(label))
      .child(div().id("usage-refresh").size(22).flex_none().flex().items_center().justify_center()
        .rounded(5).text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Refresh usage")
        .on_click((_event, later) => this.refresh(later, true))
        .child(this.loading
          ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900)
          : svg("mods/agent-usage/refresh.svg").size(13)));
  }

  pace(w, now) {
    if (!w.durationSec || !w.resetsAt) return null;
    const elapsed = 1 - (w.resetsAt - now) / 1000 / w.durationSec;
    if (!Number.isFinite(elapsed) || elapsed <= 0.02 || elapsed >= 0.98) return null;
    return (1 - elapsed) * 100;
  }

  bar(left, w, now, t, width, hint) {
    const fill = Math.max(0, Math.min(100, left));
    const color = this.level(fill, t);
    const expected = this.pace(w, now);
    const marker = expected == null ? null : Math.max(0, Math.min(width - 2, Math.round((width * expected) / 100)));
    return div().relative().w(width).h(5).flex_none().rounded(3).bg(t.border)
      .tooltip(hint)
      .child(div().absolute().left(0).top(0).h(5).rounded(3)
        .w(Math.max(fill > 0 ? 2 : 0, Math.round((width * fill) / 100))).bg(color))
      .when(marker != null, (el) =>
        el.child(div().absolute().top(-2).h(9).w(1).left(marker).bg(t.foreground).opacity(0.35)));
  }

  windowRow(w, t, now, barWidth) {
    const passed = w.resetsAt != null && w.resetsAt <= now;
    const left = passed ? 0 : w.remaining;
    const color = passed ? t.dim : this.level(left, t);
    const percent = passed ? "reset" : `${Math.round(left)}% left`;
    const expected = this.pace(w, now);
    const details = [
      `${w.label}: ${Math.round(left)}% remaining`,
      w.resetsAt ? `Resets ${stamp(w.resetsAt)}` : null,
      expected != null ? `Pace mark: ${Math.round(100 - expected)}% of the window elapsed` : null,
    ].filter(Boolean).join("\n");
    return v_flex().gap(2)
      .child(h_flex().gap(6).items_center()
        .child(div().w(56).flex_none().truncate().text_size(10.5).text_color(t.muted)
          .tooltip(w.label).child(w.short ?? w.label))
        .child(this.bar(left, w, now, t, barWidth, details))
        .child(div().w(52).flex_none().whitespace_nowrap().text_right().text_size(11).text_color(color)
          .tooltip(details).child(percent))
        .child(div().w(42).flex_none().whitespace_nowrap().text_right().text_size(10).text_color(t.dim)
          .tooltip(passed ? "Window reset; refresh for a new reading" : w.resetsAt ? `Resets ${stamp(w.resetsAt)}` : "")
          .child(passed ? "" : resetIn(w.resetsAt, now))))
      .when(Boolean(w.note) && !passed, (el) =>
        el.child(div().text_size(9.5).text_color(t.dim).child(w.note)));
  }

  card(provider, t, now, barWidth) {
    const chip = this.chip(provider, t, now);
    return v_flex().id(`usage-card-${provider.id}`).p(10).gap(6).rounded(8).bg(t.surface)
      .border(1).border_color(t.border)
      .when(provider.stale, (el) => el.opacity(0.82))
      .child(h_flex().gap(8).items_center()
        .child(this.iconTile(provider, t))
        .child(v_flex().min_w(0).gap(1)
          .child(h_flex().gap(5).items_center()
            .child(div().min_w(0).truncate().font_semibold().text_size(12.5).text_color(t.foreground).child(provider.name))
            .when(Boolean(provider.plan), (el) => el.child(this.pill(provider.plan, t))))
          .when(provider.stale, (el) => el.child(div().text_size(9).text_color(t.dim).child("stale"))))
        .child(div().flex_1())
        .when(chip != null, (el) => el.child(chip)))
      .when(provider.status === "unavailable", (el) =>
        el.child(div().p(7).rounded(6).bg(t.raised).border(1).border_color(t.border)
          .text_size(10.5).text_color(t.ansi3)
          .tooltip(provider.id === "cursor"
            ? "Sign in to Cursor, or run `agent login` if the CLI is installed."
            : provider.message ?? "Usage unavailable")
          .child(provider.message ?? "Usage unavailable")))
      .when(provider.windows.length > 0, (el) =>
        el.child(v_flex().gap(6).children(provider.windows.map((w) => this.windowRow(w, t, now, barWidth)))))
      .when(provider.stale, (el) =>
        el.child(div().text_size(9.5).text_color(t.ansi3).child(provider.message ?? "Stale reading")))
      .when(!provider.stale && Boolean(provider.note), (el) =>
        el.child(div().text_size(9.5).text_color(t.dim).child(provider.note)));
  }

  body(t, now, barWidth) {
    if (!this.providers.length) {
      return v_flex().flex_1().min_h(0).p(14).gap(7).items_center().justify_center()
        .when(Boolean(this.error), (el) => el.child(div().text_size(10.5).text_color(t.ansi3).child(this.error)))
        .child(div().text_size(12).text_color(t.muted).child(this.loading ? "Reading usage…" : "No usage found"))
        .child(div().text_size(10.5).text_color(t.dim).child("Sign in to an agent CLI, then refresh."));
    }
    return v_flex().id("usage-body").flex_1().min_h(0).p(10).gap(9).overflow_y_scrollbar()
      .when(Boolean(this.error), (el) =>
        el.child(div().p(7).rounded(6).bg(t.raised).text_size(10).text_color(t.ansi3).child(this.error)))
      .children(this.sortedProviders().map((p) => this.card(p, t, now, barWidth)));
  }

  compact(t, now) {
    return v_flex().id("usage-compact").flex_1().min_h(0).p(8).gap(3).overflow_y_scrollbar()
      .children(this.sortedProviders().map((provider) => {
        const tightest = this.tightest(provider, now);
        const tip = [provider.name, provider.plan, provider.message ?? provider.note].filter(Boolean).join(" · ");
        return h_flex().id(`usage-${provider.id}`).h(32).px(4).gap(7).items_center().rounded(6)
          .hover((s) => s.bg(t.hover))
          .tooltip(tip)
          .child(this.iconTile(provider, t))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(provider.name))
          .when(tightest != null, (el) => el.child(this.chip(provider, t, now)))
          .when(tightest == null, (el) => el.child(div().text_size(10).text_color(t.dim).child("—")));
      }));
  }

  footer(t, now, narrow) {
    const stale = this.isStale(now);
    const empty = this.providers.length === 0;
    const color = this.loading || empty ? t.dim : stale || this.staleCount() ? t.ansi3 : t.ansi2;
    const text = this.loading
      ? "Refreshing"
      : stale
        ? "Stale reading"
        : empty
          ? "No local logins"
          : narrow
            ? "Local logins"
            : "Local logins · refresh 5m";
    return h_flex().h(26).px(12).gap(6).flex_none().items_center()
      .border_t(1).border_color(t.border)
      .tooltip("Usage is read from each CLI's local login; no token is stored.")
      .child(div().size(5).rounded(3).bg(color))
      .child(div().text_size(9).text_color(this.loading || stale || empty ? color : t.dim).child(text));
  }

  render(cx) {
    const t = theme();
    const now = Date.now();
    const width = this.width || 300;
    const narrow = width < COMPACT_WIDTH;
    const barWidth = Math.max(38, Math.min(220, width - 218));
    return v_flex().id("agent-usage-root").size_full().min_h(0).bg(t.chrome)
      .on_size_change((size, later) => {
        const next = Math.round(size.width);
        if (Math.abs(next - this.width) >= 4) {
          this.width = next;
          later.notify();
        }
      })
      .child(this.header(t, now))
      .child(narrow ? this.compact(t, now) : this.body(t, now, barWidth))
      .child(this.footer(t, now, narrow));
  }
}
