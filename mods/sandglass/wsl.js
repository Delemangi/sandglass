// WSL: logins inside a running WSL distribution, read from Windows. A
// distribution's files are reached as `//wsl.localhost/<distro>/...`, and its
// programs run through `wsl.exe`. Sandglass never starts a stopped
// distribution: only the running ones (find-wsl.js lists them) are read.
// Free of Herdr imports, so the Node tests can load it.

const WSL_PATH =
  /^[/\\]{2}wsl(?:\.localhost|\$)[/\\](?<distro>[^/\\]+)(?<rest>(?:[/\\].*)?)$/iu;
const DRIVE_PATH = /^(?<drive>[a-z]):(?<rest>[/\\].*)?$/iu;
const NOT_ID_CHARACTERS = /[^\da-z]+/u;
const BACKSLASH = /\\/gu;

// `{ distro, path }` for a path inside a distribution, else null.
export const parseWslPath = (value = '') => {
  const match = WSL_PATH.exec(String(value));
  if (!match) return null;
  const rest = match.groups.rest.replaceAll(BACKSLASH, '/');
  return { distro: match.groups.distro, path: rest || '/' };
};

const isWslPath = (value) => parseWslPath(value) !== null;

// The distribution's own path for a Windows-side one: its own files lose the
// `//wsl.localhost/<distro>` prefix and drives become `/mnt/<drive>`. Other
// text (arguments that are no paths) is kept.
export const toLinuxPath = (value, distro) => {
  const text = String(value);
  const inside = parseWslPath(text);
  if (inside) {
    return inside.distro.toLowerCase() === distro.toLowerCase()
      ? inside.path
      : text;
  }
  const drive = DRIVE_PATH.exec(text);
  if (!drive) return text;
  const rest = (drive.groups.rest ?? '/').replaceAll(BACKSLASH, '/');
  return `/mnt/${drive.groups.drive.toLowerCase()}${rest}`;
};

// The other way: a distribution's path as Windows sees it.
const MOUNTED_PATH = /^\/mnt\/(?<drive>[a-z])(?<rest>\/.*)?$/u;
export const toWindowsPath = (value, distro) => {
  const text = String(value);
  const mounted = MOUNTED_PATH.exec(text);
  if (mounted) {
    return `${mounted.groups.drive.toUpperCase()}:${mounted.groups.rest ?? '/'}`;
  }
  return text.startsWith('/') && !text.startsWith('//')
    ? `//wsl.localhost/${distro}${text}`
    : text;
};

// "Ubuntu-24.04" → "ubuntu-24-04", for card ids.
export const distroSlug = (distro) => {
  const words = String(distro)
    .toLowerCase()
    .split(NOT_ID_CHARACTERS)
    .filter(Boolean);
  return words.length > 0 ? words.join('-') : 'wsl';
};

// Runs "$0" with the rest as its arguments, with the PATH of the person's
// login (`~/.profile`, loaded quietly so nothing it prints reaches the
// program's output), but never a Windows program: WSL appends the Windows
// PATH, where a `claude` or `node` would run the Windows copy. A program
// that isn't found exits 127 with NOT_FOUND on stderr.
export const NOT_FOUND = 'sandglass: not found';
const WSL_SCRIPT = [
  '[ -f "$HOME/.profile" ] && . "$HOME/.profile" >/dev/null 2>&1',
  'PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:$PATH"',
  '[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1',
  String.raw`PATH=$(printf %s "$PATH" | tr : '\n' | grep -v '^/mnt/' | paste -sd: -)`,
  'export PATH',
  'p=$(command -v "$0" 2>/dev/null)',
  `[ -n "$p" ] || { echo '${NOT_FOUND}' >&2; exit 127; }`,
  'exec "$p" "$@"',
].join('; ');

// `bash`'s arguments to run `argv` so, where Herdr itself works in the
// distribution.
export const linuxOnlyArgs = (argv) => ['-c', WSL_SCRIPT, ...argv];

const ASSIGNMENT = /^(?<name>[A-Z_][\dA-Z_]*)=(?<value>.*)$/su;

// An argument for a program in the distribution: a path, or a `NAME=path`
// for `env`, in the distribution's own form.
const linuxArg = (arg, distro) => {
  const assignment = ASSIGNMENT.exec(String(arg));
  if (!assignment) return toLinuxPath(arg, distro);
  const { name, value } = assignment.groups;
  return `${name}=${toLinuxPath(value, distro)}`;
};

// wsl.exe's arguments to run `argv` (a program and its arguments) in
// `distro`, from `cwd` (a Windows or WSL path; the home folder when there is
// none), as `user` or, without one, the distribution's default user.
export const wslArgs = (
  distro,
  [command, ...args],
  { cwd = null, user = null } = {},
) => [
  '-d',
  distro,
  ...(user ? ['-u', user] : []),
  '--cd',
  cwd ? toLinuxPath(cwd, distro) : '~',
  '--exec',
  'bash',
  '-c',
  WSL_SCRIPT,
  toLinuxPath(command, distro),
  ...args.map((arg) => linuxArg(arg, distro)),
];

// For find-wsl.js: each user's name by home folder, from an /etc/passwd. The
// first one counts, as Fedora's "operator" also has /root.
export const usersByHome = (passwd) =>
  new Map(
    passwd
      .split('\n')
      .map((line) => line.trim().split(':'))
      .toReversed()
      .map((fields) => [fields[5], fields[0]]),
  );

// What find-wsl.js printed: each running distribution's user homes.
export const parseWslHomes = (reply) =>
  (Array.isArray(reply?.homes) ? reply.homes : []).filter(
    (entry) =>
      typeof entry?.distro === 'string' &&
      entry.distro !== '' &&
      isWslPath(entry?.home),
  );

// Where each home's cards come from, for its card ids and account row:
// `key` is the distribution (plus the user when it has several homes), and
// `where` says "WSL", or which distribution when several are read. Root's home
// is no reason to rename the others' cards.
const isRoot = (home) => parseWslPath(home)?.path === '/root';
export const wslPlaces = (homes) => {
  const distros = new Set(homes.map((h) => h.distro.toLowerCase()));
  return homes.map((entry) => {
    const user = entry.home.split('/').findLast(Boolean) ?? '';
    const others = homes.filter(
      (h) =>
        h !== entry && h.distro.toLowerCase() === entry.distro.toLowerCase(),
    );
    const shared = others.some((h) => !isRoot(h.home));
    const key = distroSlug(shared ? `${entry.distro}-${user}` : entry.distro);
    const where = distros.size > 1 ? `WSL ${entry.distro}` : 'WSL';
    return { ...entry, key, where };
  });
};

// The id of a card read inside a distribution.
export const wslCardId = (id, key) => `${id}-wsl-${key}`;

// A card read inside a distribution, renamed so it can sit beside the
// Windows one: its id gets `-wsl-<key>`, its account row says where it is,
// and a renewable login says where to renew it.
export const wslCard = (card, { distro, key, user = null, where }) => ({
  ...card,
  account: card.account ? `${where} · ${card.account}` : where,
  id: wslCardId(card.id, key),
  wsl: distro,
  // Whose home it is, so ctrl-click starts the agent as them.
  wslUser: user,
  ...(card.renew && { renew: { ...card.renew, wsl: key } }),
});

const readings = (card) =>
  JSON.stringify(
    (card.windows ?? []).map((w) => [w.label, w.remaining, w.resetsAt]),
  );

// Who a card's account row names: its last part ("Default · a@x.com" →
// "a@x.com"), or null.
const person = (card) =>
  String(card.account ?? '')
    .split(' · ')
    .at(-1)
    .trim()
    .toLowerCase() || null;

// Whether a WSL card shows the account the Claude desktop app is signed in to,
// as a Windows profile's card would (claude.js). Its own key has no team.
export const showsAccount = (cards, accountUuid) =>
  Boolean(accountUuid) &&
  cards.some((card) =>
    String(card.accountKey ?? '').startsWith(`${accountUuid}/`),
  );

// The same login read on Windows and in WSL shows once: a WSL card is
// dropped when a Windows card of its program has the same readings and
// names the same person (or either names none). A login whose token was
// already used is not even asked (ctx.claim); this catches the rest, such
// as OpenCode Go's.
// A card without limits (Copilot's "2111 AI credits used") needs the same name
// and note.
const saysTheSame = (a, b) =>
  Boolean(a.note) && a.note === b.note && person(a) && person(a) === person(b);

export const isDuplicate = (wslOne, windowsCards) =>
  windowsCards.some(
    (card) =>
      card.program === wslOne.program &&
      readings(card) === readings(wslOne) &&
      ((wslOne.windows ?? []).length > 0
        ? !person(card) || !person(wslOne) || person(card) === person(wslOne)
        : saysTheSame(card, wslOne)),
  );
