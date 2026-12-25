import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { markdownToRichtext } from "../src/richtext.js";
import {
  listRedactedProfiles,
  resolveProfileCredentials,
} from "../src/config.js";
import {
  BbchatChannelBridge,
  parsePermissionVerdict,
  sanitizeChannelMeta,
} from "../src/channel.js";
import { BbchatClient, CLIENT_ID } from "../src/client.js";
import { BbchatMcpServer, TOOL_DEFINITIONS } from "../src/server.js";

test("markdownToRichtext converts inline styles, quotes, lists, and code blocks", () => {
  const doc = markdownToRichtext(
    "*Hello* `world`\n> quoted line\n- bullet one\n```js\nconst x = 1;\n```",
  );
  assert.equal(doc.blocks.length, 4);
  assert.equal(doc.blocks[0].type, "paragraph");
  assert.equal(doc.blocks[0].inlines[0].style.bold, true);
  assert.equal(doc.blocks[1].type, "quote");
  assert.equal(doc.blocks[2].type, "bullet_list");
  assert.equal(doc.blocks[3].type, "code_block");
  assert.equal(doc.blocks[3].language, "js");
});

test("sanitizeChannelMeta enforces strict Claude Code Channels identifier keys", () => {
  const meta = sanitizeChannelMeta({
    "channel-id": "abc",
    sender_handle: "joe",
    empty_val: "",
    null_val: null,
    count: 42,
  });
  assert.deepEqual(meta, {
    channel_id: "abc",
    sender_handle: "joe",
    count: "42",
  });
  for (const k of Object.keys(meta)) {
    assert.match(k, /^[A-Za-z0-9_]+$/);
  }
});

test("parsePermissionVerdict parses allow and deny replies cleanly", () => {
  assert.deepEqual(parsePermissionVerdict("yes tbxkq"), {
    request_id: "tbxkq",
    behavior: "allow",
  });
  assert.deepEqual(parsePermissionVerdict("ALLOW TBXKQ"), {
    request_id: "tbxkq",
    behavior: "allow",
  });
  assert.deepEqual(parsePermissionVerdict("no tbxkq"), {
    request_id: "tbxkq",
    behavior: "deny",
  });
  assert.equal(parsePermissionVerdict("yes 12345"), null);
  assert.equal(parsePermissionVerdict("hello world"), null);
});

test("multi-profile config resolves aliases and redacts tokens", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bbchat-mcp-test-"));
  const cfgPath = path.join(dir, "config.json");
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      version: 1,
      default_profile: "prod",
      profiles: [
        {
          alias: "local",
          server_url: "http://localhost:8080",
          workspace_id: "ws1",
          workspace_name: "Local HQ",
          email: "alice@local",
          handle: "alice",
          user_id: "u1",
          token_name: "dev",
          token_prefix: "bbpat_abc",
          token: "bbpat_secret_local",
        },
        {
          alias: "prod",
          server_url: "https://chat.example.com",
          workspace_id: "ws2",
          workspace_name: "Prod HQ",
          email: "alice@example.com",
          handle: "alice",
          user_id: "u2",
          token_name: "prod",
          token_prefix: "bbpat_xyz",
          token: "bbpat_secret_prod",
        },
      ],
    }),
  );

  const def = resolveProfileCredentials({ configPath: cfgPath });
  assert.equal(def.alias, "prod");
  assert.equal(def.url, "https://chat.example.com");

  const local = resolveProfileCredentials({ profile: "local", configPath: cfgPath });
  assert.equal(local.alias, "local");
  assert.equal(local.token, "bbpat_secret_local");

  const redacted = listRedactedProfiles(cfgPath);
  assert.equal(redacted.profiles.length, 2);
  assert.equal("token" in redacted.profiles[0], false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("MCP stdio JSON-RPC handshake advertises claude/channel capabilities and tools", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const received = [];

  let buf = "";
  output.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (line.trim()) received.push(JSON.parse(line));
    }
  });

  const server = new BbchatMcpServer({
    input,
    output,
    channel: true,
    log: () => {},
  });
  const rl = server.startStdio();

  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", clientInfo: { name: "test", version: "1.0" } },
    })}\n`,
  );
  input.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`,
  );
  input.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "resources/list", params: {} })}\n`,
  );
  input.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "prompts/get",
      params: { name: "bbchat-etiquette" },
    })}\n`,
  );

  await new Promise((r) => setTimeout(r, 50));
  rl.close();

  assert.equal(received.length, 4);
  const init = received.find((m) => m.id === 1);
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.deepEqual(init.result.capabilities.experimental["claude/channel"], {});
  assert.deepEqual(init.result.capabilities.experimental["claude/channel/permission"], {});
  assert.ok(init.result.instructions.includes("bbchat_send_message"));

  const tools = received.find((m) => m.id === 2);
  assert.equal(tools.result.tools.length, TOOL_DEFINITIONS.length);
  const toolNames = tools.result.tools.map((t) => t.name);
  assert.ok(toolNames.includes("bbchat_get_typing"));
  assert.ok(toolNames.includes("bbchat_send_typing"));

  const resources = received.find((m) => m.id === 3);
  assert.equal(resources.result.resources.length, 3);

  const prompt = received.find((m) => m.id === 4);
  assert.ok(prompt.result.messages[0].content.text.includes("bbchat-etiquette"));
  assert.ok(prompt.result.messages[0].content.text.includes("bbchat-mcp-skill"));
});

test("BbchatChannelBridge emits notifications/claude/channel and relays permission verdicts", async () => {
  const emitted = [];
  const sentMessages = [];
  const reactions = [];

  const bridge = new BbchatChannelBridge({
    profile: { alias: "local", url: "http://localhost:8080", token: "bbpat_test", workspaceName: "BotBrain HQ" },
    options: {
      enabled: true,
      groupDmMode: "organic",
      channelMode: "mention",
      autoJoinThreads: true,
      freeResponseChannels: new Set(),
      allowedChannels: new Set(),
      threadBackfillLimit: 0,
      maxUnmentionedBurst: 6,
      staggerMaxMs: 0,
      permissionChannel: "",
      permissionAllowUsers: new Set(),
    },
    emitNotification: (method, params) => emitted.push({ method, params }),
    log: () => {},
  });

  bridge.botUserId = "bot-1";
  bridge.botHandle = "claude";
  bridge.botDisplayName = "Claude";
  bridge.channelsCache.set("ch-1", {
    id: "ch-1",
    kind: "group_direct",
    name: "Claude, Ada Lovelace",
    member_ids: ["user-1", "bot-1", "ada-1"],
  });
  bridge.usersCache.set("user-1", { id: "user-1", handle: "joe", display_name: "Joe" });
  bridge.usersCache.set("bot-1", { id: "bot-1", handle: "claude", display_name: "Claude" });
  bridge.usersCache.set("ada-1", { id: "ada-1", handle: "ada", display_name: "Ada Lovelace" });

  bridge.client.sendMessage = async (cid, text, opts) => {
    sentMessages.push({ cid, text, opts });
    return { id: "perm-msg-1" };
  };
  bridge.client.toggleReaction = async (mid, emoji) => {
    reactions.push({ mid, emoji });
    return { ok: true };
  };
  bridge.client.readChannel = async () => [];
  bridge.client.getTyping = async () => [];

  // 1. Inbound message triggers notifications/claude/channel
  await bridge.handleInboundMessage({
    id: "msg-1",
    channel_id: "ch-1",
    author_id: "user-1",
    plain_text: "Good morning, team! Can you check the test suite?",
    body: null,
    thread_root_id: null,
  });

  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].method, "notifications/claude/channel");
  assert.equal(emitted[0].params.content, "Good morning, team! Can you check the test suite?");
  assert.equal(emitted[0].params.meta.channel_id, "ch-1");
  assert.equal(emitted[0].params.meta.sender_handle, "joe");
  assert.equal(emitted[0].params.meta.profile, "local");

  // 2. Claude Code permission_request posts prompt into BotBrain Chat
  const relayed = await bridge.handlePermissionRequest({
    request_id: "tbxkq",
    tool_name: "Bash",
    description: "Run unit tests",
    input_preview: "npm test",
  });
  assert.equal(relayed, true);
  assert.equal(sentMessages.length, 1);
  assert.ok(sentMessages[0].text.includes("yes tbxkq"));

  // 3. Human replies "yes tbxkq" -> emits notifications/claude/channel/permission (NOT a normal chat push)
  await bridge.handleInboundMessage({
    id: "msg-2",
    channel_id: "ch-1",
    author_id: "user-1",
    plain_text: "yes tbxkq",
    body: null,
    thread_root_id: null,
  });

  assert.equal(emitted.length, 2);
  assert.equal(emitted[1].method, "notifications/claude/channel/permission");
  assert.deepEqual(emitted[1].params, { request_id: "tbxkq", behavior: "allow" });
  assert.deepEqual(reactions, [{ mid: "msg-2", emoji: "✅" }]);
});

test("BbchatClient sends client identification headers, persists installation ID, and builds WS hello frame", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bbchat-mcp-id-"));
  const idFile = path.join(dir, "installation-id");
  const seenHeaders = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (_url, init) => {
    seenHeaders.push({ ...(init?.headers || {}) });
    const count = seenHeaders.length;
    return new Response(JSON.stringify({ user: { id: "u1", handle: "claude" } }), {
      status: 200,
      headers: count === 1 ? { "X-BBChat-Installation-Id": "m4n5p6q7r8" } : {},
    });
  };

  try {
    const client = new BbchatClient({
      url: "http://localhost:8080",
      token: "bbpat_test",
      installationIdFile: idFile,
      env: {},
    });
    assert.equal(CLIENT_ID, "bbchat-mcp/0.1.0");
    assert.deepEqual(client.wsHelloFrame(), { type: "hello", client: "bbchat-mcp/0.1.0" });

    await client.whoami();
    assert.equal(seenHeaders[0]["X-BBChat-Client"], "bbchat-mcp/0.1.0");
    assert.equal(seenHeaders[0]["User-Agent"], "bbchat-mcp/0.1.0");
    assert.equal(seenHeaders[0]["X-BBChat-Installation-Id"], undefined);
    assert.equal(client.installationId, "M4N5P6Q7R8");
    assert.equal(fs.readFileSync(idFile, "utf8").trim(), "M4N5P6Q7R8");
    assert.deepEqual(client.wsHelloFrame(), {
      type: "hello",
      client: "bbchat-mcp/0.1.0",
      installation_id: "M4N5P6Q7R8",
    });

    await client.whoami();
    assert.equal(seenHeaders[1]["X-BBChat-Installation-Id"], "M4N5P6Q7R8");

    const client2 = new BbchatClient({
      url: "http://localhost:8080",
      token: "bbpat_test",
      installationIdFile: idFile,
      env: {},
    });
    assert.equal(client2.installationId, "M4N5P6Q7R8");

    const clientEnv = new BbchatClient({
      url: "http://localhost:8080",
      token: "bbpat_test",
      installationIdFile: idFile,
      env: { BBCHAT_INSTALLATION_ID: "custom999" },
    });
    assert.equal(clientEnv.installationId, "CUSTOM999");

    const fallbackFile = path.join(dir, "fallback-id");
    const clientFallback = new BbchatClient({
      url: "http://localhost:8080",
      token: "bbpat_test",
      installationIdFile: fallbackFile,
      env: {},
    });
    await clientFallback.whoami();
    assert.match(clientFallback.installationId || "", /^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{10}$/);
    assert.equal(fs.readFileSync(fallbackFile, "utf8").trim(), clientFallback.installationId);
  } finally {
    globalThis.fetch = origFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
