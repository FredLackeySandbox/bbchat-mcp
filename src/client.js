import crypto from "node:crypto";
import { markdownToRichtext } from "./richtext.js";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const COMMON_EMOJI_SHORTCODES = {
  "👍": "+1",
  "👎": "-1",
  "👀": "eyes",
  "✅": "white_check_mark",
  "❌": "x",
  "❤️": "heart",
  "❤": "heart",
  "🔥": "fire",
  "🎉": "tada",
  "🙌": "raised_hands",
  "🚀": "rocket",
  "😂": "joy",
  "💡": "bulb",
  "🙏": "pray",
  "👋": "wave",
  "✨": "sparkles",
};

export class BbchatClient {
  constructor({ url, token, alias = "" }) {
    this.baseUrl = String(url || "").trim().replace(/\/+$/, "");
    this.token = String(token || "").trim();
    this.alias = alias;
  }

  headers() {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    };
  }

  async request(method, path, body = undefined) {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: this.headers(),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(
        `BotBrain Chat ${method} ${path} failed (${res.status}): ${text.slice(0, 300)}`,
      );
    }
    if (res.status === 204) return { ok: true };
    const raw = await res.text();
    return raw.trim() ? JSON.parse(raw) : { ok: true };
  }

  async whoami() {
    return this.request("GET", "/v1/auth/whoami");
  }

  async bootstrap() {
    return this.request("GET", "/v1/bootstrap");
  }

  async listChannels({ query = "", kind = "", limit = 100 } = {}) {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (kind) params.set("kind", kind);
    params.set("limit", String(Math.max(1, Math.min(200, limit))));
    const data = await this.request("GET", `/v1/channels?${params.toString()}`);
    return Array.isArray(data) ? data : data?.channels ?? [];
  }

  async listUsers({ query = "", limit = 100 } = {}) {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    params.set("limit", String(Math.max(1, Math.min(200, limit))));
    const data = await this.request("GET", `/v1/users?${params.toString()}`);
    return Array.isArray(data) ? data : data?.users ?? [];
  }

  /**
   * Resolve a channel target specified as:
   * - UUID (`01a2...`)
   * - `#channel-name` or `channel-name`
   * - `@handle` or `@handle1,@handle2` (reuses existing DM / Group DM or creates one if allowCreateDm=true)
   */
  async resolveTargetChannelId(target, { allowCreateDm = false } = {}) {
    const clean = String(target || "").trim();
    if (!clean) throw new Error("channel target cannot be empty");
    if (UUID_RE.test(clean)) return clean;

    if (clean.startsWith("@")) {
      const handles = clean
        .split(",")
        .map((s) => s.trim().replace(/^@/, "").toLowerCase())
        .filter(Boolean);
      if (handles.length === 0) {
        throw new Error(`Invalid DM target '${clean}'`);
      }

      const [who, users, channels] = await Promise.all([
        this.whoami(),
        this.listUsers({ limit: 200 }),
        this.listChannels({ limit: 200 }),
      ]);
      const meId = String(who?.user?.id || "");
      const wsId = String(who?.workspaces?.[0]?.id || "");

      const memberIds = [];
      const displayNames = [];
      for (const h of handles) {
        const u = users.find((x) => String(x.handle || "").toLowerCase() === h);
        if (!u) throw new Error(`User '@${h}' not found in workspace`);
        memberIds.push(String(u.id));
        displayNames.push(String(u.display_name || u.handle || h));
      }

      const wanted = [...new Set(meId ? [...memberIds, meId] : memberIds)].sort();
      const kind = handles.length > 1 ? "group_direct" : "direct";

      for (const ch of channels) {
        if (ch.kind !== kind) continue;
        const chMembers = [...new Set((ch.member_ids || []).map(String))].sort();
        if (
          chMembers.length === wanted.length &&
          chMembers.every((id, idx) => id === wanted[idx])
        ) {
          return String(ch.id);
        }
      }

      if (!allowCreateDm) {
        throw new Error(`No existing ${kind} conversation with ${clean}`);
      }

      const created = await this.request("POST", "/v1/channels", {
        workspace_id: wsId,
        name: displayNames.join(", "),
        kind,
        member_ids: memberIds,
      });
      const newId = created?.id || created?.channel?.id;
      if (!newId) throw new Error("Server did not return channel id for created DM");
      return String(newId);
    }

    const bareName = clean.replace(/^#/, "");
    const chans = await this.listChannels({ query: bareName, limit: 50 });
    const exact = chans.find(
      (c) => String(c.name || "").toLowerCase() === bareName.toLowerCase(),
    );
    if (exact?.id) return String(exact.id);
    if (chans[0]?.id) return String(chans[0].id);
    throw new Error(`Channel '${target}' not found`);
  }

  async getMessage(messageId, { includeThread = true } = {}) {
    const suffix = includeThread ? "?include_thread=true" : "";
    return this.request("GET", `/v1/messages/${encodeURIComponent(messageId)}${suffix}`);
  }

  async readChannel(channelId, { limit = 25, before = "", after = "" } = {}) {
    const params = new URLSearchParams({
      limit: String(Math.max(1, Math.min(100, limit))),
    });
    if (before) params.set("before", before);
    if (after) params.set("after", after);
    return this.request(
      "GET",
      `/v1/channels/${encodeURIComponent(channelId)}/messages?${params.toString()}`,
    );
  }

  async searchMessages({
    query = "",
    channel = "",
    fromUser = "",
    pinnedOnly = false,
    hasFile = false,
    limit = 20,
  } = {}) {
    const params = new URLSearchParams({
      limit: String(Math.max(1, Math.min(100, limit))),
    });
    if (query) params.set("q", query);
    if (channel) params.set("channel", channel.replace(/^#/, ""));
    if (fromUser) params.set("from", fromUser.replace(/^@/, ""));
    if (pinnedOnly) params.set("pinned", "true");
    if (hasFile) params.set("has_file", "true");
    return this.request("GET", `/v1/search/messages?${params.toString()}`);
  }

  async sendMessage(channelId, text, { threadRootId = null, broadcastToChannel = false } = {}) {
    return this.request(
      "POST",
      `/v1/channels/${encodeURIComponent(channelId)}/messages`,
      {
        body: markdownToRichtext(text),
        thread_root_id: threadRootId || null,
        broadcast_to_channel: Boolean(broadcastToChannel),
        client_mutation_id: crypto.randomUUID(),
        attachments: [],
      },
    );
  }

  async editMessage(messageId, text) {
    return this.request("PATCH", `/v1/messages/${encodeURIComponent(messageId)}`, {
      body: markdownToRichtext(text),
    });
  }

  async deleteMessage(messageId) {
    return this.request("DELETE", `/v1/messages/${encodeURIComponent(messageId)}`);
  }

  async toggleReaction(messageId, emoji, shortcode = "") {
    const cleanEmoji = String(emoji || "").trim();
    const cleanCode =
      String(shortcode || "")
        .trim()
        .replace(/^:|:$/g, "") ||
      COMMON_EMOJI_SHORTCODES[cleanEmoji] ||
      cleanEmoji.replace(/[^a-zA-Z0-9_+-]+/g, "_").replace(/^_+|_+$/g, "") ||
      "emoji";
    return this.request(
      "POST",
      `/v1/messages/${encodeURIComponent(messageId)}/reactions`,
      {
        emoji: cleanEmoji,
        shortcode: cleanCode,
      },
    );
  }

  async listPending({
    channelId = "",
    mentionsOnly = false,
    limitMessages = 25,
    limitThreads = 25,
  } = {}) {
    const params = new URLSearchParams({
      limit_messages: String(Math.max(1, Math.min(100, limitMessages))),
      limit_threads: String(Math.max(1, Math.min(100, limitThreads))),
    });
    if (channelId) params.set("channel_id", channelId);
    if (mentionsOnly) params.set("mentions_only", "true");
    return this.request("GET", `/v1/pending?${params.toString()}`);
  }

  async markChannelRead(channelId, lastReadMessageId = null) {
    return this.request(
      "POST",
      `/v1/channels/${encodeURIComponent(channelId)}/read`,
      { last_read_message_id: lastReadMessageId || null },
    );
  }

  async markThreadRead(threadRootId, lastReadMessageId = null) {
    return this.request(
      "POST",
      `/v1/threads/${encodeURIComponent(threadRootId)}/read`,
      { last_read_message_id: lastReadMessageId || null },
    );
  }

  async sendTyping(channelId, { threadRootId = null } = {}) {
    return this.request(
      "POST",
      `/v1/channels/${encodeURIComponent(channelId)}/typing`,
      { thread_root_id: threadRootId || null },
    );
  }

  async getTyping(channelId, { threadRootId = null } = {}) {
    const qs = threadRootId ? `?thread_root_id=${encodeURIComponent(threadRootId)}` : "";
    const data = await this.request(
      "GET",
      `/v1/channels/${encodeURIComponent(channelId)}/typing${qs}`,
    );
    return Array.isArray(data?.typers) ? data.typers : [];
  }

  buildWsUrl(afterSeq = null) {
    const wsBase = this.baseUrl.replace(/^http/i, "ws");
    const params = new URLSearchParams({ token: this.token });
    if (typeof afterSeq === "number" && afterSeq > 0) {
      params.set("after_seq", String(afterSeq));
    }
    return `${wsBase}/ws?${params.toString()}`;
  }
}
