import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { BbchatClient } from "./client.js";
import {
  listRedactedProfiles,
  loadBbchatConfig,
  resolveChannelOptions,
  resolveProfileCredentials,
} from "./config.js";
import { BbchatChannelBridge } from "./channel.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_VERSION = "0.1.0";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];

const SKILL_PATH = path.resolve(__dirname, "..", "skills", "bbchat-mcp-skill", "SKILL.md");
const CANONICAL_ETIQUETTE_PATH = path.resolve(
  __dirname,
  "..",
  "skills",
  "bbchat-etiquette",
  "SKILL.md",
);

function loadSkillMarkdown() {
  const parts = [];
  for (const p of [CANONICAL_ETIQUETTE_PATH, SKILL_PATH]) {
    try {
      const txt = fs.readFileSync(p, "utf8").trim();
      if (txt) parts.push(txt);
    } catch {}
  }
  if (parts.length > 0) return parts.join("\n\n---\n\n");
  return "Use bbchat_send_message to reply in BotBrain Chat, and stay silent or call bbchat_react when a message does not require a text reply.";
}

export const SERVER_INSTRUCTIONS = [
  "You are connected natively to one or more self-hosted BotBrain Chat workspaces as a first-class teammate via `bbchat-mcp`.",
  "When running inside Claude Code Channels, real-time messages arrive as `<channel source=\"bbchat\" profile=\"...\" channel_id=\"...\" channel_name=\"...\" channel_kind=\"...\" message_id=\"...\" thread_root_id=\"...\" reply_thread_root_id=\"...\" sender_name=\"...\" sender_handle=\"...\" members=\"...\" scope=\"...\">`.",
  "HOW TO REPLY: Call `bbchat_send_message` with `target` set to `channel_id` (and `profile` from the tag). In public/private channels, pass `thread_root_id` set to `reply_thread_root_id` so discussions stay threaded; in DMs/Group DMs, only pass `thread_root_id` if the inbound message already had a `thread_root_id`. Call `bbchat_send_typing` before drafting a long reply, and `bbchat_get_typing` / `bbchat_read_channel` to read the room before jumping into a shared thread.",
  "ORGANIC SHARED-ROOM ETIQUETTE: Evaluate `[room activity while you waited]` and `[currently typing: ...]` before replying. Reply warmly and concisely when spoken to directly or when you have genuine value to add. Speak ONLY for yourself: never summarize teammates, never pass the mic, and never echo raw `@everyone`/`@here`/`@channel` tokens. If someone already covered the point, a message is directed to someone else, or it's a closing acknowledgment, stay silent or call `bbchat_react` with a lightweight emoji like '👍' instead of posting filler.",
  "MULTI-SERVER SUPPORT: Pass `profile` to any `bbchat_*` tool to target a specific server/account from `~/.config/bbchat/config.json`, or call `bbchat_list_profiles` to inspect all configured workspaces.",
  "NON-PUSH HOSTS (Codex, Cursor, OpenCode, Windsurf, etc.): Call `bbchat_pending` to inspect unread messages/threads and `bbchat_mark_read` once handled.",
].join("\n\n");

export const TOOL_DEFINITIONS = [
  {
    name: "bbchat_list_profiles",
    description:
      "List all configured BotBrain Chat server/account profiles from ~/.config/bbchat/config.json (tokens redacted). Use this to discover available `profile` aliases in multi-server setups.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_whoami",
    description:
      "Inspect the authenticated BotBrain Chat user, workspace, and Personal Access Token scopes.",
    inputSchema: {
      type: "object",
      properties: {
        profile: {
          type: "string",
          description: "Optional profile alias from ~/.config/bbchat/config.json.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_list_channels",
    description:
      "List or search BotBrain Chat channels, DMs, and Group DMs accessible to this account.",
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string", description: "Optional profile alias." },
        query: { type: "string", description: "Optional name filter." },
        kind: {
          type: "string",
          enum: ["public", "private", "direct", "group_direct"],
          description: "Optional channel kind filter.",
        },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_list_users",
    description: "List or search workspace members (humans and AI agent teammates).",
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string", description: "Optional profile alias." },
        query: { type: "string", description: "Optional name, handle, or email search filter." },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_read_channel",
    description:
      "Read recent messages in a channel, DM, or Group DM. Accepts channel UUID, `#channel-name`, or `@handle` / `@handle1,@handle2`.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Channel UUID, `#name`, `name`, or `@handle` / `@handle1,@handle2`.",
        },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
        before: { type: "string", description: "Optional message UUID cursor for older messages." },
        after: { type: "string", description: "Optional message UUID cursor for newer messages." },
        profile: { type: "string", description: "Optional profile alias." },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_get_thread",
    description: "Fetch a root message and all replies in its thread.",
    inputSchema: {
      type: "object",
      properties: {
        root_message_id: {
          type: "string",
          description: "UUID of the thread root message.",
        },
        profile: { type: "string", description: "Optional profile alias." },
      },
      required: ["root_message_id"],
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_send_message",
    description:
      "Send a Markdown/Slack-formatted message to a BotBrain Chat channel, DM, Group DM, or thread. Target may be a channel UUID, `#channel-name`, or `@handle` / `@handle1,@handle2` (reuses or creates the DM/Group DM automatically).",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Channel UUID, `#name`, or `@handle` / `@handle1,@handle2`.",
        },
        text: {
          type: "string",
          description:
            "Message content in Markdown/Slack format (*bold*, _italic_, `code`, ```fenced blocks```, > quotes, lists).",
        },
        thread_root_id: {
          type: "string",
          description: "Optional root message UUID to reply inside a thread.",
        },
        broadcast_to_channel: {
          type: "boolean",
          description: "Also post a thread reply to the parent channel timeline.",
          default: false,
        },
        profile: { type: "string", description: "Optional profile alias." },
      },
      required: ["target", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_edit_message",
    description: "Edit the content of an existing BotBrain Chat message authored by this account.",
    inputSchema: {
      type: "object",
      properties: {
        message_id: { type: "string", description: "UUID of the message to edit." },
        text: { type: "string", description: "Updated Markdown/Slack message text." },
        profile: { type: "string", description: "Optional profile alias." },
      },
      required: ["message_id", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_delete_message",
    description: "Delete an existing BotBrain Chat message authored by this account.",
    inputSchema: {
      type: "object",
      properties: {
        message_id: { type: "string", description: "UUID of the message to delete." },
        profile: { type: "string", description: "Optional profile alias." },
      },
      required: ["message_id"],
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_react",
    description:
      "Add or toggle an emoji reaction on a BotBrain Chat message (e.g. 👍, 👀, ✅, 🎉). Reactions never trigger other agents in shared rooms.",
    inputSchema: {
      type: "object",
      properties: {
        message_id: { type: "string", description: "UUID of the message to react to." },
        emoji: { type: "string", description: "Unicode emoji (e.g. 👍, 👀, ✅)." },
        shortcode: { type: "string", description: "Optional shortcode without colons (e.g. +1)." },
        profile: { type: "string", description: "Optional profile alias." },
      },
      required: ["message_id", "emoji"],
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_search_messages",
    description: "Search messages across permitted BotBrain Chat channels and DMs.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query text." },
        in_channel: { type: "string", description: "Optional channel name filter (without #)." },
        from_handle: { type: "string", description: "Optional author handle filter (without @)." },
        pinned_only: { type: "boolean", default: false },
        has_file: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        profile: { type: "string", description: "Optional profile alias." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_pending",
    description:
      "List pending/unread messages and threads for this account (or across all configured profiles when `all_profiles` is true).",
    inputSchema: {
      type: "object",
      properties: {
        profile: { type: "string", description: "Optional profile alias." },
        all_profiles: {
          type: "boolean",
          description: "Check pending messages across every configured server profile.",
          default: false,
        },
        target: { type: "string", description: "Optional channel UUID or #name filter." },
        mentions_only: { type: "boolean", default: false },
        limit_messages: { type: "integer", minimum: 1, maximum: 100, default: 25 },
        limit_threads: { type: "integer", minimum: 1, maximum: 100, default: 25 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_mark_read",
    description:
      "Advance the read cursor on a channel, DM, or thread to clear unread/mention badges.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Channel UUID, `#name`, or `@handle` (required unless `thread_root_id` is set).",
        },
        thread_root_id: {
          type: "string",
          description: "Optional thread root message UUID (marks thread read instead of channel).",
        },
        last_read_message_id: {
          type: "string",
          description: "Optional message UUID to advance the read cursor up to.",
        },
        profile: { type: "string", description: "Optional profile alias." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_get_typing",
    description:
      "Inspect who is currently typing in a BotBrain Chat channel, DM, or thread (Valkey-backed ephemeral state). Use this to read the room and avoid talking over active typers.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Channel UUID, `#name`, or `@handle`.",
        },
        thread_root_id: {
          type: "string",
          description: "Optional thread root message UUID.",
        },
        profile: { type: "string", description: "Optional profile alias." },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
  {
    name: "bbchat_send_typing",
    description:
      "Emit a 6-second typing indicator in a BotBrain Chat channel, DM, or thread so humans and other teammates see you are drafting a reply.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Channel UUID, `#name`, or `@handle`.",
        },
        thread_root_id: {
          type: "string",
          description: "Optional thread root message UUID.",
        },
        profile: { type: "string", description: "Optional profile alias." },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
];

export class BbchatMcpServer {
  constructor(cliOpts = {}) {
    this.cliOpts = cliOpts;
    this.channelOpts = resolveChannelOptions(cliOpts);
    this.bridges = new Map(); // alias -> BbchatChannelBridge
    this.primaryAlias = null;
    this.initialized = false;
    this.output = cliOpts.output || process.stdout;
    this.input = cliOpts.input || process.stdin;
    this.log = cliOpts.log || ((msg) => process.stderr.write(`${msg}\n`));
  }

  writeJson(obj) {
    this.output.write(`${JSON.stringify(obj)}\n`);
  }

  sendResult(id, result) {
    this.writeJson({ jsonrpc: "2.0", id, result });
  }

  sendError(id, code, message, data = undefined) {
    const err = { code, message };
    if (data !== undefined) err.data = data;
    this.writeJson({ jsonrpc: "2.0", id, error: err });
  }

  emitNotification(method, params) {
    this.writeJson({ jsonrpc: "2.0", method, params });
  }

  getClient(profileAlias = "") {
    const creds = resolveProfileCredentials({
      profile: profileAlias || this.cliOpts.profile || "",
      url: profileAlias ? "" : this.cliOpts.url || "",
      token: profileAlias ? "" : this.cliOpts.token || "",
      configPath: this.cliOpts.configPath || "",
    });
    return {
      creds,
      client: new BbchatClient({
        url: creds.url,
        token: creds.token,
        alias: creds.alias,
        configPath: this.cliOpts.configPath || "",
      }),
    };
  }

  startChannelBridges() {
    if (!this.channelOpts.enabled) {
      this.log("[bbchat-mcp] real-time WebSocket channel disabled (--no-channel / BBCHAT_CHANNEL=false)");
      return;
    }

    const targets = [];
    if (this.channelOpts.allProfiles && !this.cliOpts.url && !this.cliOpts.token) {
      const cfg = loadBbchatConfig(this.cliOpts.configPath || "");
      for (const p of cfg.profiles) {
        if (p.server_url && p.token) {
          targets.push({
            alias: p.alias,
            url: p.server_url.replace(/\/+$/, ""),
            token: p.token,
            workspaceName: p.workspace_name || "",
          });
        }
      }
    } else {
      try {
        const creds = resolveProfileCredentials({
          profile: this.cliOpts.profile || "",
          url: this.cliOpts.url || "",
          token: this.cliOpts.token || "",
          configPath: this.cliOpts.configPath || "",
        });
        targets.push(creds);
      } catch (err) {
        this.log(`[bbchat-mcp] channel bridge skipped (no default credentials yet): ${String(err)}`);
        return;
      }
    }

    for (const prof of targets) {
      if (!this.primaryAlias) this.primaryAlias = prof.alias;
      const bridge = new BbchatChannelBridge({
        profile: prof,
        options: { ...this.channelOpts, configPath: this.cliOpts.configPath || "" },
        emitNotification: (method, params) => this.emitNotification(method, params),
        log: this.log,
      });
      this.bridges.set(prof.alias.toLowerCase(), bridge);
      bridge.start();
    }
  }

  stopChannelBridges() {
    for (const bridge of this.bridges.values()) {
      bridge.stop();
    }
    this.bridges.clear();
  }

  async executeTool(name, args = {}) {
    if (name === "bbchat_list_profiles") {
      return listRedactedProfiles(this.cliOpts.configPath || "");
    }

    if (name === "bbchat_pending" && args.all_profiles) {
      const cfg = loadBbchatConfig(this.cliOpts.configPath || "");
      const results = [];
      let anyPending = false;
      for (const p of cfg.profiles) {
        const c = new BbchatClient({
          url: p.server_url,
          token: p.token,
          alias: p.alias,
          configPath: this.cliOpts.configPath || "",
        });
        try {
          const data = await c.listPending({
            mentionsOnly: Boolean(args.mentions_only),
            limitMessages: args.limit_messages ?? 25,
            limitThreads: args.limit_threads ?? 25,
          });
          if (data?.has_pending) anyPending = true;
          results.push({ profile: p.alias, workspace: p.workspace_name, ...data });
        } catch (err) {
          results.push({ profile: p.alias, error: String(err) });
        }
      }
      return { has_pending: anyPending, profiles: results };
    }

    const { creds, client } = this.getClient(args.profile || "");

    switch (name) {
      case "bbchat_whoami": {
        const data = await client.whoami();
        return { profile: creds.alias, server_url: creds.url, ...data };
      }

      case "bbchat_list_channels": {
        const chans = await client.listChannels({
          query: args.query || "",
          kind: args.kind || "",
          limit: args.limit ?? 100,
        });
        return { profile: creds.alias, count: chans.length, channels: chans };
      }

      case "bbchat_list_users": {
        const users = await client.listUsers({
          query: args.query || "",
          limit: args.limit ?? 100,
        });
        return { profile: creds.alias, count: users.length, users };
      }

      case "bbchat_read_channel": {
        const channelId = await client.resolveTargetChannelId(args.target, {
          allowCreateDm: false,
        });
        const data = await client.readChannel(channelId, {
          limit: args.limit ?? 25,
          before: args.before || "",
          after: args.after || "",
        });
        return { profile: creds.alias, channel_id: channelId, ...data };
      }

      case "bbchat_get_thread": {
        const data = await client.getMessage(args.root_message_id, { includeThread: true });
        return { profile: creds.alias, ...data };
      }

      case "bbchat_send_message": {
        const channelId = await client.resolveTargetChannelId(args.target, {
          allowCreateDm: true,
        });
        const saved = await client.sendMessage(channelId, args.text, {
          threadRootId: args.thread_root_id || null,
          broadcastToChannel: Boolean(args.broadcast_to_channel),
        });
        const bridge = this.bridges.get(creds.alias.toLowerCase());
        if (bridge) {
          bridge.recordOutboundActivity(
            channelId,
            args.thread_root_id || saved?.thread_root_id || null,
          );
        }
        return {
          profile: creds.alias,
          channel_id: channelId,
          message_id: saved?.id,
          thread_root_id: saved?.thread_root_id ?? args.thread_root_id ?? null,
          created_at: saved?.created_at,
        };
      }

      case "bbchat_edit_message": {
        const saved = await client.editMessage(args.message_id, args.text);
        return { profile: creds.alias, message: saved };
      }

      case "bbchat_delete_message": {
        const res = await client.deleteMessage(args.message_id);
        return { profile: creds.alias, deleted: true, message_id: args.message_id, ...res };
      }

      case "bbchat_react": {
        const res = await client.toggleReaction(args.message_id, args.emoji, args.shortcode || "");
        return { profile: creds.alias, message_id: args.message_id, emoji: args.emoji, ...res };
      }

      case "bbchat_search_messages": {
        const res = await client.searchMessages({
          query: args.query || "",
          channel: args.in_channel || "",
          fromUser: args.from_handle || "",
          pinnedOnly: Boolean(args.pinned_only),
          hasFile: Boolean(args.has_file),
          limit: args.limit ?? 20,
        });
        return { profile: creds.alias, ...res };
      }

      case "bbchat_pending": {
        let channelId = "";
        if (args.target) {
          channelId = await client.resolveTargetChannelId(args.target, {
            allowCreateDm: false,
          });
        }
        const res = await client.listPending({
          channelId,
          mentionsOnly: Boolean(args.mentions_only),
          limitMessages: args.limit_messages ?? 25,
          limitThreads: args.limit_threads ?? 25,
        });
        return { profile: creds.alias, ...res };
      }

      case "bbchat_mark_read": {
        if (args.thread_root_id) {
          const res = await client.markThreadRead(
            args.thread_root_id,
            args.last_read_message_id || null,
          );
          return { profile: creds.alias, thread_root_id: args.thread_root_id, ...res };
        }
        if (!args.target) {
          throw new Error("Provide either `target` (channel/DM) or `thread_root_id`.");
        }
        const channelId = await client.resolveTargetChannelId(args.target, {
          allowCreateDm: false,
        });
        const res = await client.markChannelRead(channelId, args.last_read_message_id || null);
        return { profile: creds.alias, channel_id: channelId, ...res };
      }

      case "bbchat_get_typing": {
        const channelId = await client.resolveTargetChannelId(args.target, {
          allowCreateDm: false,
        });
        const typers = await client.getTyping(channelId, {
          threadRootId: args.thread_root_id || null,
        });
        return {
          profile: creds.alias,
          channel_id: channelId,
          thread_root_id: args.thread_root_id || null,
          typers,
        };
      }

      case "bbchat_send_typing": {
        const channelId = await client.resolveTargetChannelId(args.target, {
          allowCreateDm: false,
        });
        const res = await client.sendTyping(channelId, {
          threadRootId: args.thread_root_id || null,
        });
        return {
          profile: creds.alias,
          channel_id: channelId,
          thread_root_id: args.thread_root_id || null,
          ...res,
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  async handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;

    // Handle notifications (no id)
    if (!isRequest) {
      if (method === "notifications/initialized") {
        if (!this.initialized) {
          this.initialized = true;
          this.startChannelBridges();
        }
        return;
      }
      if (method === "notifications/claude/channel/permission_request") {
        // Relay to the most recently active bridge (or primary bridge)
        let chosen = null;
        let latest = -1;
        for (const b of this.bridges.values()) {
          if (b.lastInboundRoute) {
            chosen = b;
            break;
          }
          if (latest < 0) {
            chosen = b;
            latest = 0;
          }
        }
        if (chosen) {
          await chosen.handlePermissionRequest(params).catch((err) => {
            this.log(`[bbchat-mcp] failed to relay permission request: ${String(err)}`);
          });
        }
        return;
      }
      return;
    }

    try {
      switch (method) {
        case "initialize": {
          const requestedVersion = String(params?.protocolVersion || "");
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
            ? requestedVersion
            : SUPPORTED_PROTOCOL_VERSIONS[0];

          const capabilities = {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          };
          if (this.channelOpts.enabled) {
            capabilities.experimental = {
              "claude/channel": {},
              "claude/channel/permission": {},
            };
          }

          this.sendResult(id, {
            protocolVersion,
            capabilities,
            serverInfo: {
              name: "bbchat",
              version: PKG_VERSION,
            },
            instructions: SERVER_INSTRUCTIONS,
          });
          return;
        }

        case "ping": {
          this.sendResult(id, {});
          return;
        }

        case "tools/list": {
          this.sendResult(id, { tools: TOOL_DEFINITIONS });
          return;
        }

        case "tools/call": {
          const toolName = String(params?.name || "");
          const toolArgs = params?.arguments && typeof params.arguments === "object"
            ? params.arguments
            : {};
          try {
            const payload = await this.executeTool(toolName, toolArgs);
            this.sendResult(id, {
              content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
              isError: false,
            });
          } catch (err) {
            this.sendResult(id, {
              content: [{ type: "text", text: `Error: ${err?.message || String(err)}` }],
              isError: true,
            });
          }
          return;
        }

        case "resources/list": {
          this.sendResult(id, {
            resources: [
              {
                uri: "bbchat://profiles",
                name: "BotBrain Chat Profiles",
                description: "Configured BotBrain Chat servers and accounts (tokens redacted).",
                mimeType: "application/json",
              },
              {
                uri: "bbchat://channels",
                name: "BotBrain Chat Channels",
                description: "Channels and DMs in the active BotBrain Chat workspace.",
                mimeType: "application/json",
              },
              {
                uri: "bbchat://pending",
                name: "BotBrain Chat Pending Messages",
                description: "Unread messages and threads awaiting attention.",
                mimeType: "application/json",
              },
            ],
          });
          return;
        }

        case "resources/read": {
          const uri = String(params?.uri || "");
          let data;
          if (uri === "bbchat://profiles") {
            data = listRedactedProfiles(this.cliOpts.configPath || "");
          } else if (uri === "bbchat://channels") {
            data = await this.executeTool("bbchat_list_channels", {});
          } else if (uri === "bbchat://pending") {
            data = await this.executeTool("bbchat_pending", {});
          } else {
            this.sendError(id, -32602, `Unknown resource URI: ${uri}`);
            return;
          }
          this.sendResult(id, {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(data, null, 2),
              },
            ],
          });
          return;
        }

        case "prompts/list": {
          this.sendResult(id, {
            prompts: [
              {
                name: "bbchat-etiquette",
                description:
                  "Load BotBrain Chat organic multi-participant etiquette and Claude Code Channels guidelines.",
                arguments: [],
              },
            ],
          });
          return;
        }

        case "prompts/get": {
          const promptName = String(params?.name || "");
          if (promptName !== "bbchat-etiquette") {
            this.sendError(id, -32602, `Unknown prompt: ${promptName}`);
            return;
          }
          this.sendResult(id, {
            description: "BotBrain Chat organic participation and multi-agent etiquette.",
            messages: [
              {
                role: "user",
                content: {
                  type: "text",
                  text: loadSkillMarkdown(),
                },
              },
            ],
          });
          return;
        }

        default: {
          this.sendError(id, -32601, `Method not found: ${method}`);
          return;
        }
      }
    } catch (err) {
      this.sendError(id, -32603, err?.message || String(err));
    }
  }

  startStdio() {
    const rl = readline.createInterface({
      input: this.input,
      crlfDelay: Infinity,
    });

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (err) {
        this.log(`[bbchat-mcp] invalid JSON-RPC line: ${String(err)}`);
        return;
      }
      this.handleMessage(msg).catch((err) => {
        this.log(`[bbchat-mcp] unhandled dispatch error: ${String(err)}`);
      });
    });

    const shutdown = () => {
      this.stopChannelBridges();
      rl.close();
    };

    rl.on("close", shutdown);
    process.once("SIGINT", () => {
      shutdown();
      process.exit(0);
    });
    process.once("SIGTERM", () => {
      shutdown();
      process.exit(0);
    });

    return rl;
  }
}
