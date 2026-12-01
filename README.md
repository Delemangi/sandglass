# Sandglass

A native right-side [Herdr](https://herdr.dev) panel that shows how much of each
coding-agent plan is left for Claude Code, Codex, GitHub Copilot, Cursor,
OpenCode Go and Antigravity.

![The panel in Herdr](preview.png)

## Install

Requires Herdr 0.1.18 or newer. Ask Herdr's agent to add
`herdr.dev/mods/Delemangi/sandglass`, or copy `mods/sandglass/` into
`~/.config/herdr-app/mods/` yourself. From a clone, with Node.js 24 or newer:

```sh
node scripts/install.js
herdr-app check "$HOME/.config/herdr-app/mods/sandglass"
```

To update, pull and run the script again; it replaces the installed files
and removes ones the mod no longer ships. Herdr picks up the new files; if the
panel still shows the old version, reopen it or restart Herdr.

The script honors `$HERDR_APP_HOME`. To dock the panel as a right rail, see
[the mod's README](mods/sandglass/README.md#install), which also covers where
each number comes from, platform support and caveats.

## What it touches

- **Reads** the logins the CLIs already store (credential files, the macOS
  Keychain, Windows Credential Manager or the user's encrypted Cursor CLI
  login, Linux Secret Service).
- **Calls** each provider's own usage endpoint with that login, and for
  Antigravity and Cursor the same provider's plan lookup.
- **Runs** `agy`, `gh`, `node`, and when needed PowerShell (Windows),
  `security` (macOS) or `secret-tool` (Linux).

Tokens are never written, rendered, logged or refreshed by the mod, and go
only to the provider they belong to.

## Development

```sh
npm ci
npm run validate  # syntax check, ESLint (eslint-config-imperium), tests
npm run format    # ESLint with --fix
```

- `mods/sandglass/`: the mod, as installed. No runtime dependencies.
- `test/`: Node tests for the parsers, state and collectors.
- `scripts/`: the syntax check and the installer.
- `RECIPE.md`: the brief Herdr's agent builds the mod from.
- `keys.json`: `ctrl-shift-u` toggles the panel; Herdr's agent merges it into
  the user's keys.
- `AGENTS.md`: runtime limits and rules for coding agents.

CI runs ESLint and the tests through the shared
[workflows](https://github.com/Delemangi/.github/tree/main/.github/workflows),
plus the tests on macOS and Windows with the latest Node LTS, on Linux, macOS
and Windows with Node 24, and a load check in Herdr itself.

## License

This project is licensed under the terms of the MIT license.
