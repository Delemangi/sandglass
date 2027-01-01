// The panel's cards: one per login, with a row per limit, and the compact
// list used when the panel is narrow.
import { h_flex as hFlex, v_flex as vFlex } from 'gpui-base';
import { div, svg } from 'gpui-kit';

import { ago, backAt, percent, resetIn, stamp } from './format.js';
import { outageLines } from './outages.js';
import { SIGN_IN as CODEX_SIGN_IN } from './providers/codex.js';
import { usageUrlOf } from './providers/index.js';
import {
  isOldReading,
  isSpent,
  levelOf,
  pace,
  runsOutIn,
  spentUntil,
  tightest,
  tightestWindow,
  unusedAtReset,
} from './state.js';
import {
  backLabel,
  iconTile,
  levelColor,
  limitMark,
  runOutText,
  spareText,
  withDot,
} from './widgets.js';

// Herdr's built-in spinner, shared by its own mods.
export const SPINNER_ICON = 'mods/workspace-chrome/spinner.svg';
export const REFRESH_ICON = 'mods/sandglass/refresh.svg';
// A compact row has no line saying that its numbers are old.
const STALE_ROW_OPACITY = 0.6;
// Focus dimming (focus.js): cards the focused terminal doesn't use.
const DIM_OPACITY = 0.35;
// The red wash behind a card that can't be used until a limit resets.
const SPENT_OPACITY = 0.08;

const spentWash = (radius, t) =>
  div().absolute().inset(0).rounded(radius).bg(t.ansi1).opacity(SPENT_OPACITY);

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

// The card's lowest limit; with `showsBack`, a used-up card's says when it is
// back instead of "0%", for the compact list, which has no rows to say so.
export const chip = (provider, { now, t }, showsBack = false) => {
  const w = tightestWindow(provider, now);
  if (!w) return null;
  const left = w.remaining;
  const color = levelColor(left, t);
  const until = showsBack && left <= 0 ? spentUntil(provider, now) : null;
  const label = until === null ? percent(left) : backAt(until, now);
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
    .tooltip(`Tightest limit: ${w.label}, ${percent(left)} left`)
    .child(label);
};

export const bar = ({ hint, left, now, t, w, width }) => {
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

// What a limit's hover says; an `old` reading can't tell how fast it is used.
const windowDetails = (w, left, { now, old }) => {
  const expected = pace(w, now);
  const out = old ? null : runsOutIn(w, now);
  const spare = old ? null : unusedAtReset(w, now);
  return [
    `${w.label}: ${percent(left)} remaining`,
    ...(w.details ?? []),
    w.resetsAt ? `Resets ${stamp(w.resetsAt)}` : null,
    expected === null
      ? null
      : `Pace mark: ${Math.round(100 - expected)}% of the window elapsed`,
    out === null ? null : `${runOutText(out, now)}, before it resets`,
    spare === null ? null : spareText(w, spare, now),
  ]
    .filter(Boolean)
    .join('\n');
};

const resetTooltip = (w, passed) => {
  if (passed) return 'Window reset; refresh for a new reading';
  return w.resetsAt ? `Resets ${stamp(w.resetsAt)}` : '';
};

const windowRow = (w, { barWidth, now, old, t }) => {
  const passed = Boolean(w.resetsAt) && w.resetsAt <= now;
  const left = passed ? 0 : w.remaining;
  const color = passed ? t.dim : levelColor(left, t);
  const details = passed
    ? `${w.label}: ${resetTooltip(w, passed)}`
    : windowDetails(w, left, { now, old });
  // An empty limit shows when it is back in place of its bar.
  const empty = Boolean(w.resetsAt) && !passed && left <= 0;
  const slot = { hint: details, left, now, t, w, width: barWidth };
  // The name turns amber when the limit runs out early, teal when much of it
  // will go unused.
  const mark = passed || old ? null : limitMark(w, now, t);
  return vFlex()
    .gap(2)
    .child(
      hFlex()
        .gap(6)
        .items_center()
        .child(
          // A marked name gets a dashed underline, the usual hint that
          // hovering it says more.
          div()
            .w(56)
            .flex_none()
            .flex()
            .text_size(10.5)
            .text_color(mark === null ? t.muted : mark.color)
            .tooltip(
              mark === null
                ? w.label
                : `${w.label}
${mark.text}`,
            )
            .child(
              div()
                .min_w(0)
                .truncate()
                .when(mark !== null, (el) =>
                  el.border_b(1).border_dashed().border_color(mark.color),
                )
                .child(w.short ?? w.label),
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
            .child(passed ? 'reset' : `${percent(left)} left`),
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

// What can still be used once a limit runs out (credits, extra usage, usage
// resets), one line each under the limits; providers add them only when there
// are some.
const extraRow = ({ label, tip, value }, t) =>
  hFlex()
    .gap(6)
    .items_center()
    .text_size(10.5)
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .child(div().flex_none().text_color(t.muted).child(label))
    .child(div().min_w(0).truncate().text_color(t.foreground).child(value));

// What a refused (not expired) Claude Code login says; see claude.js.
const SIGN_IN_AGAIN = 'Run Claude Code to sign in';

const RENEW_TIP =
  'Runs Claude Code once (a one-line Haiku request) so it renews this login';

// A login Claude Code can renew: the notice with a Refresh link, then what
// the renewal is doing.
const renewText = (provider, state) => {
  if (state === 'failed') return "Couldn't refresh; run Claude Code";
  return provider.message?.startsWith(SIGN_IN_AGAIN)
    ? 'Login not accepted'
    : 'Login expired';
};

const renewNotice = (provider, { renew, renewing, t }) => {
  const state = renewing.get(provider.id);
  if (state && state !== 'failed') {
    return div()
      .text_size(10.5)
      .text_color(t.dim)
      .child('Refreshing the login…');
  }
  return hFlex()
    .min_w(0)
    .gap(5)
    .items_center()
    .text_size(10.5)
    .child(
      div()
        .min_w(0)
        .truncate()
        .text_color(t.ansi3)
        .child(renewText(provider, state)),
    )
    .child(
      div()
        .id(`usage-renew-${provider.id}`)
        .flex_none()
        .cursor_pointer()
        .text_color(t.accent)
        .hover((s) => s.underline())
        .tooltip(RENEW_TIP)
        // Not the start of dragging the card.
        .on_mouse_down('left', (_event, cx) => cx.stop_propagation())
        .on_click((_event, cx) => {
          cx.stop_propagation();
          renew(provider, cx);
        })
        .child('Refresh'),
    );
};

// More about what a refused login's card says, on hover.
const SIGN_IN_TIPS = {
  [CODEX_SIGN_IN]:
    'Codex renews an old login when it runs. If it asks you to sign in, run `codex login`.',
  // See cursor.js.
  'Sign in to Cursor':
    'Sign in to Cursor, or run `agent login` if the CLI is installed.',
};

// One amber line under the card's name when it has no reading to show.
const unavailableNotice = (provider, view) => {
  if (provider.renew && view.renew) return renewNotice(provider, view);
  const { t } = view;
  return div()
    .min_w(0)
    .truncate()
    .text_size(10.5)
    .text_color(t.ansi3)
    .tooltip(
      SIGN_IN_TIPS[provider.message] ?? provider.message ?? 'Usage unavailable',
    )
    .child(provider.message ?? 'Usage unavailable');
};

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
            provider.realAccount,
            provider.stale ? (provider.message ?? 'Stale reading') : null,
          ]
            .filter(Boolean)
            .join('\n'),
        )
        .child(parts.join(' · '));
};

// What the provider's status page says is wrong; clicking opens the page.
const outageLine = (provider, outage, { openStatus, t }) =>
  div()
    .id(`usage-outage-${provider.id}`)
    .min_w(0)
    .truncate()
    .text_size(10.5)
    .text_color(t.ansi3)
    .cursor_pointer()
    .hover((s) => s.underline())
    .tooltip([...outageLines(outage), 'Click for the status page'].join('\n'))
    // Not the start of dragging the card.
    .on_mouse_down('left', (_event, cx) => cx.stop_propagation())
    .on_click((_event, cx) => {
      cx.stop_propagation();
      openStatus(provider);
    })
    .child(outage.title);

const cardHeader = (provider, view) => {
  const { pending, t } = view;
  const tight = chip(provider, view);
  const account = accountLine(provider, t);
  // A card can show its last values and still have a login to renew.
  const needsRenewal = Boolean(provider.renew && view.renew);
  const outage = view.outages.get(provider.id) ?? null;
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
        .when(provider.status === 'unavailable' || needsRenewal, (el) =>
          el.child(unavailableNotice(provider, view)),
        )
        .when(outage !== null, (el) =>
          el.child(outageLine(provider, outage, view)),
        ),
    )
    .when(pending.has(provider.program), (el) => el.child(cardSpinner(t)))
    .when(tight !== null, (el) => el.child(tight));
};

// A card's note, with its age when it is another program's saved reading.
const noteText = (provider, now) =>
  provider.cached
    ? `${provider.note}, read ${ago(provider.updatedAt, now)}`
    : provider.note;

export const card = (provider, view) => {
  const { now, t } = view;
  const old = isOldReading(provider, now);
  return vFlex()
    .id(`usage-card-${provider.id}`)
    .relative()
    .p(10)
    .gap(6)
    .rounded(8)
    .bg(t.surface)
    .border(1)
    .border_color(t.border)
    .when(Boolean(usageUrlOf(provider.id)), (el) =>
      el.cursor_pointer().hover((s) => s.border_color(t.accent)),
    )
    .on_click((event) => view.open(provider, event))
    .on_mouse_down('left', (event, cx) => view.press(provider, event, cx))
    .on_mouse_up('left', (_event, cx) => view.release(cx))
    .when(Boolean(view.note), (el) =>
      el.on_window_mouse_move((event) => view.note(provider.id, event)),
    )
    .when(view.dragging === provider.id, (el) => el.border_color(t.accent))
    .when(provider.stale, (el) => el.opacity(0.82))
    .when(view.dim?.(provider) === true, (el) => el.opacity(DIM_OPACITY))
    .when(isSpent(provider, now), (el) => el.child(spentWash(7, t)))
    .child(cardHeader(provider, view))
    .when(provider.windows.length > 0, (el) =>
      el.child(
        vFlex()
          .gap(6)
          .children(
            provider.windows.map((w) => windowRow(w, { ...view, old })),
          ),
      ),
    )
    .when(provider.extras?.length > 0, (el) =>
      el.child(
        vFlex()
          .gap(3)
          .children(provider.extras.map((row) => extraRow(row, t))),
      ),
    )
    .when(provider.stale, (el) =>
      el.child(
        div()
          .text_size(9.5)
          .text_color(t.ansi3)
          .child(
            // The Refresh link's line already says why.
            `${
              provider.renew && view.renew
                ? 'Showing last known values'
                : (provider.message ?? 'Stale reading')
            }, read ${ago(provider.updatedAt, now)}`,
          ),
      ),
    )
    .when(!provider.stale && Boolean(provider.note), (el) =>
      el.child(
        div().text_size(9.5).text_color(t.dim).child(noteText(provider, now)),
      ),
    );
};

// The compact list's Refresh link: an icon, or what the renewal is doing.
const compactRenew = (provider, { renew, renewing, t }) => {
  const state = renewing.get(provider.id);
  if (state && state !== 'failed') return cardSpinner(t);
  return (
    div()
      .id(`usage-renew-${provider.id}`)
      .size(18)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .cursor_pointer()
      .hover((s) => s.bg(t.raised))
      .tooltip(`${renewText(provider, state)}. Refresh: ${RENEW_TIP}`)
      // Not the start of dragging the row.
      .on_mouse_down('left', (_event, cx) => cx.stop_propagation())
      .on_click((_event, cx) => {
        cx.stop_propagation();
        renew(provider, cx);
      })
      .child(svg(REFRESH_ICON).size(12).text_color(t.ansi3))
  );
};

// The compact list's number: the card's lowest limit, or an amber "!" when it
// only says what is wrong (the row's tooltip has the words).
const compactReading = (provider, view) => {
  const { now, t } = view;
  if (tightest(provider, now) !== null) return chip(provider, view, true);
  const isWrong = provider.status === 'unavailable';
  // The Refresh icon says it already.
  if (isWrong && provider.renew && view.renew) return null;
  return div()
    .px(6)
    .text_size(isWrong ? 11.5 : 10)
    .text_color(isWrong ? t.ansi3 : t.dim)
    .child(isWrong ? '!' : '-');
};

export const compactRow = (provider, view) => {
  const { now, pending, t } = view;
  const reading = compactReading(provider, view);
  const outage = view.outages.get(provider.id) ?? null;
  const tip = [
    provider.name,
    provider.account,
    provider.realAccount,
    provider.plan,
    ...(provider.extras ?? []).map((row) => `${row.label}: ${row.value}`),
    provider.message ?? noteText(provider, now),
    provider.stale ? `read ${ago(provider.updatedAt, now)}` : null,
    ...outageLines(outage),
  ]
    .filter(Boolean)
    .join(' · ');
  return hFlex()
    .id(`usage-${provider.id}`)
    .relative()
    .h(32)
    .px(4)
    .gap(7)
    .items_center()
    .rounded(6)
    .hover((s) => s.bg(t.hover))
    .on_mouse_down('left', (event, cx) => view.press(provider, event, cx))
    .on_mouse_up('left', (_event, cx) => view.release(cx))
    .when(Boolean(view.note), (el) =>
      el.on_window_mouse_move((event) => view.note(provider.id, event)),
    )
    .when(provider.stale, (el) => el.opacity(STALE_ROW_OPACITY))
    .when(view.dim?.(provider) === true, (el) => el.opacity(DIM_OPACITY))
    .when(view.dragging === provider.id, (el) => el.bg(t.hover))
    .when(Boolean(usageUrlOf(provider.id)), (el) => el.cursor_pointer())
    .on_click((event) => view.open(provider, event))
    .tooltip(tip)
    .when(isSpent(provider, now), (el) => el.child(spentWash(6, t)))
    .child(withDot(iconTile(provider, t), outage !== null, t))
    .child(
      hFlex()
        .flex_1()
        .min_w(0)
        .gap(5)
        .items_center()
        .child(
          // The account is cut short before the name.
          div()
            .flex_none()
            .whitespace_nowrap()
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
    .when(Boolean(provider.renew && view.renew), (el) =>
      el.child(compactRenew(provider, view)),
    )
    .when(reading !== null, (el) => el.child(reading));
};

const emptyTitle = (loading, isHiding) => {
  if (loading) return 'Reading usage…';
  return isHiding ? 'No cards left to show; some are hidden' : 'No usage found';
};

// The panel without cards. `openSettings` is given when the settings hide some.
export const emptyBody = (t, loading, openSettings = null) =>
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
        .child(emptyTitle(loading, openSettings)),
    )
    .child(
      openSettings
        ? div()
            .id('usage-show-hidden')
            .text_size(10.5)
            .text_color(t.accent)
            .cursor_pointer()
            .hover((s) => s.underline())
            .on_click(() => openSettings())
            .child('Choose cards in the settings')
        : div()
            .text_size(10.5)
            .text_color(t.dim)
            .child('Sign in to an agent CLI, then refresh.'),
    );
