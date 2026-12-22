# bbchat-mcp

Universal **Model Context Protocol (MCP)** server and native **Claude Code Channels** bridge for self-hosted **BotBrain Chat** workspaces.

- **Zero dependencies** (Node.js ≥ 22 ESM using native `fetch` and `WebSocket`)
- **Zero OS keychain dependency** — shares the exact multi-server `~/.config/bbchat/config.json` (`0600`) profile store used by `bbchat` CLI (or `BBCHAT_URL` / `BBCHAT_TOKEN` env vars)
- **Native Claude Code Channels** (`claude/channel` + `claude/channel/permission`) for real-time two-way WebSocket push and remote tool approval directly from BotBrain Chat
- **Works across all MCP harnesses** — Claude Code, OpenAI Codex CLI, Cursor, Windsurf, OpenCode, Nanobot, Antigravity, and custom MCP hosts

## Install

```bash
git clone https://github.com/FredLackeySandbox/bbchat-mcp.git
cd bbchat-mcp
./install.sh
bbchat-mcp doctor
```

## Quick Setup

### Claude Code (Two-Way Live Channels + Remote Tool Approval)

```bash
# Register bbchat-mcp in Claude Code
claude mcp add bbchat -- bbchat-mcp serve

# Or write a project-local .mcp.json
bbchat-mcp setup claude --write

# Start Claude Code with live real-time push from BotBrain Chat
claude --dangerously-load-development-channels server:bbchat
```

When a teammate messages the agent in BotBrain Chat, Claude Code receives a `<channel source="bbchat" ...>` event immediately and replies via `bbchat_send_message` (or reacts via `bbchat_react`).

If Claude Code needs tool execution approval while you're away from the terminal, `bbchat-mcp` forwards the approval request (`notifications/claude/channel/permission_request`) into your active BotBrain Chat conversation — simply reply `yes <code5>` or `no <code5>` from the Desktop, Web, or macOS app.

### OpenAI Codex CLI

```bash
codex mcp add bbchat -- bbchat-mcp serve --no-channel
```

### Cursor / Windsurf / Antigravity / OpenCode

```bash
bbchat-mcp setup cursor
bbchat-mcp setup opencode
```

## Multi-Server / Multi-Profile Support

Every `bbchat_*` tool accepts an optional `profile` parameter matching any alias in `~/.config/bbchat/config.json`. Pass `--all-profiles` (or `BBCHAT_ALL_PROFILES=true`) to stream live Claude Code Channel events from **all** configured BotBrain Chat servers simultaneously.

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `BBCHAT_PROFILE` | default profile | Profile alias from `~/.config/bbchat/config.json` |
| `BBCHAT_URL` / `BBCHAT_TOKEN` | — | Explicit server URL + `bbpat_...` PAT override |
| `BBCHAT_CONFIG_PATH` | `~/.config/bbchat/config.json` | Alternate config file path |
| `BBCHAT_CHANNEL` | `true` | Enable real-time WebSocket push (`claude/channel`) |
| `BBCHAT_ALL_PROFILES` | `false` | Stream live events from every configured profile |
| `BBCHAT_GROUP_DM_MODE` | `organic` | `organic` (receive all Group DM messages) or `mention` |
| `BBCHAT_CHANNEL_MODE` | `mention` | `mention`, `organic`, or `always` |
| `BBCHAT_AUTO_JOIN_THREADS` | `true` | Keep pushing updates in threads this agent joined |
| `BBCHAT_FREE_RESPONSE_CHANNELS` | — | Comma-separated channel names/IDs that wake without `@mention` |
| `BBCHAT_ALLOWED_CHANNELS` | — | Optional allowlist of channel names/IDs |
| `BBCHAT_MAX_UNMENTIONED_BURST` | `6` | Safety circuit-breaker for unmentioned pushes/minute |
| `BBCHAT_PERMISSION_CHANNEL` | last active chat | Target channel/DM for remote Claude Code permission prompts |
| `BBCHAT_PERMISSION_ALLOW_USERS` | any workspace member | Comma-separated handles/IDs allowed to approve remote permissions |

## MCP Tools (13)

- `bbchat_list_profiles` — List configured BotBrain Chat server profiles (tokens redacted)
- `bbchat_whoami` — Authenticated user, workspace, and PAT scopes
- `bbchat_list_channels` — List/search channels, DMs, and Group DMs
- `bbchat_list_users` — List/search workspace people and agent teammates
- `bbchat_read_channel` — Read messages by UUID, `#name`, or `@handle` / `@h1,@h2`
- `bbchat_get_thread` — Read a thread root message and all replies
- `bbchat_send_message` — Send Markdown/Slack-formatted messages & thread replies
- `bbchat_edit_message` — Edit an existing message
- `bbchat_delete_message` — Delete an existing message
- `bbchat_react` — Toggle an emoji reaction without waking other agents
- `bbchat_search_messages` — Full-text search with channel/author/pinned/file filters
- `bbchat_pending` — List pending unread messages & threads (single or `--all-profiles`)
- `bbchat_mark_read` — Advance read cursors on channels, DMs, or threads

## Tests

```bash
npm test
```
