// Shared by the provider tests.
export const HOME = String.raw`C:\Users\me`;
export const NOW = Date.parse('2026-11-29T20:00:00Z');

export const RATE_LIMITED = /Rate limited/u;

export const json = (status, body) => ({
  json: () => Promise.resolve(body),
  ok: status >= 200 && status < 300,
  status,
});

// A fake machine: files by path under the home folder, fetch replies by URL
// (a function or a list consumed in order), and exec replies by command.
export const fakeHost = ({
  agents,
  commands = {},
  files = {},
  guest = null,
  platform = 'windows',
  replies = {},
} = {}) => {
  const calls = { exec: [], fetch: [] };
  let clock = NOW;
  return {
    advance: (ms) => {
      clock += ms;
    },
    appHome: () => '/app',
    calls,
    exec: (command, args) => {
      calls.exec.push([command, ...args]);
      const entry = commands[command];
      const reply = typeof entry === 'function' ? entry(args) : entry;
      return reply
        ? Promise.resolve(reply)
        : Promise.reject(new Error('not installed'));
    },
    fetch: (url, options) => {
      calls.fetch.push({ options, url });
      const reply = replies[url];
      if (!reply) return Promise.reject(new Error('offline'));
      return Promise.resolve(Array.isArray(reply) ? reply.shift() : reply);
    },
    guest: () => guest,
    home: () => HOME,
    knownAgents: agents && (() => agents),
    now: () => clock,
    platform: () => platform,
    readTextFile: (file) => {
      const value = files[file.replace('C:/Users/me/', '')];
      if (value === undefined) return Promise.resolve(null);
      return Promise.resolve(
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    },
  };
};
