// Stands in for the `herdr` module: it answers from `herdr`, which a test
// fills in, and notes the commands and programs the mod runs.
export const herdr = {};

export const reset = () => {
  Object.assign(herdr, {
    agents: [],
    // While true, a copy only draws: it reads no usage.
    checking: true,
    closed: [],
    execs: [],
    files: {},
    focused: null,
    layout: { children: [], type: 'row' },
    opened: [],
    pages: {},
    platform: 'linux',
    ran: [],
    shared: {},
    spaces: [],
    terminals: [],
    waiting: [],
    wsl: null,
    zoom: 1,
  });
};
reset();

export const appHome = () => '/app';
export const checking = () => herdr.checking;
export const closeOverlay = (id) => {
  herdr.closed.push(id);
};
export const exec = (command, args) => {
  herdr.execs.push([command, ...args]);
  return Promise.reject(new Error('not installed'));
};
export const focused = () => herdr.focused;
export const home = () => '/home/me';
export const knownAgents = () => Promise.resolve(herdr.agents);
export const layout = () => herdr.layout;
export const layouts = () => [];
// Answered by a test, through `waiting`.
export const nextCommand = () =>
  new Promise((resolve) => {
    herdr.waiting.push(resolve);
  });
export const openOverlay = (given) => {
  herdr.opened.push(given);
  return `overlay-${herdr.opened.length}`;
};
export const props = () => null;
export const readTextFile = (file) =>
  Promise.resolve(herdr.files[file] ?? null);
export const run = (name, args) => {
  herdr.ran.push([name, args]);
};
export const settings = () => ({
  zoom: herdr.zoom,
  ...(herdr.wsl && { wsl: herdr.wsl }),
});
export const shared = (key) => herdr.shared[key];
export const setShared = (key, value) => {
  herdr.shared[key] = value;
};
export const spaces = () => herdr.spaces;
export const terminals = () => herdr.terminals;
// Every color is its own name.
export const theme = () =>
  new Proxy({}, { get: (_target, name) => `#${String(name)}` });
export const window = () => ({ platform: herdr.platform, visible: true });
