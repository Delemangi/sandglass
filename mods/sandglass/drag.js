// Dragging a card onto another to reorder the cards. Press a card and move:
// it lifts and follows the pointer, swaps places once its middle passes a
// neighbour's, and glides into its slot on release. Free of Herdr imports:
// the view passes its `cx` in and draws what `held()` and `top()` describe.

// How far the pointer moves before a press becomes a drag, in window px.
const LIFT_PX = 4;
const SETTLE_STEPS = 9;
const SETTLE_STEP_MS = 16;

export class CardDrag {
  // `ids()` gives the cards' ids in the order shown; `reorder(from, to)`
  // moves the card `from` to where `to` is.
  constructor({ ids, reorder }) {
    this.ids = ids;
    this.reorder = reorder;
    // While the button is down on a card: which card, where it was grabbed
    // and whether it has lifted yet.
    this.drag = null;
    // While a released card glides back: where from, and how far along.
    this.settle = null;
    this.settleToken = 0;
    // Where each card is drawn (window px), noted only during a drag.
    this.rects = new Map();
    // Where the panel and the held card are, for the overlay.
    this.root = null;
    this.size = null;
    this.pointerY = 0;
    // Set once a press has moved a card, so the click that ends it is none.
    this.moved = false;
  }

  // The card drawn above the others (lifted or settling), or null.
  held() {
    return this.drag?.lifted ? this.drag.id : (this.settle?.id ?? null);
  }

  // Every pointer move in the window, with positions against the panel.
  move(event, cx) {
    if (event.local_position) {
      this.root = {
        left: event.position.x - event.local_position.x,
        top: event.position.y - event.local_position.y,
      };
    }
    const drag = this.drag;
    if (drag === null) return;
    // A release outside the panel: the next move has no button down.
    if (event.pressed_button) drag.sawButton = true;
    else if (drag.sawButton) {
      this.release(cx);
      return;
    }
    this.pointerY = event.position.y;
    if (!drag.lifted) {
      if (Math.abs(event.position.y - drag.y0) < LIFT_PX || !this.root) return;
      drag.lifted = true;
      this.moved = true;
      cx.notify();
      return;
    }
    this.swapPast(drag, cx);
    cx.notify();
  }

  // Where a card is drawn, from any pointer event on it. Only while a card
  // is held, so the cards don't note every pointer move in the window.
  note(id, event) {
    if (this.drag === null && this.settle === null) return;
    if (!event.local_position) return;
    this.rects.set(id, {
      h: event.bounds?.height ?? 0,
      top: event.position.y - event.local_position.y,
    });
  }

  press(id, event, cx) {
    this.moved = false;
    this.settleToken += 1;
    this.settle = null;
    const local = event.local_position;
    if (!local) return;
    this.drag = {
      grab: local.y,
      id,
      lifted: false,
      sawButton: false,
      y0: event.position.y,
    };
    this.note(id, event);
    this.size = {
      h: event.bounds?.height ?? 0,
      left: event.position.x - local.x,
      w: event.bounds?.width ?? 0,
    };
    this.pointerY = event.position.y;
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
      for (let step = 1; step <= SETTLE_STEPS; step += 1) {
        await later.sleep(SETTLE_STEP_MS);
        if (token !== this.settleToken || this.settle === null) return;
        this.settle.p = step / SETTLE_STEPS;
        later.notify();
      }
      if (token === this.settleToken) {
        this.settle = null;
        this.rects.clear();
      }
      later.notify();
    });
  }

  // Whether the click that just ended is the end of a drag (and so no click).
  swallowClick() {
    const was = this.moved;
    this.moved = false;
    return was;
  }

  swapPast(drag, cx) {
    const ids = this.ids();
    const at = ids.indexOf(drag.id);
    if (at === -1) return;
    const middle = this.pointerY - drag.grab + (this.size?.h ?? 0) / 2;
    const next = this.rects.get(ids[at + 1]);
    const prev = this.rects.get(ids[at - 1]);
    if (next && middle > next.top + next.h / 2) {
      this.reorder(drag.id, ids[at + 1], cx);
    } else if (prev && middle < prev.top + prev.h / 2) {
      this.reorder(drag.id, ids[at - 1], cx);
    }
  }

  // Where the held card is drawn, in window px, or null: under the pointer
  // while lifted, then easing into its slot.
  top() {
    const id = this.held();
    const rect = id === null ? null : this.rects.get(id);
    if (!rect || !this.root || !this.size) return null;
    if (this.drag?.lifted) return this.pointerY - this.drag.grab;
    if (!this.settle) return rect.top;
    const ease = 1 - (1 - this.settle.p) ** 3;
    return this.settle.from + (rect.top - this.settle.from) * ease;
  }
}

// The ids in their new order after moving `from` to where `to` is, or null
// when either isn't there.
export const moved = (ids, from, to) => {
  const start = ids.indexOf(from);
  const end = ids.indexOf(to);
  if (from === to || start === -1 || end === -1) return null;
  const next = [...ids];
  next.splice(end, 0, ...next.splice(start, 1));
  return next;
};

// The order to save: the cards shown, in `shown` order, with every other card
// of the saved order (hidden, or not read now) kept behind the one it followed.
export const keepPlaces = (saved, shown) => {
  const order = [...shown];
  for (const [i, id] of saved.entries()) {
    if (order.includes(id)) continue;
    order.splice(i === 0 ? 0 : order.indexOf(saved[i - 1]) + 1, 0, id);
  }
  return order;
};

// The order to save after dragging `from` onto `to`, or null. `shown` is the
// order drawn and `last` the cards that only say what is wrong: they are drawn
// last for now, so their own places are kept, except for a dragged one's.
export const savedOrder = ({ from, last, saved, shown, to }) => {
  if (last.has(from) && last.has(to)) {
    return moved([...new Set([...saved, ...shown])], from, to);
  }
  const ids = moved(shown, from, to);
  return (
    ids &&
    keepPlaces(
      saved,
      ids.filter((id) => id === from || !last.has(id)),
    )
  );
};
