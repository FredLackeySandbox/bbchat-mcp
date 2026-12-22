import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Multi-server, multi-account configuration loader compatible with `bbchat` CLI
 * (`~/.config/bbchat/config.json`, 0600 permissions, zero OS keychain dependency).
 */

export function resolveConfigPath(explicitPath = "") {
  const chosen = String(explicitPath || process.env.BBCHAT_CONFIG_PATH || "").trim();
  if (chosen) return chosen;
  const xdg = String(process.env.XDG_CONFIG_HOME || "").trim();
  if (xdg) return path.join(xdg, "bbchat", "config.json");
  return path.join(os.homedir(), ".config", "bbchat", "config.json");
}

export function loadBbchatConfig(explicitPath = "") {
  const cfgPath = resolveConfigPath(explicitPath);
  if (!fs.existsSync(cfgPath)) {
    return { path: cfgPath, version: 1, default_profile: null, profiles: [] };
  }
  const raw = fs.readFileSync(cfgPath, "utf8");
  const parsed = JSON.parse(raw);
  return {
    path: cfgPath,
    version: parsed.version ?? 1,
    default_profile: parsed.default_profile ?? null,
    profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
  };
}

export function normalizeBaseUrl(raw) {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const isLocal = trimmed.startsWith("localhost") || trimmed.startsWith("127.0.0.1");
  return `${isLocal ? "http://" : "https://"}${trimmed}`;
}

export function parseCsvSet(raw) {
  if (!raw) return new Set();
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  return new Set(
    list
      .map((s) => String(s).trim().replace(/^#/, "").toLowerCase())
      .filter(Boolean),
  );
}

export function parseTruthy(raw, fallback = false) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw === "boolean") return raw;
  return ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
}

/**
 * Resolve credentials for a requested profile alias (or default/env override).
 * Supports multi-server installations: every MCP tool call may pass `profile`
 * to target any server/account in `~/.config/bbchat/config.json`.
 */
export function resolveProfileCredentials({
  profile = "",
  url = "",
  token = "",
  configPath = "",
} = {}) {
  const directUrl = normalizeBaseUrl(url);
  const directToken = String(token || "").trim();

  // If explicit profile is requested, look it up in config.json first.
  const cfg = loadBbchatConfig(configPath);
  const requestedAlias = String(profile || "").trim();

  if (requestedAlias) {
    const match = cfg.profiles.find(
      (p) => String(p.alias || "").toLowerCase() === requestedAlias.toLowerCase(),
    );
    if (!match) {
      throw new Error(
        `BotBrain Chat profile '${requestedAlias}' not found in ${cfg.path}. Run \`bbchat profile list\` or pass BBCHAT_URL + BBCHAT_TOKEN.`,
      );
    }
    return {
      alias: match.alias,
      url: normalizeBaseUrl(match.server_url),
      token: String(match.token || "").trim(),
      workspaceName: match.workspace_name || "",
      workspaceId: match.workspace_id || "",
      handle: match.handle || "",
      email: match.email || "",
      source: "config",
    };
  }

  // Stateless explicit override (CLI flags or env vars)
  const envUrl = normalizeBaseUrl(directUrl || process.env.BBCHAT_URL || "");
  const envToken = directToken || String(process.env.BBCHAT_TOKEN || "").trim();
  if (envUrl && envToken) {
    return {
      alias: String(process.env.BBCHAT_PROFILE || "env").trim() || "env",
      url: envUrl,
      token: envToken,
      workspaceName: "",
      workspaceId: "",
      handle: "",
      email: "",
      source: "env",
    };
  }

  // Fallback to default profile in ~/.config/bbchat/config.json (or BBCHAT_PROFILE)
  const envAlias = String(process.env.BBCHAT_PROFILE || "").trim();
  const pickAlias = envAlias || cfg.default_profile || "";
  let chosen = pickAlias
    ? cfg.profiles.find((p) => String(p.alias || "").toLowerCase() === pickAlias.toLowerCase())
    : cfg.profiles[0];

  if (!chosen && !envAlias && cfg.profiles.length > 0) {
    chosen = cfg.profiles[0];
  }

  if (!chosen) {
    throw new Error(
      `No BotBrain Chat credentials configured. Set BBCHAT_URL & BBCHAT_TOKEN or run \`bbchat auth add --alias local --url http://localhost:8080 --token bbpat_...\`.`,
    );
  }

  return {
    alias: chosen.alias,
    url: normalizeBaseUrl(chosen.server_url),
    token: String(chosen.token || "").trim(),
    workspaceName: chosen.workspace_name || "",
    workspaceId: chosen.workspace_id || "",
    handle: chosen.handle || "",
    email: chosen.email || "",
    source: "config",
  };
}

export function listRedactedProfiles(configPath = "") {
  const cfg = loadBbchatConfig(configPath);
  return {
    config_path: cfg.path,
    default_profile: cfg.default_profile,
    profiles: cfg.profiles.map((p) => ({
      alias: p.alias,
      is_default: Boolean(
        cfg.default_profile &&
          String(p.alias || "").toLowerCase() === String(cfg.default_profile).toLowerCase(),
      ),
      server_url: p.server_url,
      workspace_name: p.workspace_name,
      workspace_id: p.workspace_id,
      handle: p.handle,
      email: p.email,
      token_name: p.token_name,
      token_prefix: p.token_prefix,
      expires_at: p.expires_at ?? null,
    })),
  };
}

export function resolveChannelOptions(cliOpts = {}) {
  return {
    enabled:
      cliOpts.channel !== undefined
        ? Boolean(cliOpts.channel)
        : parseTruthy(process.env.BBCHAT_CHANNEL, true),
    allProfiles:
      cliOpts.allProfiles !== undefined
        ? Boolean(cliOpts.allProfiles)
        : parseTruthy(process.env.BBCHAT_ALL_PROFILES, false),
    groupDmMode: String(
      cliOpts.groupDmMode || process.env.BBCHAT_GROUP_DM_MODE || "organic",
    )
      .trim()
      .toLowerCase(),
    channelMode: String(
      cliOpts.channelMode || process.env.BBCHAT_CHANNEL_MODE || "mention",
    )
      .trim()
      .toLowerCase(),
    autoJoinThreads: parseTruthy(process.env.BBCHAT_AUTO_JOIN_THREADS, true),
    freeResponseChannels: parseCsvSet(process.env.BBCHAT_FREE_RESPONSE_CHANNELS),
    allowedChannels: parseCsvSet(process.env.BBCHAT_ALLOWED_CHANNELS),
    threadBackfillLimit: Math.max(
      0,
      Number.parseInt(process.env.BBCHAT_THREAD_BACKFILL_LIMIT || "20", 10) || 20,
    ),
    maxUnmentionedBurst: Math.max(
      0,
      Number.parseInt(process.env.BBCHAT_MAX_UNMENTIONED_BURST || "6", 10) || 6,
    ),
    permissionChannel: String(process.env.BBCHAT_PERMISSION_CHANNEL || "").trim(),
    permissionAllowUsers: parseCsvSet(process.env.BBCHAT_PERMISSION_ALLOW_USERS),
  };
}
