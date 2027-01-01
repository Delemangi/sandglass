# Sandglass

A right-side panel that shows how much of each agent plan is left: Claude Code,
Codex, GitHub Copilot, Cursor, OpenCode Go and Antigravity. Percentages are
**remaining**, with each limit's reset countdown and a pace mark showing where
an even burn would be. A limit used fast enough to run out well before its
reset has its name in amber with a dashed underline; hovering it says when
("Runs out in 2h 10m at this pace", from how much was used since the window
began; not in the first tenth of a window, or under 5% used). A limit of a day
or longer that resets within its last 15% with at least 40% left has its name
in teal instead: hovering it says how much will go unused. A limit at 0% shows
when it is back by the clock in place of its bar ("Back 22:40", "Back Sat
09:05", "Back Dec 11"). Limits are green above 45% left, amber down to 20%
and red at 20% or below. A card that can't be used until a limit resets has a
faint red background; not when only one model's limit is empty, or when credits
or extra usage take over. Cards are sorted by provider, then account (or in
the order you drag them into), with cards that only report a problem last;
each has an
icon tile, the provider's name, a plan badge, the tightest-limit chip and a dim
second row naming the account, then one row per limit.

It reads the logins those CLIs already store, asks each provider's usage
endpoint, and renders the answer with Herdr's own theme. Tokens are never
written to disk by the mod, rendered, or logged.

## Install

From the repository, run `npm run install:mod`, or copy this folder into
`~/.config/herdr-app/mods/sandglass/` (the folder name must stay
`sandglass`: the mod finds its helper scripts and icon there). Then:

```sh
herdr-app check ~/.config/herdr-app/mods/sandglass
```

Built for Herdr 0.1.20 (works from 0.1.18). The `herdr.d.ts` beside the
app's guide is the authoritative API for the installed version; older versions
may lack some calls.

On a personal layout, Herdr docks the panel on the right, 300 px wide, the
first time it sees the folder. Shipped layouts never dock mods: there, run
"Sandglass" from the command palette and click **Add to a copy** (or **Add to
layout** on a personal layout without the panel). For a shipped layout this
makes a personal copy named `<layout>-sandglass`, switches to it and adds the
panel; Herdr doesn't update copies of its layouts. To place it yourself
instead, add this block to the `work-body` row of your layout (after the
existing `panel` block, so it stays on the far right):

```json
{
  "id": "sandglass",
  "type": "block",
  "size": { "px": 300 },
  "min": 250,
  "max": 420,
  "background": "chrome",
  "radius": 10,
  "border": { "width": 1, "color": "border" },
  "content": { "mod": "sandglass" }
}
```

### Showing and hiding the panel

The hide button in the panel's header hides it. "Toggle Sandglass" in the
command palette (`ctrl-shift-p`) shows or hides it, as does `ctrl-shift-u`
(`cmd-shift-u` on macOS, `ctrl-alt-u` on Linux) when the install script or Herdr's agent added it
(the repo's `keys.json`, or `keys.linux.json` on Linux; the script offers it only when your `keys.json`
exists and the key is free). To bind it yourself, add
`"ctrl-shift-u": { "command": "layout.toggle", "args": { "id": "sandglass" } }`
to `global` in `~/.config/herdr-app/keys.json`, on Linux with `"ctrl-alt-u"`
as the key. The mod gives its block that
id the first time it runs. "Sandglass" in the palette opens it as a dialog
instead, and `pane.split { "direction": "right", "mod": "sandglass" }` opens
it as a pane. On Linux, IBus (GNOME's input method) takes `ctrl-shift-u` for
typing Unicode characters, so a toggle bound to it there does nothing.

### Status bar

The right end of the status bar holds one chip per card: its icon and
lowest limit left ("15%", colored like the cards). When a provider has
several cards, each chip adds a short name ("Red", "Pro", "Desktop") from its
account row or plan, and an amber dot marks a card with a limit that runs out
early. A used-up card shows when it is back ("22:40", "Fri 09:00") instead
of "0%". A card that only says what is wrong, such as an expired login, shows
an amber "!" instead of a number (one you can only wait for, such as a rate
limit, has no chip), and a chip whose reading is over 20 minutes
old is dimmed. Hovering a chip shows the account, which limit its number
comes from, and every limit with its reset (or the card's message). Clicking
the strip shows or hides the panel; the strip stays when the panel is
hidden. It sizes itself to its chips (at most 40% of the window, or 560 px in
a narrower one), dropping the healthiest when there is no room. When one
account of a provider is used up, its healthiest other one stays as long as
another provider's usable chip can go instead.

**Add to layout** places it too, and "Add Sandglass status bar" in the
palette adds it while the panel (or its dialog) is shown; on Herdr's own
layouts it makes the personal copy first. The strip sits beside Herdr's
status bar (`workspace-status`), which Herdr's own layouts dropped in 0.1.19:
on those, and copies of them, the dialog says there is no status bar
instead.

To show each card's lowest weekly or monthly limit instead, skipping shorter
ones (the lowest limit for cards without one) and one model's weekly limit
when the account's own weekly limit is there, turn on "Weekly numbers on the
status bar" on the settings page, or set the strip block's props to
`{ "button": true, "show": "weekly" }` (or `"lowest"`), which wins over the
page.

### Cards

Clicking a card opens that provider's usage page in the browser (all but
Antigravity, which has none). Ctrl-clicking a card (cmd-click on macOS) opens
a new tab in the focused terminal's folder running that card's agent, as
Herdr's new-tab menu knows it (not for the desktop app's card). While a space
on another machine is shown, the tab opens in this computer's first space, in
the home folder. Another login
folder starts the CLI with it (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`). The block's
props can replace any card's command (`{cwd}` becomes the folder):

```json
"launch": {
  "claude:.claude-work": ["claude-work"],
  "codex:wsl": ["wsl.exe", "--cd", "{cwd}", "-e", "bash", "-lic", "codex"]
}
```

A command for a folder is for that folder on this computer; cards in WSL take
the `:wsl` one.

Drag a card onto another to reorder them: the held card follows the pointer,
the others make room, and the order is kept for every copy of the panel and
the status-bar strip. New cards go after by name, and cards that need
attention stay last. With "Used-up cards last" on the settings page, cards
that can't be used until a limit resets go below the usable ones, the first
one back first; those can't be dragged. "Reset card order" on the settings page, or "Reset
Sandglass card order" in the palette, puts them back in name order.

Below 260 px wide the panel switches to a compact list, one row per card:
icon, provider name, account and its lowest limit left (for a used-up card,
when it is back). A card that only says what is wrong shows "!", an expired
Claude login a Refresh icon, and old numbers are dimmed.

### Focus dimming

Focus dimming, off by default, keeps the card of the agent in the focused
terminal lit and dims the others (all of them when the focused terminal runs
no agent, or is on another machine). Turn it on or off on the settings page or with "Toggle Sandglass
focus dimming" in the palette, or fix it with `"focus": true` or `false` in
the block's props. The desktop app's card always dims, as no terminal runs
it, and while focus is on something other than a terminal the last choice
stays.

Several logins of one CLI are told apart by the terminal label
`sandglass.profile=<folder>` (a launcher script for a second login can set it
with `hc`), or by `CLAUDE_CONFIG_DIR`/`CODEX_HOME` on the terminal's command
line, as a ctrl-clicked card starts it. Herdr can't see the folder of a CLI
started by hand in a shell, so without either every login of the focused
agent's CLI stays lit. A Claude Code `SessionStart` hook in each profile's
`settings.json` sets the label on every start, so only the login in use stays
lit:

```json
"hooks": {
  "SessionStart": [{ "hooks": [{ "type": "command",
    "command": "[ -n \"$HC_TERMINAL_ID\" ] && hc label \"$HC_TERMINAL_ID\" \"sandglass.profile=$(basename \"${CLAUDE_CONFIG_DIR:-$HOME/.claude}\")\" >/dev/null 2>&1; true"
  }] }]
}
```

### Settings page

The gear in the panel's header, or "Sandglass settings" in the palette,
opens the settings page: focus dimming, weekly numbers on the status bar,
reading WSL (on Windows), hiding providers or single cards, naming cards,
and resetting the card order. Its choices are kept for every copy of the panel. A setting
the layout's props fix shows as set there and can't be changed on the page;
cards the props hide stay hidden. Login folders and ctrl-click commands are
set only in the props (below). A status-bar block's own `show`
prop wins over the weekly switch, which then shows as set in the layout.

Under "Names", click a card to type your own name for it (up to 40
characters). It takes the account's place on the card, and is the card's label
on the status bar (cut after 16 characters) when its provider has several
cards; hovering still shows the account. It is saved as you type, and an empty name gives the account back. A name belongs to the card's id, so it stays
when another account signs in there. A `label` in the props wins.

## Profiles and settings

How many cards each provider can have, and where the extra ones come from:

<!-- prettier-ignore -->
| Provider | Cards | More than one from | Card ids |
|---|---|---|---|
| Claude Code | one per profile | `~/.claude-<name>` folders and `claude` in the props | `claude`, `claude-<name>` |
| Claude desktop app | one, when no profile shows its account | | `claude-desktop` |
| Codex | one per profile | `~/.codex-<name>` folders and `codex` in the props | `codex`, `codex-<name>` |
| GitHub Copilot | one per GitHub account | `copilot login`, `gh auth login`, VS Code | `copilot`, `copilot-<login>` |
| Cursor | one | | `cursor` |
| OpenCode Go | one | | `opencode-go` |
| Antigravity | one | | `antigravity` |

On Windows each running WSL distribution adds its own cards for every
provider, with ids ending in `-wsl-<distro>` (see [WSL](#wsl)). The same
login is shown once.

Every Claude Code profile on the machine gets its own card: `~/.claude` and any
`~/.claude-<name>` folder with a login (the usual `CLAUDE_CONFIG_DIR` setup).
Each card is titled "Claude"; its second row names the account: the settings'
label, the team's name, the email for a personal plan, or the folder. Several
seats on one team add the person's display name ("Acme · Ana"), or the folder
when there is none. A premium Team seat shows "Team Premium" in the badge. A
profile whose login expired more than a week ago, with nothing cached, is
treated as unused and hidden. One that Claude Code itself emptied, as it could no
longer renew it, says to sign in until a week after the date that login was to
end (the default profile's for as long as Claude has no other card).

The Claude desktop app (Windows, macOS and its Linux beta) adds one more card, "… · Desktop
app", when it is signed in to an account no Claude Code profile, on Windows or in
WSL, shows. It
doesn't need Claude Code installed. The app
keeps its login encrypted; a bundled Node helper decrypts it, asks for the
usage, and prints only the usage and the account's name. The token is only
read: when it expires the card says to open the Claude app, which renews it.
On macOS the key is in the "Claude Safe Storage" Keychain item, and macOS asks
once whether to allow that (choose Always Allow); after a refusal, or a
prompt left unanswered for 25 seconds, the card waits an hour (or for the
panel's refresh button) before asking again. On Linux the key is in the keyring,
which `secret-tool` reads (`sudo apt install libsecret-tools`; the card says so
when it is missing), or in KDE's wallet, read with `kwallet-query`; a locked
keyring, or a prompt dismissed, waits the same hour. Hide it with `"hide": ["claude-desktop"]`.

Codex works the same way: `~/.codex` and any `~/.codex-<name>` folder with an
`auth.json` (the usual `CODEX_HOME` setup) get a card each. The second row
shows the account's email, prefixed with "Default" or the folder's `<name>`
when there are several. Copilot shows the GitHub username, and Cursor the
Cursor CLI's email.

Copilot gets one card per GitHub account it finds: VS Code's `apps.json`,
gh's hosts file, every account the GitHub CLI knows, and the Copilot CLI's
own logins (`copilot login`). A second account signed in with `copilot login`
(or `gh auth login`) gets its own card. The Copilot CLI lists its accounts in
`~/.copilot/config.json` and keeps their tokens in Windows Credential
Manager, the macOS Keychain or the Secret Service (service `copilot-cli`,
account `https://github.com:<login>`), or in that file when there is no
keyring, as in most WSL distributions. Those are read last, and only for
accounts no other login showed, since a keyring may ask to allow the read.
On Windows `copilot-usage.ps1` reads the ones in Credential Manager and asks
GitHub itself, so they never leave it. Only github.com accounts are asked. A
Copilot CLI login GitHub refuses says "Run copilot login to sign in again". The first account gets
the card id `copilot` and keeps it, also after a restart; the others get
`copilot-<login>`. A token that belongs
to an account already shown is not asked again, and a refused one waits an
hour, or until you sign in again.

If you refuse to let Sandglass read the Copilot, Cursor or Antigravity CLI's
login from the macOS Keychain or the Linux keyring, or leave the prompt
unanswered for 25 seconds, it waits an hour before asking again. The panel's
refresh button asks at once. Until then the Copilot or Cursor card says to
allow it; Antigravity only loses its plan badge and credits.

The layout block's `props` can add Claude (`claude`) or Codex (`codex`)
profiles kept elsewhere, rename cards, and hide cards or whole providers:

```json
"content": {
  "mod": "sandglass",
  "props": {
    "claude": [
      { "dir": "~/.claude-2", "label": "Work" },
      { "dir": "D:/profiles/claude-client", "label": "Client" }
    ],
    "hide": ["claude-3", "cursor"]
  }
}
```

`"wsl": false` stops reading WSL (see below). `hide` takes a card id from
the table above (`claude-2`, `claude-desktop`, `copilot-<login>`,
`codex-wsl-ubuntu`, ...) or a whole provider (`claude`, `codex`, `copilot`,
`cursor`, `opencode`, `antigravity`). A provider's first login has the
provider's own name as its id; `claude:main` hides that card alone. A hidden
card's usage isn't asked for (a Copilot account's only once after Herdr
starts, to learn whose it is). The panel
opened as a dialog has no props of its own; it uses the docked panel's.

## WSL

On Windows, Sandglass also reads the logins inside each running WSL
distribution (not Docker's or Podman's own): Claude Code and Codex profiles,
OpenCode Go, Copilot, Cursor and Antigravity, each as on Linux. Their files
are read through `//wsl.localhost/<distro>`, their programs run
through `wsl.exe` (never a Windows copy on the distribution's `PATH`), and
the Node helpers run on Windows, so the distribution needs no Node. A PC
with no distribution at all is checked again only once an hour. A WSL
card's second row starts with "WSL" (with the distribution's name when
several run), its id ends in `-wsl-<distro>` (`claude-wsl-ubuntu`), and the
same login seen on Windows and in WSL shows once. Refresh on an expired WSL
Claude login runs Claude Code inside the distribution, and ctrl-click opens
the agent there.

An OpenCode login changed inside WSL may show only after OpenCode closes
there: until then it can be in a log that can't be read from Windows.

A stopped distribution is never started: its cards keep their last reading,
marked stale, for up to 30 minutes, like any provider that wasn't read.
Folders in the props (`"claude": [{ "dir":
"//wsl.localhost/Ubuntu/home/me/.claude-work" }]`) are read the same way, only
while their distribution runs. `"wsl": false` in the props turns WSL off.
Antigravity's login is found only when `agy` keeps it in a file there, as it
does without a secret store. Cursor's and Copilot's are found in their
files, or in the distribution's Secret Service (`secret-tool`) when it runs
one. The homes under `/home` are read, and `/root` where root is the default
user (Windows can't read it otherwise); a distribution with several users gets cards ending in `-wsl-<distro>-<user>`, whose programs and ctrl-click run
as that user. Listing the distributions needs
Node.js on Windows.

When Herdr itself works in a distribution (Settings › Machines, "This
computer"), that distribution is the machine Sandglass reads, as on Linux: its
logins get plain cards (`claude`, not `claude-wsl-ubuntu`), and Refresh and
ctrl-click run there. Windows' own logins and other distributions aren't read,
but for Claude Code and Codex folders in the props, which can be Windows ones
(`"claude": [{ "dir": "C:/Users/me/.claude", "label": "Windows" }]`). The Node
helpers run with the distribution's Node, or Windows' when it has none.

### Outages

While a provider's public status page reports a problem with what its agent
uses, its first card says so in amber ("Elevated errors for multiple models"),
and its first chip on the strip gets an amber dot. Hovering shows since when;
clicking the line opens the page. Problems with other things, such as a phone
app or GitHub Actions, aren't shown. The pages are read every 5 minutes without
a login:

| Provider | Status page                                              | What counts                                            |
| -------- | -------------------------------------------------------- | ------------------------------------------------------ |
| Claude   | `status.claude.com`                                      | Claude Code, the Claude API                            |
| Codex    | `status.openai.com`                                      | the Codex CLI and API, or an incident that names Codex |
| Copilot  | `www.githubstatus.com`                                   | Copilot and its models                                 |
| Cursor   | `status.cursor.com` (from `status.x.ai`, where it moved) | the editor, its CLI, other providers' models           |

OpenCode Go and Antigravity have no such page. The providers update these pages
themselves, so a problem can show late or not at all. One that can't be reached
keeps its last word for 15 minutes.

## Where the numbers come from

<!-- prettier-ignore -->
| Provider | Login read | Usage request |
|---|---|---|
| Claude Code | `.credentials.json` in `~/.claude`, each `~/.claude-*` profile and folders from the settings; on macOS the Keychain (`Claude Code-credentials`, or with `-<first 8 hex of the folder's SHA-256>` for other profiles) when it holds a longer-lasting login than the file; cached `.claude.json` | `GET https://api.anthropic.com/api/oauth/usage` |
| Claude desktop app | `config.json` in `%APPDATA%\Claude`, `~/Library/Application Support/Claude` or `~/.config/Claude`, decrypted with the key in `Local State` (DPAPI), the "Claude Safe Storage" Keychain item, or the Linux keyring or KDE wallet | `GET https://api.anthropic.com/api/oauth/usage`, and `/api/oauth/profile` for the account's name |
| Codex | `auth.json` in `~/.codex`, each `~/.codex-*` profile and folders from the settings | `GET https://chatgpt.com/backend-api/wham/usage` |
| GitHub Copilot | the Copilot CLI's logins (`~/.copilot/config.json` + the OS credential store, `copilot-cli`), `github-copilot/apps.json` (`%LOCALAPPDATA%`, `~/Library/Application Support`, `~/.config`), `gh` hosts, and `gh auth token` for each gh account | `GET https://api.github.com/copilot_internal/user` |
| Cursor | `Cursor/auth.json` (`%APPDATA%`, `~/Library/Application Support`, `~/.config`) or `~/.cursor/auth.json`; otherwise the Cursor CLI's own login: `%APPDATA%\Cursor\auth.dpapi` (Windows, via a PowerShell helper), the Keychain (macOS), or the Secret Service (Linux, when `auth.json` says the login moved there) | `POST https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage`, and `GetPlanInfo` for the plan |
| OpenCode Go | `opencode.db` credential table or `auth.json` in XDG, `%LOCALAPPDATA%`, `~/Library/Application Support`, or `~/.config` | `GET https://opencode.ai/inference/go/v1/usage` |
| Antigravity | its own `agy` login; tier from Code Assist `loadCodeAssist` on Windows, macOS and Linux | `agy -p /usage --output-format json` |

## Platforms

- **Windows**: all providers; Antigravity tier and the Copilot CLI's logins
  via Credential Manager, and the Cursor CLI's login, through the bundled
  PowerShell helpers, which need `curl.exe` (part of Windows 10 1803 and
  later). `agy` runs through a Node helper that turns off
  its auto-updater for those runs (`AGY_CLI_DISABLE_AUTO_UPDATE`): the
  updater's background process opens a terminal window. `agy` you start
  yourself still updates. Without Node, `agy` runs directly and that window
  can still flash about every 10 minutes.
- **macOS**: Claude via Keychain; Antigravity tier via Keychain (or its token
  file) and the bundled Node helper; Copilot its Application Support files, `gh` and the Copilot
  CLI's Keychain items; Cursor its Application Support file or the Cursor
  CLI's Keychain item.
- **Linux**: Claude from its credentials file, and the desktop app's login with
  the key in the keyring or KDE's wallet; Antigravity tier via Secret
  Service or its token file and the Node helper; Copilot from its files,
  `gh` and the Copilot CLI's Secret Service items; Cursor from its file or,
  when the Cursor CLI moved its login there, the Secret Service
  (`secret-tool`).
- `agy`, `node` and `gh` are looked up on `PATH` with common install-path
  fallbacks.
- Node.js 24 or newer is needed for OpenCode Go, the Claude desktop app's
  card, the non-Windows Antigravity tier, finding `~/.claude-<name>` and
  `~/.codex-<name>` profiles (without it only `-2` to `-9` and the props'
  folders are read), and reading WSL (Node on Windows lists the
  distributions).

The mod never refreshes or rewrites a login. If a token has expired, it says
so; run the matching CLI once (`claude`, `codex`, `opencode`, `agy`,
`copilot login` or `gh auth login` for Copilot, or `agent login` for Cursor)
and the next refresh picks up the new login. An expired Claude Code login has a
**Refresh** link, shown as soon as it expires: it runs Claude Code once for that profile (`claude -p` with
a one-line prompt on Haiku, no session kept, without user settings or MCP
servers), which renews the login itself; the card then reads usage again.
That request counts toward the seat's usage, and it runs only when clicked.
Until then, a Claude card whose token expired (or was refused) shows the
usage Claude Code itself last cached in the profile's `.claude.json`, if
that is under 2 hours old, noted "Cached by Claude Code" with its age; a newer
reading of Sandglass's own stays instead. After a network failure every card keeps its last good reading, marked stale, instead of
showing zero.

OpenCode Go needs Node.js (the same runtime OpenCode itself uses) with the
built-in `node:sqlite` module; newer Node releases enable it by default. The
helper reads the key from OpenCode's database (or `$OPENCODE_DB`) and its
`auth.json`, so either one is enough.
Antigravity needs `agy`; the mod checks `PATH` and common install folders.
Providers whose CLI Herdr does not find installed (the same check as its agent
menu: `claude`, `codex`, `copilot`, `agent` for Cursor, `opencode`, `agy`)
are not shown or asked on that machine, even if an old login file is still
on disk, unless the props name profile folders for them; inside a running WSL
distribution every provider is asked. Providers
with no local login are left out; one whose login has expired stays visible
with a sign-in message.

Usage is refreshed every 5 minutes while the window is visible (never while
it is hidden, and again soon after it returns when a reading is due);
Antigravity's CLI is asked every 10 minutes. The panel and its dialog share
these readings, so opening the dialog doesn't ask again. A provider that couldn't be
reached (no network yet) is asked again after 30 seconds and a minute, and one
with a limit that just reset once more. Click the refresh icon
in the panel header to read all of them now, and to look for new login folders,
which are otherwise looked for every 10 minutes. A card shows a spinner while its provider is being read
and updates as soon as that provider answers. A provider that answers 429
is left alone for five minutes, then 10, 20, 40 and 60 while it keeps doing so;
its card says when the next try is, and the refresh icon only waits out the
first five. Anthropic sometimes refuses the Claude desktop app's login for much
longer, so after three in a row that card says its usage isn't being shared; it
is still asked after each pause and recovers by itself. Pauses outlast a restart
of Herdr. You can hide the card in the settings; it is then not asked at all.

## Notes

- Under its limits, a card adds a line for each thing the account can still
  use once a limit runs out, and only when it has some: Codex's purchased
  credits and usage resets, Claude's extra usage, Cursor's on-demand
  spending, Copilot's AI credits or premium requests billed beyond the plan, or
  Antigravity's Google AI credits. Cursor's spend is one of these lines
  too. Grey text under a bar belongs to that limit; grey text at the bottom
  of a card is about the whole account.
- Only github.com logins are read for Copilot, never a GitHub Enterprise
  server's. Copilot Free shows its monthly chat and completions limits.
- Copilot's main limit is called "AI credits" when GitHub says the account is
  billed by tokens (every plan since June 2026 but older annual ones), else
  "Premium requests", with the count left ("212 of 300 left") under its bar;
  unlimited chat/completion lanes and limits of 0 are hidden. A negative remaining count is shown there as "Over quota by N", unless
  those requests are billed as extra usage. With no bar, the card says how many
  AI credits were used when GitHub tells (a company seat without a limit of its
  own),
  "Unlimited" only when every lane is unlimited, "Subscription ended" when
  GitHub reports the subscription ended, and "No usage data" otherwise.
- Cursor shows the included-usage percentage over its real billing cycle,
  plus the Auto and API windows when they have been used. Its included usage
  at API prices is a line of its own ("Spent $0.29"), without the plan's
  $20: Cursor's own models (Auto) have a bigger allowance, so the bars tell
  what is left. Hovering Auto lists the models that count as it. Its
  plan badge comes from `GetPlanInfo` on the same API with the same login,
  only after the usage answered. Only the plan's name is kept, per login and account, for 6 hours
  (30 minutes when Cursor gave none). If its local token has expired, sign in
  to Cursor (or run `agent login` if the CLI is installed); the panel shows
  "Sign in to Cursor" until then.
- Claude shows every window the endpoint reports, including model-scoped
  weekly limits. Hovering a model's row shows how much of the weekly limit
  that model may use; hovering Weekly shows what each surface (Claude Code,
  chats) used. When extra usage is on, the card shows what is left of its
  monthly limit, or the amount spent when it has none.
- Codex shows the 5-hour/weekly windows (and any additional rate limits) plus
  purchased credits (hover for the messages they buy) and usage resets (hover
  for when the next one expires), and names any model the account cannot use
  now, with when it is back if Codex says. A monthly spending limit that a
  workspace set for the person is a bar of its own ("Spend"); once it is reached
  Codex stops, whatever the other limits have left. The resets' expiry dates come from `/wham/rate-limit-reset-credits`,
  asked only while the account holds some, at most hourly.
- Claude's own limit resets are not shown: the usage endpoint serves them only
  to Claude's own apps.
- OpenCode Go shows its rolling 5-hour, weekly and monthly meters.
- Antigravity shows the Gemini and Claude/GPT groups separately; hovering a
  limit lists the models it covers. Its plan tier
  (Free, Standard, Pro or Ultra) comes from the Antigravity login in Windows
  Credential Manager, the macOS Keychain or the Linux Secret Service, or its
  token file (`~/.gemini/antigravity-cli/antigravity-oauth-token`); the
  bundled helpers ask Code Assist's `loadCodeAssist` and print only the tier
  label and the Google AI credit amount, looked up every 30 minutes, on the refresh button, and when the
  limits look like another account's. The usage doesn't wait for it: a plan
  that takes longer is added to the card when it comes. The
  non-Windows helper needs Node.js; without it, usage still renders without a
  tier.
- This is a personal mod, not a Herdr-shipped one. Keep the folder when
  updating Herdr.
- Provider icons (`icons/*.svg`) and the refresh spinner
  (`mods/workspace-chrome/spinner.svg`) are Herdr's built-in assets, except
  Codex: `codex.svg` is Herdr's icon without its white tile, to match the rest.
- A provider that fails or is missing from a refresh (a login file caught
  mid-write, a CLI that timed out) keeps its last reading, marked stale, for up
  to 30 minutes, also when a refresh reads nothing at all. One that says why
  (an expired login, no network) keeps each limit until it resets, with how
  long ago it was read.
- Only this computer's CLI logins are read; remote Herdr spaces/machines are
  not included yet.
- The Copilot CLI's logins are read from `~/.copilot/config.json`;
  `COPILOT_HOME` is not followed. On macOS, reading its Keychain item may ask
  once to allow `security`, the first time an account is shown only by the
  Copilot CLI.
