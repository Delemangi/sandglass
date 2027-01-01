// Small pieces shared by the panel and the status-bar strip.
import { h_flex as hFlex } from 'gpui-base';
import { div, image, svg } from 'gpui-kit';

import { ago, backAt, percent, resetIn } from './format.js';
import { outageLines } from './outages.js';
import { levelOf, liveWindows, runsOutIn, unusedAtReset } from './state.js';
import { LABEL_TEXT } from './strip.js';

export const levelColor = (left, t) => {
  const level = levelOf(left);
  if (level === 'low') return t.ansi1;
  if (level === 'mid') return t.ansi3;
  return t.ansi2;
};

const providerIcon = (provider, size, t) => {
  if (!provider.icon) {
    return div().size(size).flex_none().rounded(3).bg(t.raised);
  }
  if (!provider.tint) return image(provider.icon).w(size).h(size).flex_none();
  const color = provider.program === 'copilot' ? t.ansi5 : t.foreground;
  return svg(provider.icon).size(size).flex_none().text_color(color);
};

// An icon with an amber dot in its corner while its provider has an outage.
export const withDot = (icon, isOn, t) =>
  isOn
    ? div()
        .relative()
        .flex_none()
        .child(icon)
        .child(
          div()
            .absolute()
            .top(-2)
            .right(-2)
            .size(6)
            .rounded(3)
            .border(1)
            .border_color(t.chrome)
            .bg(t.ansi3),
        )
    : icon;

// An icon button in the panel's header.
export const headerButton = (t, { id, onClick, picture, tooltip }) =>
  div()
    .id(id)
    .size(22)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(5)
    .text_color(t.dim)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tooltip)
    .on_click(onClick)
    .child(picture);

// A card's provider icon on a small raised tile.
export const iconTile = (provider, t) =>
  div()
    .size(24)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .bg(t.raised)
    .border(1)
    .border_color(t.border)
    .child(providerIcon(provider, 15, t));

// In place of an empty limit's bar: when it is back ("Back at 22:40").
export const backLabel = ({ hint, now, t, w, width }) =>
  div()
    .w(width)
    .flex_none()
    .truncate()
    .text_size(10)
    .text_color(t.ansi1)
    .tooltip(hint)
    .child(`Back ${backAt(w.resetsAt, now)}`);

// "Runs out in 4h 10m", for a limit used faster than it lasts.
export const runOutText = (inMs, now) =>
  `Runs out in ${resetIn(now + Math.max(60_000, inMs), now)} at this pace`;

// "Resets in 9h 12m with 62% left; …", for a long limit about to reset.
export const spareText = (w, untilMs, now) =>
  `Resets in ${resetIn(now + untilMs, now)} with ${percent(w.remaining)} left; anything unused is lost`;

// How a limit's name is marked, if at all: amber when it runs out before its
// reset, teal when it resets soon with much of it unused.
export const limitMark = (w, now, t) => {
  const out = runsOutIn(w, now);
  if (out !== null) return { color: t.ansi3, text: runOutText(out, now) };
  const spare = unusedAtReset(w, now);
  return spare === null
    ? null
    : { color: t.ansi6, text: spareText(w, spare, now) };
};

// The soonest a card's limit runs out at its pace, in ms, or null.
export const soonestRunOut = (entry, now) => {
  const times = liveWindows(entry, now)
    .map((w) => runsOutIn(w, now))
    .filter((ms) => ms !== null);
  return times.length > 0 ? Math.min(...times) : null;
};

// A chip's hover: the entry's account and its alert, or the limit its number
// comes from and every limit with its reset and when one runs out at its
// pace.
const chipTip = ({ alert, entry, outage, shown, stale }, now) => {
  const head = [
    [entry.name, entry.account, entry.realAccount].filter(Boolean).join(' · '),
    ...outageLines(outage),
  ].join('\n');
  if (alert) return `${head}\n${alert}`;
  const read = entry.updatedAt ? `, read ${ago(entry.updatedAt, now)}` : '';
  const lines = liveWindows(entry, now).map((w) => {
    const reset = w.resetsAt ? `, resets in ${resetIn(w.resetsAt, now)}` : '';
    const out = stale ? null : runsOutIn(w, now);
    const warn = out === null ? '' : ` (${runOutText(out, now).toLowerCase()})`;
    return w.remaining <= 0 && w.resetsAt
      ? `${w.label}: 0% left, back ${backAt(w.resetsAt, now)}`
      : `${w.label}: ${percent(w.remaining)} left${reset}${warn}`;
  });
  const source = [stale && entry.message, shown && `Showing ${shown}`].filter(
    Boolean,
  );
  const title = stale ? `${head} (stale${read})` : head;
  return [title, ...source, ...lines].join('\n');
};

// One card on the strip: icon, a short label when its provider has several
// cards, the percentage (dimmed when stale), when a used-up card is back, or an
// amber "!" for a card that only says what is wrong, and an amber dot when a limit runs out early.
export const stripChip = (chip, t, now) => {
  const { alert, back, entry, label, outage, stale, value, warn } = chip;
  const reading = back ?? percent(value);
  let color = t.ansi3;
  if (!alert) color = stale ? t.muted : levelColor(value, t);
  return hFlex()
    .id(`sandglass-chip-${entry.id}`)
    .gap(4)
    .items_center()
    .flex_none()
    .tooltip(chipTip(chip, now))
    .child(withDot(providerIcon(entry, 13, t), Boolean(outage), t))
    .when(Boolean(label), (el) =>
      el.child(div().text_size(LABEL_TEXT).text_color(t.muted).child(label)),
    )
    .child(
      div()
        .text_color(color)
        .child(alert ? '!' : reading),
    )
    .when(warn, (el) =>
      el.child(div().size(5).flex_none().rounded(3).bg(t.ansi3)),
    );
};
