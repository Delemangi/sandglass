// The choices the settings page keeps (prefs.js stores them in Herdr's
// shared values), and how they meet the layout's props: a value the props
// set wins, and the page shows it as set in the layout. Free of Herdr
// imports, so the Node tests can load it.

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const textList = (value) => (Array.isArray(value) ? value.filter(isText) : []);

// The longest name a card can be given.
const NAME_MAX = 40;
const cutName = (name) => [...name.trim()].slice(0, NAME_MAX).join('').trim();

export const normalizePrefs = (value) => ({
  focus: value?.focus === true,
  // The cards hidden here, by card id or program, with their names so a
  // hidden card can still be shown by name.
  hide: [...new Set(textList(value?.hide))],
  // The person's own names for cards, by card id.
  labels: Object.fromEntries(
    Object.entries(value?.labels ?? {})
      .filter(([, name]) => isText(name))
      .map(([id, name]) => [id, cutName(name)]),
  ),
  names: Object.fromEntries(
    Object.entries(value?.names ?? {}).filter(([, name]) => isText(name)),
  ),
  order: textList(value?.order),
  show: value?.show === 'weekly' ? 'weekly' : 'lowest',
  // Used-up cards go after the usable ones.
  sinkSpent: value?.sinkSpent === true,
  toggledAt: Number.isFinite(value?.toggledAt) ? value.toggledAt : 0,
  wsl: value?.wsl !== false,
});

// The props the collectors read (readSettings in context.js), with the
// page's choices where the props are silent: its hidden cards join the
// props' ones, and its WSL switch counts unless the props set `wsl`.
export const applyPrefs = (props, prefs) => ({
  ...props,
  hide: [...new Set([...textList(props?.hide), ...prefs.hide])],
  wsl: typeof props?.wsl === 'boolean' ? props.wsl : prefs.wsl,
});

// Whether the props fix a switch, so the page can't change it.
export const isFixed = (props, key) => typeof props?.[key] === 'boolean';

// The status-bar strip's numbers: its own `show` prop, else the page's.
export const stripShow = (shown, prefs) =>
  shown === 'weekly' || shown === 'lowest' ? shown : prefs.show;

// A card under the person's own name for it, which takes the account's place
// (`realAccount` keeps that); one named in the props keeps that name.
export const withOwnName = (card, { labels }) => {
  const ownName = card.labelled ? null : labels[card.id];
  return ownName
    ? { ...card, account: ownName, ownName, realAccount: card.account ?? null }
    : card;
};

// The prefs after naming a card; an empty name gives it its own one back.
export const renameCard = (prefs, id, name) => ({
  labels: { ...prefs.labels, [id]: name },
});

const cardName = (card) =>
  card.account ? `${card.name} · ${card.account}` : card.name;

const byName = (a, b) => {
  if (a.name < b.name) return -1;
  return a.name > b.name ? 1 : 0;
};

// The first login's card has its provider's own id ("claude"), which hides
// every card of that provider; with this it is hidden alone ("claude:main").
const ALONE = ':main';

// Names one card for isCardHidden, and no other.
export const onlyCard = (id) => `${id}${ALONE}`;

// Whether `hide` names a card: its id, its program, or it alone.
export const isCardHidden = (card, hide) => {
  const hidden = new Set(hide);
  return [card.id, card.program, onlyCard(card.id)].some((id) =>
    hidden.has(id),
  );
};

// What the page offers to hide: each provider (all its cards), then each
// card that is not a provider's only one, then the cards hidden here that
// no longer show. `locked` ones are hidden by the props.
export const hideChoices = ({ cards = [], kinds = [], prefs, props }) => {
  const fixed = new Set(textList(props?.hide));
  const chosen = new Set(prefs.hide);
  const list = [];
  const add = (id, label) => {
    if (list.some((entry) => entry.id === id)) return;
    list.push({
      hidden: fixed.has(id) || chosen.has(id),
      id,
      label,
      locked: fixed.has(id),
    });
  };
  for (const kind of kinds.toSorted(byName)) add(kind.program, kind.name);
  const programs = new Set(kinds.flatMap((kind) => [kind.id, kind.program]));
  for (const card of cards) {
    if (!programs.has(card.id)) add(card.id, cardName(card));
    else if (
      cards.some((c) => c.program === card.program && c.id !== card.id)
    ) {
      add(
        `${card.id}${ALONE}`,
        card.account ? cardName(card) : `${card.name} · main`,
      );
    }
  }
  for (const id of chosen) add(id, prefs.names[id] ?? id);
  return list;
};

// The prefs after a click on a choice: hides it, or shows it again.
export const toggleHidden = (prefs, { id, label }) => {
  const hidden = prefs.hide.includes(id);
  const names = { ...prefs.names };
  if (hidden) delete names[id];
  else names[id] = label;
  return {
    hide: hidden
      ? prefs.hide.filter((entry) => entry !== id)
      : [...prefs.hide, id],
    names,
  };
};
