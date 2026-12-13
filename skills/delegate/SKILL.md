---
name: delegate
description: Hand a self-contained subtask (review, second opinion, parallel edit) to another coding agent through deck's MCP tools. Use when the user names claude, codex, opencode, agy, copilot, grok or another coding agent, or asks for a second opinion.
---

deck's tools come from its MCP server, `deck`: `agents`, `delegate`, `wait`, `poll`, `reply`, `stop`, `view` and `settings`
(in Claude Code they are named `mcp__plugin_deck_deck__agents` and so on).

1. Call `agents` to see who is installed. The agent you are is never offered as a delegate.
2. Call `delegate` with a self-contained prompt: the delegate has none of this conversation. Use `wait: true` for
   quick questions; otherwise keep working. You don't need to poll in a loop: in Claude Code deck sends you a message
   when a delegate finishes; in Codex and agy, when you end your turn deck keeps it open until your delegates finish
   and then sends you back. Either way, call `poll` then to read the results.
3. Delegates edit the same working tree. Don't hand two agents overlapping files.
4. Delegates ask the user before risky actions. The question appears as a dialog (Claude Code, Codex) or in deck-view,
   deck's terminal window (agy). If `wait` or `poll` says a delegate is waiting for approval, tell the user where to
   answer it instead of waiting silently.
5. Report each delegate's answer to the user, attributed by agent.
6. Change models or effort with `settings` only when the user asks.
