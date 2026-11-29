# Sandglass

Agent usage for [Herdr](https://herdr.dev): a native right-side panel that shows
how much of each coding-agent plan is left. Cards are ordered by provider, with
icon tiles, plan badges, a tightest-limit chip, a pace-marked remaining bar,
reset countdowns, and a pinned status footer.

![The panel in Herdr](preview.png)

## Install

Copy `mods/agent-usage/` into `~/.config/herdr-app/mods/agent-usage/` and check it:

```sh
herdr-app check "$HOME/.config/herdr-app/mods/agent-usage"
```

Add this block to the `work-body` row of a personal layout, after the existing
`panel` block:

```json
{
  "id": "usage",
  "type": "block",
  "size": { "px": 300 },
  "min": 250,
  "max": 420,
  "background": "chrome",
  "radius": 10,
  "border": { "width": 1, "color": "border" },
  "content": { "mod": "agent-usage" }
}
```

The mod can also be opened from the command palette ("Agent usage"), as a
dialog, or with `pane.split { "direction": "right", "mod": "agent-usage" }`.
It switches to a compact icon-and-percentage list below 260 px.

Built against Herdr 0.1.18. It uses the current mod API (`window`, `fetch`,
`exec`, `readTextFile`); older Herdr versions may need adaptation.

## Providers

| Provider | Remaining source |
|---|---|
| Claude Code | OAuth usage endpoint; cached `.claude.json` fallback when the token has expired |
| Codex | ChatGPT `wham/usage` endpoint; reset credits and extra limits included |
| GitHub Copilot | `copilot_internal/user` preview quota; unlimited chat/completions hidden |
| Cursor | `GetCurrentPeriodUsage`; included requests plus Auto/API windows |
| OpenCode Go | OpenCode's stored SQLite credential + `zen/go/v1/usage`; rolling/weekly/monthly |
| Antigravity | `agy -p /usage --output-format json`; Gemini and Claude/GPT groups |

Providers with no local login are left out; one whose login has expired stays
visible with a sign-in message. Antigravity's plan badge (Free/Pro/Ultra) is
read from its local login: Windows Credential Manager, macOS Keychain, or the
Linux Secret Service/token file. The non-Windows tier helper needs Node.js.

The mod never refreshes, rewrites, renders or logs a token. It keeps the last
good reading and marks it stale rather than showing zero after a network
failure. A provider that answers `429` pauses for five minutes; manual refresh
bypasses the pause.

See [`mods/agent-usage/README.md`](mods/agent-usage/README.md) for provider paths, refresh
behavior and caveats.

## Platform notes

- **Windows**: all providers; Antigravity tier via Credential Manager and the
  bundled PowerShell helper.
- **macOS**: Claude via Keychain; Antigravity tier via Keychain and the bundled
  Node helper; Copilot and Cursor use their Application Support files.
- **Linux**: Claude from its credentials file; Antigravity tier via Secret
  Service or its token file and the Node helper.
- `agy`, `node` and `gh` are looked up on `PATH` with common install-path
  fallbacks. OpenCode Go and the non-Windows Antigravity tier need Node.js.
- CI runs the Node tests on Ubuntu, macOS and Windows; provider login flows
  are OS-specific and are not live-tested in CI.
- Only this computer's default CLI config directories are read; remote spaces
  and custom `CLAUDE_CONFIG_DIR`/`CODEX_HOME` profiles are not included yet.

## Development

Requires Node.js 24 or 26 for the tests and helpers. The mod itself has no
runtime dependencies; `main.js` runs in Herdr's QuickJS runtime.

```sh
npm run check   # syntax-check the mod and helper
npm test        # parser and formatter tests
npm run validate
```

CI calls the shared [`test-build.yaml`](https://github.com/Delemangi/.github/blob/main/.github/workflows/test-build.yaml)
workflow on Ubuntu and a small macOS/Windows matrix for the same checks.
Commits follow [Conventional Commits](https://www.conventionalcommits.org/) and
are checked by the `commit-msg` hook.

Layout:

- `mods/agent-usage/` — the mod (`main.js`, `providers.js`, `parse.js`, `format.js`,
  `opencode-usage.mjs`, `antigravity-tier.ps1`, `antigravity-tier.mjs`,
  `mod.json`, assets and tests).
- `RECIPE.md` — build brief and behavior notes for sharing the mod.
- `preview.png` — repository preview.
- `.github/` — tests and Dependabot automation.

## License

This project is licensed under the terms of the MIT license.
