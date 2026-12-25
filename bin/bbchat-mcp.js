#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { BbchatClient } from "../src/client.js";
import { listRedactedProfiles, resolveProfileCredentials } from "../src/config.js";
import { BbchatMcpServer } from "../src/server.js";

const VERSION = "0.1.0";

function parseArgs(argv) {
  const opts = {
    command: "serve",
    subarg: "",
    profile: "",
    url: "",
    token: "",
    configPath: "",
    channel: undefined,
    allProfiles: undefined,
    groupDmMode: "",
    channelMode: "",
    write: false,
    help: false,
    version: false,
  };

  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      opts.help = true;
    } else if (a === "-v" || a === "--version") {
      opts.version = true;
    } else if (a === "-p" || a === "--profile") {
      opts.profile = argv[++i] || "";
    } else if (a === "--url") {
      opts.url = argv[++i] || "";
    } else if (a === "--token") {
      opts.token = argv[++i] || "";
    } else if (a === "--config") {
      opts.configPath = argv[++i] || "";
    } else if (a === "--no-channel") {
      opts.channel = false;
    } else if (a === "--channel") {
      opts.channel = true;
    } else if (a === "--all-profiles") {
      opts.allProfiles = true;
    } else if (a === "--group-dm-mode") {
      opts.groupDmMode = argv[++i] || "";
    } else if (a === "--channel-mode") {
      opts.channelMode = argv[++i] || "";
    } else if (a === "--write") {
      opts.write = true;
    } else if (!a.startsWith("-")) {
      positionals.push(a);
    }
  }

  if (positionals.length > 0) {
    opts.command = positionals[0];
    opts.subarg = positionals[1] || "";
  }
  return opts;
}

function printHelp() {
  console.log(`bbchat-mcp v${VERSION} — Universal MCP Server & Claude Code Channels Bridge for BotBrain Chat

Usage:
  bbchat-mcp [serve] [options]        Run the MCP stdio + Claude Code Channels server (default)
  bbchat-mcp doctor [options]         Verify credentials, REST API, and WebSocket handshake
  bbchat-mcp profiles                 List configured profiles from ~/.config/bbchat/config.json
  bbchat-mcp setup <target> [--write] Print (or write) MCP setup for: claude, codex, cursor, opencode

Options:
  -p, --profile <alias>       Named profile from ~/.config/bbchat/config.json (env: BBCHAT_PROFILE)
      --url <url>             Explicit server URL override (env: BBCHAT_URL)
      --token <bbpat_...>     Explicit PAT override (env: BBCHAT_TOKEN)
      --config <path>         Custom config.json path (env: BBCHAT_CONFIG_PATH)
      --all-profiles          Stream real-time channel events from ALL configured profiles
      --no-channel            Disable real-time WebSocket push (tools/resources-only MCP mode)
      --group-dm-mode <mode>  organic (default) | mention
      --channel-mode <mode>   mention (default) | organic | always
  -v, --version               Print version
  -h, --help                  Print this help
`);
}

async function runDoctor(opts) {
  const creds = resolveProfileCredentials({
    profile: opts.profile,
    url: opts.url,
    token: opts.token,
    configPath: opts.configPath,
  });
  const client = new BbchatClient({
    url: creds.url,
    token: creds.token,
    alias: creds.alias,
    configPath: opts.configPath,
  });
  const who = await client.whoami();
  const user = who?.user || {};
  const ws = who?.workspaces?.[0] || {};
  console.log(`Profile:    ${creds.alias} (${creds.source})`);
  console.log(`Server:     ${creds.url}`);
  console.log(`Workspace:  ${ws.name || "(unknown)"} (${ws.id || ""})`);
  console.log(`Identity:   ${user.display_name || ""} (@${user.handle || ""}, ${user.email || ""})`);

  // Test live WebSocket handshake
  const wsUrl = client.buildWsUrl(null);
  await new Promise((resolve, reject) => {
    const sock = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        sock.close();
      } catch {}
      reject(new Error("WebSocket handshake timed out after 8s"));
    }, 8000);
    sock.addEventListener("open", () => {
      clearTimeout(timer);
      try {
        sock.send(JSON.stringify(client.wsHelloFrame()));
      } catch {}
      console.log("WebSocket:  OK (live handshake succeeded)");
      try {
        sock.close();
      } catch {}
      resolve();
    });
    sock.addEventListener("error", (ev) => {
      clearTimeout(timer);
      reject(new Error(`WebSocket error: ${ev?.message || "connection failed"}`));
    });
  });
}

function buildMcpEntry(opts) {
  const args = ["serve"];
  if (opts.profile) args.push("--profile", opts.profile);
  if (opts.allProfiles) args.push("--all-profiles");
  if (opts.channel === false) args.push("--no-channel");
  const entry = {
    command: "bbchat-mcp",
    args,
  };
  if (opts.url || opts.token) {
    entry.env = {};
    if (opts.url) entry.env.BBCHAT_URL = opts.url;
    if (opts.token) entry.env.BBCHAT_TOKEN = opts.token;
  }
  return entry;
}

function runSetup(opts) {
  const target = (opts.subarg || "claude").toLowerCase();
  const entry = buildMcpEntry(opts);

  if (target === "claude") {
    const mcpJson = { mcpServers: { bbchat: entry } };
    if (opts.write) {
      const dest = path.resolve(process.cwd(), ".mcp.json");
      let existing = { mcpServers: {} };
      if (fs.existsSync(dest)) {
        try {
          existing = JSON.parse(fs.readFileSync(dest, "utf8"));
        } catch {}
      }
      existing.mcpServers = { ...(existing.mcpServers || {}), bbchat: entry };
      fs.writeFileSync(dest, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
      console.log(`Updated ${dest}`);
    } else {
      console.log("# 1. Add to .mcp.json (or pass --write to update ./.mcp.json):");
      console.log(JSON.stringify(mcpJson, null, 2));
    }
    console.log("\n# 2. Or register globally with Claude Code CLI:");
    console.log(`claude mcp add bbchat -- bbchat-mcp ${entry.args.join(" ")}`);
    console.log("\n# 3. Launch Claude Code with live two-way BotBrain Chat Channels:");
    console.log("claude --dangerously-load-development-channels server:bbchat");
    return;
  }

  if (target === "codex") {
    console.log("# Register with OpenAI Codex CLI:");
    console.log(`codex mcp add bbchat -- bbchat-mcp ${entry.args.join(" ")}`);
    return;
  }

  if (target === "cursor" || target === "windsurf" || target === "antigravity") {
    console.log(`# Add to your ${target} MCP config (e.g. ~/.cursor/mcp.json):`);
    console.log(JSON.stringify({ mcpServers: { bbchat: entry } }, null, 2));
    return;
  }

  if (target === "opencode") {
    console.log("# Add to opencode.json:");
    console.log(
      JSON.stringify(
        {
          mcp: {
            bbchat: {
              type: "local",
              command: ["bbchat-mcp", ...entry.args],
              enabled: true,
            },
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(JSON.stringify({ mcpServers: { bbchat: entry } }, null, 2));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.version) {
    console.log(VERSION);
    return;
  }

  if (opts.command === "profiles") {
    console.log(JSON.stringify(listRedactedProfiles(opts.configPath), null, 2));
    return;
  }

  if (opts.command === "doctor") {
    await runDoctor(opts);
    process.exit(0);
  }

  if (opts.command === "setup") {
    runSetup(opts);
    return;
  }

  if (opts.command === "serve") {
    const server = new BbchatMcpServer(opts);
    server.startStdio();
    return;
  }

  console.error(`Unknown command: ${opts.command}. Run \`bbchat-mcp --help\`.`);
  process.exit(2);
}

main().catch((err) => {
  console.error(`[bbchat-mcp] fatal: ${err?.message || String(err)}`);
  process.exit(1);
});
