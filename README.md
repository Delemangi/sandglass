# Sandglass

Agent usage for [Herdr](https://herdr.dev): a native right-side panel that shows
how much of each coding-agent plan is left for Claude Code, Codex, GitHub
Copilot, Cursor, OpenCode Go and Antigravity.

![The panel in Herdr](preview.png)

## Install

With Node.js 24 or 26:

```sh
npm ci
npm run install:mod
herdr-app check "$HOME/.config/herdr-app/mods/agent-usage"
```

`install:mod` copies `mods/agent-usage/` into `$HERDR_APP_HOME/mods/` (default
`~/.config/herdr-app/mods/`). Copying the folder by hand works too. To dock it as
a right rail, see [the mod's README](mods/agent-usage/README.md#install), which
also covers where each number comes from, platform support and caveats.

## Development

The mod has no runtime dependencies; `main.js` runs in Herdr's QuickJS runtime,
and the helper scripts (`*.mjs`, `*.ps1`) run as separate processes.

```sh
npm run check     # syntax-check the mod's scripts
npm run lint      # ESLint (eslint-config-imperium)
npm run format    # ESLint with --fix
npm test          # parser, state and collector tests
npm run validate  # all of the above
```

CI runs tests and ESLint through the shared
[workflows](https://github.com/Delemangi/.github/tree/main/.github/workflows),
plus a macOS/Windows test matrix. Commits follow
[Conventional Commits](https://www.conventionalcommits.org/), checked by the
`commit-msg` hook and on pull requests.

Layout:

- `mods/agent-usage/`: the mod. `main.js` (view and polling), `state.js`
  (merging and staleness), `providers.js` (one collector per CLI),
  `context.js` (machine access, cooldowns), `parse.js` (response parsers),
  `format.js` (time labels), helper scripts, `mod.json`, tests.
- `scripts/`: `check.js` and `install.js`.
- `RECIPE.md`: build brief and behavior notes for sharing the mod.
- `AGENTS.md`: constraints for coding agents working in this repo.

## License

This project is licensed under the terms of the MIT license.
