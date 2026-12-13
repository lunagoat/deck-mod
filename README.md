# deck

Delegate work from one coding agent to the others, and watch them all work. One repository, three plugins: for
**Claude Code**, **Codex** and **Antigravity's `agy`**. The agent you talk to stays the main agent (the *host*); deck
runs Claude Code, Codex, opencode, agy, Copilot, Grok and any ACP agent (Gemini CLI, Cursor, Qwen Code, Cline, Kiro, Goose,
Kilo, Auggie, Vibe, Junie; untested) as delegates in the same folder. A rewrite of
[deck](https://github.com/lunagoat/deck) as plugins.

> **⚠️ Vibecoded.** This plugin was written almost entirely by an AI coding agent (Claude), steered by a human who
> tested it by hand. Nobody has audited the code. It runs other agents that can edit files and run commands on your
> machine, so read what it does before you trust it. Experimental, Linux only, and expect rough edges.
>
> Tested in real sessions with Claude Code as the host and Codex, agy and Copilot as delegates. Codex and agy as hosts
> were tested in their headless modes (`codex exec`, `agy -p`: delegating, results, agy's Stop hook) and deck-view in a
> terminal emulator; their interactive sessions follow the same path but are less exercised, as is opencode.

## Install

**You need:** Linux, Python 3.11+ (no pip packages), at least one other agent CLI installed and logged in,
[bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`) for opencode, agy, Copilot and Grok as delegates (see
Safety), and for Codex and agy a terminal emulator for deck-view (ghostty, kitty, foot, wezterm, alacritty, konsole,
gnome-terminal, xterm, or whatever `$TERMINAL` names).

### Claude Code

```
/plugin install deck --marketplace lunagoat/deck-mod
```

or `claude plugin install deck@deck` after `claude plugin marketplace add lunagoat/deck-mod`. Update with
`claude plugin update deck@deck`. Needs Claude Code 2.1.306 or newer; the pane is a mod, and Claude Code asks once
before turning it on.

### Codex

```
codex plugin marketplace add lunagoat/deck-mod
codex plugin add deck@deck
```

Then open Codex, run `/hooks` and trust deck's **Stop** hook. Codex runs no plugin hook until you have reviewed it,
and this one is what brings Codex back when its delegates finish (without it, Codex has to `wait` or `poll`). Update
with `codex plugin marketplace upgrade deck && codex plugin add deck@deck`.

### agy (Antigravity CLI)

```
git clone https://github.com/lunagoat/deck-mod ~/.local/share/deck-mod
agy plugin install ~/.local/share/deck-mod
```

Update with `git -C ~/.local/share/deck-mod pull && agy plugin install ~/.local/share/deck-mod` (it replaces the
installed copy).

## Use it

Ask the host: *"get claude to review this diff"*, *"ask agy and copilot for a second opinion"*, *"have codex write the
tests while you do the docs"*. The host gets deck's tools: `agents`, `delegate`, `wait`, `poll`, `reply`, `stop`,
`view` and `settings`, plus a `delegate` skill that explains them.

|                                | Claude Code                              | Codex                                         | agy                                               |
|--------------------------------|------------------------------------------|-----------------------------------------------|---------------------------------------------------|
| delegates on offer             | every installed agent but Claude Code    | every installed agent but Codex               | every installed agent but agy                     |
| where you watch them           | the **Deck pane** (`/deck`); `/deck-window` for a window | **deck-view** opens in its own terminal window | **deck-view**, the same                     |
| a delegate's permission question | a Claude Code dialog                   | a Codex dialog                                | **deck-view**, plus a desktop notification ¹      |
| when a delegate finishes       | deck sends Claude a message, and it reads the result | deck's Stop hook keeps Codex's turn open until its delegates finish, then sends it back | the same, through agy's Stop hook |

¹ agy accepts MCP dialogs but answers each one with "cancel" without showing it, so on agy deck asks in deck-view.

- `delegate` returns at once. A finished delegate wakes the host at most once, and a session at most 10 times.
- Models and effort per agent: the Settings tab in Claude Code (`/deck-settings`), `m` in deck-view, or ask the host
  (it has a `settings` tool). They apply from each agent's next run and are shared by every deck session
  (`~/.local/state/deck/models.json`, `efforts.json`).
- Delegates work in the host's folder, so don't give two of them overlapping files.

### The Deck pane (Claude Code)

One pane for every delegate. Up to four sit side by side as cards with their latest output; more than that, or a
narrow terminal, turn it into a roster (click a row or press its number) with the chosen delegate's output under it.
Every finished delegate has its own `[ ✕ dismiss ]` button, `[ ✕ clear finished ]` dismisses them all, `[ ■ stop ]`
asks once more before it stops anything, and `[ ⧉ window ]` opens deck-view. The pane opens by itself once the first
delegate starts if the terminal is 144+ columns wide; otherwise type `/deck`. The status line and a toast also say
when delegates finish.

### deck-view (all three)

A full-window terminal viewer with mouse support. Codex and agy open it by themselves when a delegate starts. It
follows that one session and closes about 30 seconds after the session ends. Close it with `q` and deck won't reopen it
on its own unless a delegate needs your answer. Ask the host to open it again (its `view` tool), or run it yourself:
`python3 <plugin folder>/daemon/deck-view`.

- **Cards** while they fit (up to four, side by side or 2×2), else a **list** with the selected delegate's full output.
- Click a card or row to select it, click its buttons to press them, scroll with the wheel.
- `Enter` opens the selected delegate full size and goes back · `x` dismisses it · `X` clears every finished one ·
  `u` shows dismissed ones again · `s` stops it (asks first) · `PgUp`/`PgDn` scroll its output
- A permission question appears in a yellow bar at the bottom: `a` allows, `A` allows for the rest of that run
  (offered for harmless kinds of action only), `d` denies.
- `v` switches cards / list / automatic, `m` models and effort, `n` the next deck session, `?` help.

## Safety

deck never passes a skip-permissions flag. Each agent keeps its own permission rules, and when one asks, the question
reaches you: as a native Claude Code or Codex dialog, or in deck-view on agy. A question nobody answers within 15
minutes is a deny, and so is a host without any way to ask.

opencode, agy, Copilot and Grok also run inside a bubblewrap fence: the filesystem is read-only except the working folder and
the agent's own state directory. An agent that needs to write elsewhere will fail there. Set `rm_guard = true` in
`~/.config/deck/config.toml` to make `rm`, `rmdir`, `sudo` and similar ask first (off by default: agents are trusted to
ask for what they consider risky). Codex uses its own `on-request` policy and workspace sandbox.

deck-view's buttons (allow, deny, dismiss, stop) go over deck's local socket, which refuses them from the delegates and
from anything they start, so a delegate can't approve its own request. Inside a delegate, deck's own plugin stays
inert: no tools, no nested deck.

## Config

`~/.config/deck/config.toml` (all optional):

```toml
only = []              # empty: every installed agent except the host; or list the ones to offer
max_delegations = 8    # per task
max_depth = 2          # a delegate may delegate once more
rm_guard = false
viewer = "auto"        # auto: deck-view opens by itself on Codex and agy; "window": on Claude Code too; "off": never
terminal = []          # how to open deck-view's window, e.g. ["ghostty", "-e"]; empty: $TERMINAL, then the usual ones
approvals = "auto"     # "viewer": answer every question in deck-view, even where the host has dialogs
notify = true          # desktop notification when a question waits in deck-view
stop_wait = 600        # Codex/agy: seconds the Stop hook keeps a turn open for running delegates (0: don't wait)

[agents.myagent]       # any ACP agent
acp = ["myagent", "--acp"]
```

## Development

```
python3 tests/smoke_mcp.py        # the MCP server (Claude Code host) against a fake agent
python3 tests/smoke_hosts.py      # Codex and agy hosts: project folder, approvals in deck-view, Stop hook, nesting
claude plugin test .              # the Claude Code pane
claude plugin validate .
agy plugin validate .
```

The tests set `DECK_HEADLESS=1`, so they never open a window or a notification.

How it fits together: `daemon/deck-mcp --host claude|codex|agy` is an MCP server that runs deck's Hub in-process and
writes a snapshot of every delegate to `~/.local/state/deck/live/<pid>.json` whenever something changes.
`hooks/register.tsx` (Claude Code's pane) and `daemon/deck-view` (the terminal viewer) draw from those snapshots and
press buttons through the server's socket (`daemon/bin/deck-ctl`). `daemon/bin/deck-stop-hook` is the Codex/agy Stop
hook. `daemon/deck/` is the Hub and adapters, copied from deck.

Which files each host reads, all from this one folder:

| | manifest | MCP server | hooks | skill |
|---|---|---|---|---|
| Claude Code | `.claude-plugin/plugin.json` | `.mcp.json` | `hooks/hooks.json` (the pane mod) | `skills/` |
| Codex | `.codex-plugin/plugin.json` (marketplace: `.agents/plugins/marketplace.json`) | `codex/mcp.json` | `codex/hooks.json` | `skills/` |
| agy | `.antigravity-plugin/plugin.json` | `mcp_config.json` | `hooks.json` | `skills/` |

MIT licensed.
