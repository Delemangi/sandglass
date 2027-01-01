// The settings page: a dialog opened from the panel's header or the palette
// ("Sandglass settings"). Its choices go to prefs.js; a choice the layout's
// props set is shown as such and can't be changed here.
import { h_flex as hFlex, v_flex as vFlex } from 'gpui-base';
import { div, svg } from 'gpui-kit';
import { closeOverlay, run } from 'herdr';

import { hideChoices, isFixed, toggleHidden } from './options.js';
import { setPrefs } from './prefs.js';

const CLOSE_ICON = 'mods/workspace-chrome/x.svg';
const SETTINGS_ICON = 'mods/workspace-chrome/settings.svg';
const FIXED_TIP = "Set in the layout's props";

// Reads the cards again in the panel, as a hidden card that comes back or
// WSL turned on has nothing read yet.
const refreshPanel = () => run('sandglass.refresh');

const sectionTitle = (t, text) =>
  div().pt(4).text_size(9.5).font_semibold().text_color(t.dim).child(text);

const switchKnob = (t, on, fixed) =>
  div()
    .w(28)
    .h(16)
    .flex_none()
    .rounded(8)
    .opacity(fixed ? 0.5 : 1)
    .bg(on ? t.accent : t.border)
    .child(
      div()
        .size(12)
        .mt(2)
        .ml(on ? 14 : 2)
        .rounded(6)
        .bg(on ? (t.accent_foreground ?? '#ffffff') : t.muted),
    );

const switchRow = (t, { about, fixed, flip, id, label, on }) =>
  hFlex()
    .id(`sandglass-switch-${id}`)
    .py(6)
    .gap(10)
    .items_center()
    .when(!fixed, (el) =>
      el.cursor_pointer().on_click((_event, cx) => {
        flip(!on);
        cx.notify();
      }),
    )
    .when(fixed, (el) => el.tooltip(FIXED_TIP))
    .child(
      vFlex()
        .flex_1()
        .min_w(0)
        .child(div().text_size(12.5).child(label))
        .child(
          div()
            .text_size(10.5)
            .text_color(t.dim)
            .child(fixed ? `${about} ${FIXED_TIP}.` : about),
        ),
    )
    .child(switchKnob(t, on, fixed));

const hideChip = (t, prefs, choice) =>
  div()
    .id(`sandglass-hide-${choice.id}`)
    .h(20)
    .max_w(300)
    .px(7)
    .flex()
    .items_center()
    .rounded(5)
    .truncate()
    .bg(choice.hidden ? t.background : t.raised)
    .border(1)
    .border_color(choice.hidden ? t.border : t.raised)
    .text_size(11)
    .text_color(choice.hidden ? t.dim : t.foreground)
    .when(choice.hidden, (el) => el.line_through())
    .when(choice.locked, (el) => el.opacity(0.6).tooltip(FIXED_TIP))
    .when(!choice.locked, (el) =>
      el
        .cursor_pointer()
        .tooltip(choice.hidden ? 'Hidden: click to show' : 'Click to hide')
        .on_click((_event, cx) => {
          setPrefs(toggleHidden(prefs, choice));
          refreshPanel();
          cx.notify();
        }),
    )
    .child(choice.label);

const button = (t, { enabled, id, label, onClick }) =>
  div()
    .id(id)
    .px(9)
    .py(4)
    .rounded(5)
    .border(1)
    .border_color(t.border)
    .text_size(11.5)
    .text_color(enabled ? t.foreground : t.dim)
    .when(enabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_event, cx) => {
          onClick();
          cx.notify();
        }),
    )
    .child(label);

const header = (t, overlay) =>
  hFlex()
    .gap(8)
    .items_center()
    .child(svg(SETTINGS_ICON).size(15).text_color(t.muted))
    .child(
      div().flex_1().font_semibold().text_size(14).child('Sandglass settings'),
    )
    .when(Boolean(overlay), (el) =>
      el.child(
        div()
          .id('sandglass-settings-close')
          .p(4)
          .rounded(5)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip('Close')
          .on_click(() => closeOverlay(overlay))
          .child(svg(CLOSE_ICON).size(12).text_color(t.muted)),
      ),
    );

// `model`: { cards, editor, isWindows, kinds, named, overlay, prefs, props, stripShow, t };
// `named` are the cards that can get a name (names.js); `stripShow` is the strip block's own `show` prop, or null.
export const settingsPage = ({
  cards,
  editor,
  isWindows,
  kinds,
  named,
  overlay,
  prefs,
  props,
  stripShow,
  t,
}) => {
  const switches = [
    {
      about: "Dim the cards the focused terminal's agent doesn't use.",
      fixed: isFixed(props, 'focus'),
      flip: (on) => setPrefs({ focus: on }),
      id: 'focus',
      label: 'Focus dimming',
      on: isFixed(props, 'focus') ? props.focus : prefs.focus,
    },
    {
      about:
        "Show each card's limit of a week or longer on the status bar, instead of its lowest.",
      fixed: stripShow !== null,
      flip: (on) => setPrefs({ show: on ? 'weekly' : 'lowest' }),
      id: 'weekly',
      label: 'Weekly numbers on the status bar',
      on: (stripShow ?? prefs.show) === 'weekly',
    },
    {
      about: 'Cards you can use now stay on top, then the first one back.',
      fixed: false,
      flip: (on) => {
        setPrefs({ sinkSpent: on });
        // The status-bar strip follows; nothing is read again.
        refreshPanel();
      },
      id: 'spent',
      label: 'Used-up cards last',
      on: prefs.sinkSpent,
    },
  ];
  if (isWindows) {
    switches.push({
      about: 'Also read the logins inside running WSL distributions.',
      fixed: isFixed(props, 'wsl'),
      flip: (on) => {
        setPrefs({ wsl: on });
        refreshPanel();
      },
      id: 'wsl',
      label: 'WSL',
      on: isFixed(props, 'wsl') ? props.wsl : prefs.wsl,
    });
  }
  const choices = hideChoices({ cards, kinds, prefs, props });
  return vFlex()
    .id('sandglass-settings')
    .size_full()
    .min_h(0)
    .overflow_y_scroll()
    .p(16)
    .gap(10)
    .bg(t.popover ?? t.surface)
    .text_color(t.foreground)
    .child(header(t, overlay))
    .child(
      vFlex()
        .gap(2)
        .children(switches.map((s) => switchRow(t, s))),
    )
    .child(sectionTitle(t, 'CARDS'))
    .child(
      div()
        .text_size(10.5)
        .text_color(t.dim)
        .child('Click a provider or a card to hide it.'),
    )
    .child(
      hFlex()
        .flex_wrap()
        .gap(4)
        .children(choices.map((choice) => hideChip(t, prefs, choice))),
    )
    .when(named.length > 0, (el) =>
      el
        .child(sectionTitle(t, 'NAMES'))
        .child(
          div()
            .text_size(10.5)
            .text_color(t.dim)
            .child(
              'Click a card to give it your own name. An empty name gives the account back.',
            ),
        )
        .child(editor.list(t, named)),
    )
    .child(
      hFlex()
        .pt(4)
        .gap(8)
        .items_center()
        .child(
          button(t, {
            enabled: prefs.order.length > 0,
            id: 'sandglass-reset-order',
            label: 'Reset card order',
            onClick: () => {
              setPrefs({ order: [] });
              // The panel then reorders the status-bar strip too.
              run('sandglass.reset-order');
            },
          }),
        )
        .child(
          div()
            .flex_1()
            .text_size(10.5)
            .text_color(t.dim)
            .child('Drag a card onto another to reorder them.'),
        ),
    )
    .child(div().flex_1())
    .child(
      div()
        .text_size(10.5)
        .text_color(t.dim)
        .child(
          "Login folders and ctrl-click commands are set in the layout's props; see the README.",
        ),
    );
};
