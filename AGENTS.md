# Agent notes

Sandglass is one Herdr mod, `mods/agent-usage/`. Read `RECIPE.md` for its
behavior and `mods/agent-usage/README.md` for provider details.

## Runtimes

- `main.js` and every module it imports (`state.js`, `providers.js`,
  `context.js`, `parse.js`, `format.js`) run in Herdr's QuickJS runtime, not
  Node. There is no `Temporal`, `Intl`, `AbortSignal`, `structuredClone` or
  `node:*` module there. `toSorted`, `replaceAll`, `Object.groupBy`, `fetch`
  and `localStorage` are available.
- `herdr`, `gpui-kit` and `gpui-base` are provided by Herdr at runtime. The
  authoritative API is the `herdr.d.ts` shipped with the installed app.
- `opencode-usage.mjs` and `antigravity-tier.mjs` run under Node 24+;
  `antigravity-tier.ps1` runs under Windows PowerShell 5.1.
- The mod must be installed as `mods/agent-usage`: helper and icon paths are
  built from that name.

## Rules

- Never persist, render, log or refresh a token. Tokens go only to the
  provider's own usage endpoint; helpers print only usage or tier data.
- Do not poll Claude's usage endpoint harder; keep the 429 cooldown.
- Keep `parse.js`, `state.js`, `format.js`, `context.js` and `providers.js`
  free of Herdr imports so the Node tests can load them. Machine access goes
  through the `host` object passed to `createCollectors`.

## Checks

```sh
npm run validate                    # syntax check, ESLint, tests
herdr-app check mods/agent-usage    # loads the mod in Herdr
```

`herdr-app check` does not render the view, so verify UI changes in Herdr.
