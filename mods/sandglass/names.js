// The settings page's "Names": a click on a card opens a box to type your own
// name for it. Each change is saved as it is typed, so closing the page loses
// nothing (Herdr keeps Escape for that).
import { h_flex as hFlex, Input, InputState, v_flex as vFlex } from 'gpui-base';
import { div } from 'gpui-kit';

const FIXED_TIP = "Named in the layout's props";

export class NameEditor {
  // `save` keeps a card's name, by card id; an empty one removes it.
  constructor(save) {
    this.save = save;
    // The card being named.
    this.id = null;
    this.input = InputState.new({ placeholder: 'Your name for this card' });
    this.input.on('change', (_event, later) => {
      if (this.id === null) return;
      this.save(this.id, this.input.value());
      later.notify();
    });
    this.input.on('submit', (_event, later) => {
      this.close();
      later.notify();
    });
  }

  box(t) {
    return hFlex()
      .id('sandglass-name-box')
      .h(24)
      .px(7)
      .rounded(5)
      .border(1)
      .border_color(t.input)
      .bg(t.background)
      .child(
        Input.new(this.input)
          .flex_1()
          .h_full()
          .text_size(11.5)
          .text_color(t.foreground),
      );
  }

  close() {
    this.id = null;
    this.input.blur();
  }

  list(t, cards) {
    return vFlex()
      .gap(2)
      .children(
        cards.map((card) =>
          card.id === this.id ? this.box(t) : this.row(t, card),
        ),
      );
  }

  open(card) {
    this.id = card.id;
    this.input.set_value(card.ownName ?? '');
    this.input.focus();
  }

  row(t, card) {
    const fixed = card.labelled === true;
    return hFlex()
      .id(`sandglass-name-${card.id}`)
      .h(24)
      .px(7)
      .gap(6)
      .items_center()
      .rounded(5)
      .text_size(11.5)
      .when(fixed, (el) => el.opacity(0.6).tooltip(FIXED_TIP))
      .when(!fixed, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip('Click to name this card')
          .on_click((_event, later) => {
            this.open(card);
            later.notify();
          }),
      )
      .child(div().flex_none().text_color(t.muted).child(card.name))
      .child(
        div()
          .min_w(0)
          .truncate()
          .child(card.account ?? ''),
      )
      .when(Boolean(card.realAccount), (el) =>
        el.child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_color(t.dim)
            .child(card.realAccount),
        ),
      );
  }
}
