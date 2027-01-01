# Sandglass

A native right-side [Herdr](https://herdr.dev) panel that shows how much of each
coding-agent plan is left for Claude Code (and the Claude desktop app), Codex,
GitHub Copilot, Cursor, OpenCode Go and Antigravity. Every Claude Code and
Codex profile and every GitHub account gets its own card, and on Windows so
do the logins inside running WSL distributions.

![The panel in Herdr](preview.png)

The status-bar strip shows the same cards at a glance; a used-up one says when
it is back:

![The status-bar strip](preview-strip.png)

The gear in the panel's header opens the settings: which cards to hide, "Used-up
cards last", dimming the cards the focused terminal doesn't use, and weekly
numbers on the strip. Drag a card to reorder them.

## Install

Requires Herdr 0.1.18 or newer. Ask Herdr's agent to add
`herdr.dev/mods/Delemangi/sandglass`, or copy `mods/sandglass/` into
`~/.config/herdr-app/mods/` yourself. From a clone, with Node.js 24 or newer:

```sh
node scripts/install.js
herdr-app check "$HOME/.config/herdr-app/mods/sandglass"
```

The script then offers to bind `ctrl-shift-u` (`cmd-shift-u` on macOS,
`ctrl-alt-u` on Linux) to show and hide the panel, if that key is free;
`--keys` adds it without asking and `--no-keys` skips it; without a terminal to ask in, it skips it too. Editing `keys.json` stops Herdr from adding its own new
default shortcuts to it, which is why it asks.

Herdr docks a new mod only on a personal layout. On its own layouts (such as
the default "Herdr" layout), open the palette (`ctrl-shift-p`), run
"Sandglass" and click **Add to a copy**: the panel switches to a personal
copy of the layout with Sandglass on the right.

To update, pull and run the script again; it replaces the installed files
and removes ones the mod no longer ships. Herdr picks up the new files; if the
panel still shows the old version, reopen it or restart Herdr.

The script honors `$HERDR_APP_HOME`. Run in WSL, it installs into the
folder of Herdr on Windows when that works in the distribution (its WSL mode),
or when no Linux Herdr is used there. To dock the panel as a right rail, see
[the mod's README](mods/sandglass/README.md#install), which also covers where
each number comes from, platform support and caveats.

## What it touches

- **Reads** the logins the CLIs already store (credential files, the macOS
  Keychain, Windows Credential Manager or the user's encrypted Cursor CLI
  login, Linux Secret Service).
- **Calls** each provider's own usage endpoint with that login, and for
  Antigravity and Cursor the same provider's plan lookup.
- **Reads** the public status pages of Anthropic, OpenAI, GitHub and Cursor
  (`status.x.ai`),
  each only while its provider has a card, without a login.
- **Runs** `agy`, `gh`, `node`, and when needed PowerShell and `wsl.exe`
  (Windows), `security` (macOS) or `secret-tool` (Linux). `claude` runs only
  when you click a card's **Refresh** link, a card's agent only when you
  ctrl-click it, and the system's browser opener when you click a card.

Tokens are never written, rendered, logged or refreshed by the mod, and go
only to the provider they belong to.

## Development

```sh
npm ci
npm run validate  # syntax check, ESLint (eslint-config-imperium), Prettier on Markdown, tests
npm run format    # ESLint --fix and Prettier on Markdown
npm test          # the tests only
```

- `mods/sandglass/`: the mod, as installed. No runtime dependencies.
- `test/`: Node tests for the parsers, state and collectors, and for the panel
  and strip as drawn, with a stand-in for Herdr (`screen/`).
- `scripts/`: the syntax check (`check.js`), the installer (`install.js`)
  and its `keys.json` merge (`keys.js`).
- `RECIPE.md`: the brief Herdr's agent builds the mod from.
- `keys.json`: `ctrl-shift-u` toggles the panel; `keys.linux.json`:
  `ctrl-alt-u` does on Linux. Herdr's agent merges the one for the system into
  the user's keys.
- `AGENTS.md`: runtime limits and rules for coding agents.

CI runs ESLint and the tests through the shared
[workflows](https://github.com/Delemangi/.github/tree/main/.github/workflows),
plus the tests on macOS and Windows with the latest Node LTS, on Linux, macOS
and Windows with Node 24, and a load check in Herdr itself on all three.

## License

This project is licensed under the terms of the MIT license.
