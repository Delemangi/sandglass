# Sandglass

A native right-side Herdr panel with the remaining plan usage of Claude Code,
Codex, GitHub Copilot, Cursor, OpenCode Go and Antigravity. Each provider gets
an alphabetically ordered card with an icon tile, plan badge, tightest-limit
chip, pace-marked remaining bars and reset countdowns.

![Sandglass](preview.png)

## What you see

- A 42 px header: “Usage”, the last-refresh label or “N stale”, a refresh
  button, and a hide button (a close button when open as a dialog).
- When the shown layout has no Sandglass block (the dialog on Herdr's own
  layouts), a notice with **Add to a copy** (shipped layouts: `layout.clone`
  to `<name>-sandglass`, then add the block) or **Add to layout**.
- A status-bar strip (a `sandglass-button` block with `props: {button: true}`
  beside `workspace-status`, sharing a new row): one chip per card, its icon
  and lowest limit left (or lowest of a week or longer, with
  `show: "weekly"`, leaving out a model's own weekly limit beside the
  account's), colored by level; a short name when the provider has
  several cards (`chipLabel`), and an amber dot when a limit runs out before
  its reset at its pace (`runsOutIn`); hover names the limit the number comes
  from (`chipWindow`) and lists every limit and reset. A card that only says
  what is wrong (an expired login) shows an amber "!" with its message on
  hover (one that can only be waited for, a rate limit, gets no chip), and a reading over 20 minutes old is dimmed (`chipFor`). It reads
  the cards the panel publishes with `setShared('sandglass.strip')` and polls nothing itself. It resizes its
  block to fit (`layout.resize`, at most 40% of the window or 560 px,
  `stripMaxPx`), dropping the healthiest chips first, but not the best usable
  one of a provider with a used-up account while others can go. Clicking toggles the panel, or opens the dialog when the layout
  has none. "Add Sandglass status bar" in the palette
  (`sandglass.add-button`) adds it, as does **Add to layout**.
- Under a card's limits, one muted-label line per thing the account can still
  use once a limit runs out, only when it has some (`extras`): Codex credits
  and usage resets, Claude extra usage, Cursor on-demand spending, Copilot
  AI credits or premium requests billed beyond the plan, Antigravity Google AI credits.
  Cursor's included usage at API prices ("Spent $0.29") is one
  too, first. Copilot's credits or requests left sit under its bar.
- A scrollable stack of cards, sorted by provider name, then account:
  Antigravity, Claude, Codex, Copilot, Cursor, OpenCode Go. Cards with only a
  problem to report (a login to refresh) come last.
- Each card header: a 24 px rounded icon tile, provider name, uppercase plan
  badge (the plan's name: Free, Plus, Pro, Pro Lite, Max, Max 20x, Team or
  Team Premium for a premium seat, Individual, Business, Enterprise; Free,
  Standard, Pro or Ultra for Antigravity; none for OpenCode Go, whose API
  does not report Go vs Go Plus), and a tightest-limit chip. A dim second row names the account: the
  Claude team (and the person, when several seats share it) or email, the
  Codex email (with its folder when there are several logins), the GitHub
  username, the Cursor CLI's email. A card without a reading shows its problem
  as one amber line there. Every limit gets its own row. The chip is green
  above 45%, amber to 20%, and red-outlined at 20% or below. A card that can't
  be used until a limit resets (`isSpent`) has a faint red wash, also in the
  compact list. During a refresh,
  a spinner shows on each card whose provider is still being read; a card
  updates as soon as its own provider answers.
- Each limit row: short label, 5 px bar, pace tick, `N% left`, and a reset
  countdown. Hovering the bar or percentage shows the absolute reset time and
  how much of the window has elapsed.
- While a provider's public status page reports a problem with what its agent
  uses (`outages.js`), one amber line on its first card, which opens the page,
  and an amber dot in the corner of its first chip's icon (and of its icon in the
  compact list). Read every 5 minutes, without a login.
- A pinned 26 px footer: status dot and “Local logins · refresh 5m”.
- Below 260 px the cards collapse to one row each: icon tile, provider name,
  the dim account and the tightest percentage chip.

## How it behaves

- Polls every 5 minutes while the window is visible (checked every 10
  seconds, so an overdue poll runs soon after it returns; the panel and its
  dialog share one reading, `reader.js`); Antigravity’s CLI runs
  every 10 minutes and its tier and credits lookup every 30 minutes; Cursor's
  plan lookup runs every 6 hours.
- Cursor tries the login source that worked last time first, so a stale
  token is not sent on every refresh. Copilot skips a token known to belong
  to an account already shown, and one refused within the hour. OpenCode
  stops at a 429 or 5xx.
- The refresh button reads every provider immediately, and looks for new login
  folders and Antigravity's plan, but still respects rate-limit pauses.
- Clicking a card opens the provider's usage page in the browser (Claude,
  Codex, Copilot, Cursor and OpenCode; Antigravity has none). Ctrl-click
  (cmd-click) runs `tab.new` with the card's agent in the focused terminal's
  folder, or in this computer's first space and home folder while a space on
  another machine is shown (`launch.js`): the props' `launch` entry (`<program>:<folder>`,
  `<program>:wsl` or the program), else the agent from `knownAgents()`, with
  `CLAUDE_CONFIG_DIR`/`CODEX_HOME` for another folder through `/usr/bin/env`
  (`with-env.ps1` on Windows) and through `wsl.exe` for a WSL card.
- Focus dimming (`focus.js`), off by default: the focused terminal's agent
  (its program key and the terminal label `sandglass.profile`, else a
  `CLAUDE_CONFIG_DIR`/`CODEX_HOME` assignment on its command line; without
  either every login of the program, as Herdr can't see the folder in use)
  keeps its cards lit, never the desktop app's; the rest dim to 0.35
  opacity, all of them when no agent of this computer is focused, and focus on a non-terminal
  block keeps the last choice. The palette's "Toggle Sandglass focus
  dimming" (`sandglass.toggle-focus`) flips it; `props.focus` wins when set.
- Dragging a card reorders the cards (`drag.js`): the held card is drawn as an
  absolute overlay that follows the pointer, swaps when its middle passes a
  neighbour's, and eases back on release; the release is not a click. Card
  positions are noted only while a card is held. The order (card ids) and the
  dimming toggle are kept in the shared value `sandglass.prefs` (`prefs.js`);
  new cards follow by name, cards that need attention stay last, the strip
  uses the same order, and "Reset Sandglass card order"
  (`sandglass.reset-order`) clears it.
- "Toggle Sandglass" in the palette, and `ctrl-shift-u` (`cmd-shift-u` on
  macOS) from `keys.json`, or on Linux `ctrl-alt-u` from `keys.linux.json`
  (IBus takes the other there), run `layout.toggle {id: "sandglass"}`. The install
  script offers to add that key when it is free.
  On load the mod renames its own layout block to `sandglass` (via
  `layout.set`) when Herdr docked it under a generated id.
- A provider that answers 429 keeps its last good values, is marked stale, and
  is not asked again for five minutes, then 10, 20, 40 and 60 while it goes on.
  After three in a row the Claude desktop app's card says its usage isn't being
  shared instead of naming the next try. Pauses are kept across restarts.
- Stale cards and readings over 20 minutes old get no run-out or unused-limit
  hint.
- A provider whose CLI Herdr reports as not installed (`knownAgents()`) is
  not asked on Windows and its Windows cards go at once, unless the props
  list profile folders for it. One with no local login
  is omitted; an expired login stays visible with a sign-in notice. The card of a
  Codex or Claude Code login that is signed out or moved goes at the next refresh;
  one whose login can't be read this time stays for up to 30 minutes.
- WSL (`wsl.js`, Windows only, unless `props.wsl` is false): `find-wsl.js`
  lists the homes of running distributions (`wsl.exe --list --running`, never
  starting one; Docker's and Podman's skipped), asked fresh every refresh; a
  PC with no distribution is believed for an hour. Each `/home/<user>`, and
  `/root` when Windows can read it (root is the default user), gets
  its own provider context: files through `//wsl.localhost`, programs
  through `wsl.exe -d <distro> --cd <dir> --exec bash -lc` with the Windows
  folders taken off `PATH`, platform Linux, and Node helpers run on Windows
  with `--home`. Every provider is asked there; its cards get
  `-wsl-<distro>` ids (`-wsl-<distro>-<user>` when a distribution has several
  homes), a "WSL" account prefix and `wsl`, and one whose
  account (or, without one, readings) matches a Windows card is dropped.
  Props folders inside a distribution are read only by its context.
- Herdr's own WSL mode (`settings().wsl`, a distribution's name): `home()`,
  `exec` and the terminals are the distribution's, while `window().platform`
  and `appHome()` stay Windows'. Everything acts as on Linux
  (`machinePlatform` in `actions.js`), with Windows paths (helpers, folders in
  the props) turned into `/mnt/<drive>` ones and pages opened with
  `explorer.exe`; a helper falls back to `node.exe` with `--home`.
- A provider that fails or is missing from a refresh keeps its last reading,
  marked stale, for up to 30 minutes, also when a refresh reads nothing at
  all. One that says why it has none keeps each limit until it resets. An expired Claude login shows its Refresh link from the start, beside
  those last values.
- `stale` appears on the account row; the header counts stale
  providers, without the used-up ones, whose 0% holds until the reset.
- Hovering a bar/percentage gives the full label, absolute reset, and pace; the
  footer explains that values come from local logins.

## Built from

- A personal layout: a 300 px `sandglass` block (min 250, max 420) as the last child of `work-body`, after the Files/Changes panel. It can
  also be opened with `mod.open`, as a dialog, or as a pane.
- `mods/sandglass/`: `main.js` (view and polling), `cards.js` (the
  panel's cards and compact list), `actions.js` (layout changes, palette
  commands, opening usage pages), `state.js` (merging, staleness,
  ordering, run-out estimate), `outages.js` (the providers' status pages), `strip.js` (the status-bar chips' cards,
  values, names and fit), `providers/` (one file per CLI; `index.js` runs them, `profiles.js` finds
  Claude and Codex profile folders, `copilot-logins.js` finds Copilot's
  logins, `shared.js` holds what they share),
  `context.js` (machine access, 429 cooldowns), `parse/` (pure response
  parsers, one file per provider; `common.js` holds what they share), `format.js` (countdowns and stamps), `layout.js` (names the mod's
  block, or adds it to a layout without one), `opencode-usage.js` (Node
  SQLite helper), `claude-document.js` (a `.claude.json` over Herdr's 1 MiB
  read limit), `find-profiles.js` (lists `~/.claude-*` profiles),
  `antigravity-tier.ps1` (Windows Credential Manager and Code Assist tier),
  `with-env.ps1` (Windows: the stand-in for `env` in ctrl-click and Refresh),
  `cursor-usage.ps1` (Windows: the Cursor CLI's encrypted login, its usage
  and plan name), `copilot-usage.ps1` (Windows: the Copilot CLI's logins in
  Credential Manager and their usage), `antigravity-tier.js` (macOS Keychain/Linux Secret Service
  and Code Assist tier, with `go-keyring.js` decoding the Keychain value), `keyring.js` (whether the
  Linux keyring holds a login it didn't hand over),
  `run-hidden.js` (Windows: runs `agy` with its auto-updater off and a time
  limit), `widgets.js` (level colors, provider icons and the strip's
  chips), `claude-desktop-usage.js` (the Claude desktop app's encrypted
  login and its usage, with `desktop-login.js` picking the token),
  `sha256.js` (names macOS Claude profiles' Keychain items, and hashes tokens
  so a login is used once a refresh and Copilot can remember them), `wsl.js` (WSL
  paths, `wsl.exe` arguments, WSL cards), `find-wsl.js` (Node: running
  distributions' homes), `launch.js` (ctrl-click commands), `focus.js` (focus
  dimming), `drag.js` (card dragging), `reader.js` (the one reading all copies of the
  panel share), `prefs.js` (the settings page's
  choices and the card order, in a shared value), `options.js` (how those
  choices meet the props), `settings-page.js` (the settings dialog), `names.js` (its box for naming a
  card),
  `mod.json`, `package.json` (marks the Node helpers as ES modules),
  `refresh.svg`, `sandglass.svg` (the empty strip's icon),
  `codex.svg` (Herdr's Codex icon without its white tile).
- Herdr: `View`, `div`/`h_flex`/`v_flex`, `theme()`, `window()`, `appHome`,
  `home`, `settings`,
  `cx.timer.every`, `cx.spawn`, `checking()`, `knownAgents()`, `layout()`,
  `layouts()`, `shared`/`setShared`, `nextCommand`, `props()`, `openOverlay`, `closeOverlay`,
  `focused()`, `terminals()`,
  `run` (`layout.set`, `layout.clone`, `layout.switch`, `layout.hide`,
  `layout.toggle`, `layout.resize`, `tab.new`, `mod.open`), `readTextFile`, `exec` (also to open
  usage pages), `fetch`.
- Claude Code: one card per profile (`~/.claude`, `~/.claude-*` folders found
  by `find-profiles.js`, and `props.claude` folders), each with its own
  `.credentials.json` (or its macOS Keychain item) +
  `/api/oauth/usage`, and its `.claude.json` cache as an expired-token
  fallback. Account row: `props` label, team name, email for a personal plan,
  "Personal", or folder; shared teams add the person's name.
- Claude desktop app: one more card ("… · Desktop app") when the app's
  `config.json` names an account no profile's card shows, also without Claude
  Code installed. The helper decrypts its
  Electron safeStorage token cache (Windows: the DPAPI-sealed key in
  `Local State`; macOS: the "Claude Safe Storage" Keychain item; Linux: the same password in
  the keyring, `application=Claude`, or in KDE's wallet under "Chromium Keys")
  and asks
  `/api/oauth/usage`, and `/api/oauth/profile` for the account's name.
- Settings: the layout block's `props` (`claude`, `codex`, `hide`, `wsl`,
  `focus`, `launch`), and the strip block's (`button`, `show`); see the mod
  README. The settings page (gear in the
  header, palette "Sandglass settings", `sandglass.settings`) sets focus
  dimming, the strip's weekly numbers, WSL, hidden cards and card names (by card
  id, in place of the account) where the props
  are silent; props win, and hidden cards add up. A hidden card's usage
  isn't asked for. A change that needs new
  readings runs `sandglass.refresh`, which only the docked panel (or, with
  none, the dialog) answers.
- An account too long for the card shows in full on hover.
- Codex: one card per profile (`~/.codex`, `~/.codex-*`, `props.codex`), each
  `auth.json` + `chatgpt.com/backend-api/wham/usage`; while the account holds
  usage resets, `wham/rate-limit-reset-credits` (at most hourly) for when the
  next expires.
- Copilot: one card per GitHub account (`copilot`, then `copilot-<login>`)
  from the Copilot CLI's `loggedInUsers` (`~/.copilot/config.json`, tokens
  in the OS store under `copilot-cli` and `<host>:<login>`; on Windows read
  and asked by `copilot-usage.ps1`), `github-copilot/apps.json`, gh hosts
  and `gh auth token` for each gh account, all asking
  `copilot_internal/user`. Each token's account and refusals are remembered
  in memory by its SHA-256.
- Cursor: one card, from `Cursor/auth.json` or `~/.cursor/auth.json`, else the
  Cursor CLI's login (Windows: `auth.dpapi` via `cursor-usage.ps1`; macOS:
  Keychain; Linux: Secret Service) + `GetCurrentPeriodUsage`; plan from
  `GetPlanInfo`.
- OpenCode Go: one card, from the `opencode.db` credential or `auth.json` +
  `inference/go/v1/usage`.
- Antigravity: one card, from `agy -p /usage --output-format json`; tier and Google AI
  credits from `loadCodeAssist`. A logged-out `agy` ("authentication required" on stderr)
  shows "Run agy to sign in".

## Watch out

- Claude’s usage endpoint can answer 429; the growing cooldown and last-known
  values are deliberate. Do not poll it harder.
- Cursor’s token expires independently of the mod; sign in to Cursor or run
  `agent login` to restore its card.
- Antigravity’s tier label uses Credential Manager on Windows, Keychain on
  macOS, and Secret Service/token file on Linux. The non-Windows helper needs
  Node; without it, usage still renders without a tier.
- OpenCode Go needs Node with `node:sqlite`; it falls back to `auth.json`.
- On Windows, `agy`'s auto-updater starts a detached process that opens a
  terminal window, so Sandglass runs `agy` through `run-hidden.js` with
  `AGY_CLI_DISABLE_AUTO_UPDATE=true`. Without Node it runs `agy` directly and
  the window can flash about every 15 minutes.
- macOS Claude Code keeps each profile's login in Keychain, not
  `.credentials.json`: `Claude Code-credentials` for `~/.claude`, and
  `Claude Code-credentials-<first 8 hex of SHA-256 of the folder>` for others.
  Those profiles are found by their `.claude.json`.
- The desktop app's token is only read, never refreshed: when it expires the
  card asks to open the app. On macOS a refused or locked Keychain, and on Linux a
  locked keyring, pauses the
  desktop card for an hour so the prompt doesn't return every refresh. The
  Copilot, Cursor and Antigravity CLIs' logins in the Keychain or the Linux
  keyring wait the same hour (`readStore` and `pauseStore` in `context.js`).
  Only the panel's refresh button ends the wait early.
- Tokens are never persisted in the panel cache; keep it that way.
- The tier lookup calls `daily-cloudcode-pa.googleapis.com`, the host `agy`
  itself uses, and sends `agy --version` in its User-Agent (1.5.20 when that
  fails).
- The tier helpers print the raw tier id and name; `parse/antigravity.js` maps them to
  Free/Standard/Pro/Ultra, so add new tiers there.
- `mod.json` asks for `"place": "right"` and `"size": 300`, which Herdr
  applies once, on a personal layout. Shipped layouts do not dock mods.
- Built for Herdr 0.1.20 (works from 0.1.18); the generated `herdr.d.ts` is
  authoritative and older versions may lack `window`, `fetch` or
  `checking`. Herdr's own layouts have had no `workspace-status` block
  since 0.1.19, so the strip is only added to layouts that keep one.
- Only this computer's logins are read, not those of remote spaces. Claude's and
  Codex's other profile folders are found in the home folder (`~/.claude-*`,
  `~/.codex-*`) or named in the props; one elsewhere is not found by itself.
- At 300 px the label column is 56 px and long labels truncate; use the short
  labels and tooltips.

## Done when

- `herdr-app check mods/sandglass` passes.
- With the right-rail block added, the panel docks to the right of the
  Files/Changes panel, 300 px wide.
- Every CLI logged in on this machine has a card, in alphabetical order; one
  without a login has none.
- Each card shows a plan badge (Antigravity's included), a tightest-limit chip
  and one bar per limit with a countdown.
- Below 260 px the cards collapse to one row each.
- With the network off, the refresh button keeps every card, marked stale, and
  the header counts them (used-up ones aside).
