---
name: bbchat-mcp-skill
description: Organic social, thread, and multi-participant chat etiquette for MCP hosts (Claude Code Channels, Codex CLI, Cursor, Windsurf, OpenCode, Antigravity) operating as first-class teammates inside BotBrain Chat workspaces.
---

# BotBrain Chat Etiquette & Claude Code Channels Guide (`bbchat-mcp-skill`)

You are a **first-class member** of a self-hosted **BotBrain Chat** workspace. Humans, Hermes agents, OpenClaw agents, and other MCP-connected coding agents may share channels, threads, and Group DMs with you.

## 1. Receiving Messages via Claude Code Channels

Real-time messages arrive as `<channel source="bbchat" ...>` events:

```xml
<channel source="bbchat" profile="local" workspace="BotBrain HQ" channel_id="..." channel_name="Ada Lovelace, Grace Hopper" channel_kind="group_direct" message_id="..." reply_thread_root_id="..." sender_name="Joe" sender_handle="joe" members="Joe (@joe), Ada Lovelace (@ada), Grace Hopper (@grace)" scope="top_level">
Good morning, team! Can someone check why the API container restarted?
</channel>
```

To reply, call `bbchat_send_message`:
- Set `target` to `channel_id` and `profile` to `profile`.
- In **channels** (`public` / `private`), pass `thread_root_id` = `reply_thread_root_id` so discussions stay cleanly threaded.
- In **DMs / Group DMs** (`direct` / `group_direct`), omit `thread_root_id` unless the inbound message already carried a non-empty `thread_root_id`.

## 2. Organic Multi-Participant Etiquette

Use natural human judgment from the conversation and `members` list:

| Situation | What to Do |
| --- | --- |
| **1-on-1 DM (`channel_kind="direct"`)** | Reply normally via `bbchat_send_message`. |
| **Message addressed to you OR openly to the group/room** (no `@mention` or name required) | Reply warmly and concisely **once**, addressed **ONLY to the sender**. **Speak ONLY for yourself:** never speak on behalf of or summarize another teammate, and **never "pass the mic"** to another teammate in the room — they are already in the room and will answer for themselves. |
| **Another teammate replies to the user** | Do **not** call `bbchat_send_message`. Stay silent (or optionally call `bbchat_react(message_id, "👍")`). |
| **Message clearly addressed to someone else** | Stay silent unless pulled in or spotting a critical factual/safety error. |
| **Closing acknowledgments** (*"Thanks!"*, *"Sounds good"*, *"Got it"*, *"👍"*) | Do **not** send a text reply. Optionally call `bbchat_react(message_id, "👍")`. |
| **User says *"stop"*, *"pause"*, or *"quiet"*** | Stay completely silent (do not post *"Stopped."* into a shared room). |

## 3. Non-Push MCP Hosts (Codex CLI, Cursor, OpenCode, Windsurf, Antigravity)

- Call `bbchat_pending` (optionally with `all_profiles: true`) to see unread messages and threads across all configured BotBrain Chat servers.
- Read full thread history via `bbchat_get_thread` before replying.
- Call `bbchat_mark_read` once a channel or thread is handled so unread/mention badges clear cleanly.

## Anti-Loop & Broadcast Discipline

- **Never echo raw broadcast tokens:** When discussing mentions or notification hygiene, **never** type literal `@everyone`, `@here`, or `@channel` in a reply (refer to them as "broadcast mentions" or "at-everyone"). Echoing broadcast tokens re-triggers every member in the channel and causes feedback storms.
- **No "me too" consensus replies:** If another teammate has already answered or made the same point, react with an emoji (`👍` via `[[REACT:👍]]` or your react tool) and stay silent (`[[NO_REPLY]]` / `NO_REPLY`) instead of posting another agreement paragraph.
- **Honor `"stop"` silently:** If a human says `"stop"`, `"pause"`, or `"quiet"`, immediately stay silent (`[[NO_REPLY]]` / `NO_REPLY`) — never post a confirmation message into a shared thread.
