# Agent notes

Sandglass is one Herdr mod, `mods/sandglass/`. Read `RECIPE.md` for its
behavior and `mods/sandglass/README.md` for provider details.

## Runtimes

- `main.js` and every module it imports (`actions.js`, `cards.js`,
  `widgets.js`, `state.js`, `strip.js`, `providers/`, `context.js`,
  `parse/`, `format.js`, `desktop-login.js`, `layout.js`, `wsl.js`, `launch.js`, `focus.js`,
  `names.js`, `options.js`, `outages.js`, `drag.js`, `prefs.js`, `reader.js`, `renewals.js`, `settings-page.js`, `sha256.js`) run
  in Herdr's QuickJS runtime,
  not Node. There is no `Temporal`, `Intl`,
  `AbortSignal`, `structuredClone` or `node:*` module there. `toSorted`,
  `replaceAll`, `Object.groupBy`, `fetch` and `localStorage` are available.
- `herdr`, `gpui-kit` and `gpui-base` are provided by Herdr at runtime. The
  authoritative API is the `herdr.d.ts` shipped with the installed app.
- `opencode-usage.js`, `antigravity-tier.js` (with `go-keyring.js`), `keyring.js`,
  `claude-desktop-usage.js` (with `desktop-login.js`),
  `claude-document.js`, `find-profiles.js`,
  `find-wsl.js` and `run-hidden.js` run under Node 24+;
  `antigravity-tier.ps1`, `copilot-usage.ps1`, `cursor-usage.ps1` and
  `with-env.ps1` run
  under Windows
  PowerShell 5.1.
- `mods/sandglass/package.json` marks the helpers as ES modules once the
  mod is copied out of this repo; keep it.
- The mod must be installed as `mods/sandglass`: helper and icon paths are
  built from that name.

## Rules

- Never persist, render, log or refresh a token. Tokens go only to the
  provider's own usage endpoint; helpers print only usage or tier data.
- A login is renewed only by its own CLI, on the person's click (Claude's
  Refresh link runs `claude -p` once); never in the background.
- Do not poll Claude's usage endpoint harder; keep the 429 cooldown.
- Never start a stopped WSL distribution: read only the ones `find-wsl.js`
  lists as running.
- Keep `parse/`, `state.js`, `strip.js`, `format.js`, `context.js`,
  `providers/`, `layout.js`, `wsl.js`, `launch.js`, `focus.js`, `options.js`,
  `outages.js`, `drag.js`, `reader.js`, `renewals.js` and `sha256.js` free of Herdr imports so the Node tests in
  `test/` can load them. Machine access goes through the `host` object passed
  to `createCollectors`.

## Checks

```sh
npm run validate                # syntax check, ESLint, Prettier on Markdown, tests
herdr-app check mods/sandglass  # loads the mod in Herdr
```

`test/screen.test.js` draws the real view with a stand-in for Herdr
(`test/screen/`) and clicks through it: add a test there for a bug in what the
panel or the strip shows or does. Neither it nor `herdr-app check` renders the
view, so also verify UI changes in Herdr.

## Adding a provider

Add `mods/sandglass/providers/<name>.js` exporting `provider` (id, name, icon,
the Herdr `programs.json` key as `program`, and `usageUrl` if it has a usage
page) and `collect(ctx)`, which returns a report, an `unavailable` notice, or
null for no card (or an array of them, one per account). Turn its reply into
windows in `mods/sandglass/parse/<name>.js`. Set `tint: true`
when its icon should take the theme's text color. Then list it in
`providers/index.js` (in `SLOW`, and in `SLOW_PROVIDERS` in `state.js`, if
it is asked only every 10 minutes), add its name to the palette words in
`mod.json`, the provider lists in both READMEs and `RECIPE.md`, and add
tests.
