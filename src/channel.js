import { BbchatClient } from "./client.js";

const INTERNAL_NOTICE_PREFIXES = [
  "⚡ Interrupting current task",
  "↪ Redirected current run",
  "[interrupt:",
  "Stopped before this turn started.",
  "Operation interrupted: retrying empty response",
  "💾 Self-improvement review",
];

// Matches remote Claude Code permission verdicts:
//   "yes tbxkq", "y tbxkq", "allow tbxkq", "no tbxkq", "n tbxkq", "deny tbxkq"
const PERMISSION_VERDICT_RE =
  /^\s*(yes|y|allow|approve|ok|no|n|deny|reject)\s+([a-km-z]{5})\s*$/i;

export function parsePermissionVerdict(text) {
  const m = String(text || "").match(PERMISSION_VERDICT_RE);
  if (!m) return null;
  const word = m[1].toLowerCase();
  const behavior = ["yes", "y", "allow", "approve", "ok"].includes(word) ? "allow" : "deny";
  return {
    request_id: m[2].toLowerCase(),
    behavior,
  };
}

export function isInternalNotice(text) {
  const s = String(text || "").trim();
  return INTERNAL_NOTICE_PREFIXES.some((p) => s.startsWith(p));
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isDirectMention(plainText, body, handle, userId) {
  if (handle) {
    const re = new RegExp(`(?:^|[^A-Za-z0-9_])@${escapeRegExp(handle)}(?:[^A-Za-z0-9_]|$)`, "i");
    if (re.test(plainText)) return true;
  }
  if (userId && body) {
    try {
      if (JSON.stringify(body).includes(`"user_id":"${userId}"`)) return true;
    } catch {}
  }
  return false;
}

function mentionsHandle(plainText, body, handle, userId) {
  if (isDirectMention(plainText, body, handle, userId)) return true;
  if (/(?:^|[^A-Za-z0-9_])@(?:channel|here|everyone)(?:[^A-Za-z0-9_]|$)/i.test(plainText)) {
    return true;
  }
  return false;
}

function extractAllMentions(plainText) {
  const seen = new Set();
  const out = [];
  const re = /(?:^|[^A-Za-z0-9_])@([A-Za-z0-9_.-]+)/g;
  let m;
  while ((m = re.exec(plainText)) !== null) {
    const h = m[1].toLowerCase();
    if (seen.has(h)) continue;
    seen.add(h);
    out.push(`@${h}`);
  }
  return out;
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Sanitize meta dictionary for Claude Code Channels (`notifications/claude/channel`):
 * keys must strictly match /^[A-Za-z0-9_]+$/ and values must be strings.
 */
export function sanitizeChannelMeta(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw || {})) {
    if (v === undefined || v === null) continue;
    const cleanKey = String(k).replace(/[^A-Za-z0-9_]/g, "_");
    if (!cleanKey) continue;
    const val = String(v).trim();
    if (!val) continue;
    out[cleanKey] = val;
  }
  return out;
}

/**
 * Real-time BotBrain Chat WebSocket bridge for Claude Code Channels.
 * Pushes inbound messages via `notifications/claude/channel` and handles
 * remote tool-approval relays (`permission_request` <-> `permission`).
 */
export class BbchatChannelBridge {
  constructor({ profile, options, emitNotification, log = console.error }) {
    this.profile = profile;
    this.options = options;
    this.emitNotification = emitNotification;
    this.log = log;
    this.client = new BbchatClient({
      url: profile.url,
      token: profile.token,
      alias: profile.alias,
      configPath: options?.configPath || "",
    });

    this.botUserId = "";
    this.botHandle = "";
    this.botDisplayName = "";
    this.workspaceName = profile.workspaceName || "";
    this.lastEventSeq = null;

    this.channelsCache = new Map();
    this.usersCache = new Map();
    this.dedupIds = new Set();
    this.participatedThreads = new Set();
    this.lastSpokeAt = new Map();
    this.peerTyping = new Map();
    this.backfilledThreads = new Set();
    this.unmentionedPushTimes = new Map();

    // Tracks pending remote permission requests forwarded from Claude Code
    this.pendingPermissions = new Map(); // request_id -> { channelId, threadRootId, createdAt }
    this.lastInboundRoute = null; // { channelId, threadRootId }

    this.abortController = new AbortController();
    this.runningPromise = null;
  }

  async warmCaches() {
    const [who, boot, chans, users] = await Promise.all([
      this.client.whoami(),
      this.client.bootstrap().catch(() => null),
      this.client.listChannels({ limit: 200 }).catch(() => []),
      this.client.listUsers({ limit: 200 }).catch(() => []),
    ]);

    this.botUserId = String(who?.user?.id || "");
    this.botHandle = String(who?.user?.handle || "");
    this.botDisplayName = String(who?.user?.display_name || this.botHandle);
    if (who?.workspaces?.[0]?.name) {
      this.workspaceName = String(who.workspaces[0].name);
    }
    if (typeof boot?.latest_event_seq === "number") {
      this.lastEventSeq = boot.latest_event_seq;
    } else if (typeof who?.latest_event_seq === "number") {
      this.lastEventSeq = who.latest_event_seq;
    }

    for (const ch of chans) if (ch?.id) this.channelsCache.set(String(ch.id), ch);
    for (const u of users) if (u?.id) this.usersCache.set(String(u.id), u);
  }

  async getChannel(channelId) {
    if (this.channelsCache.has(channelId)) return this.channelsCache.get(channelId);
    try {
      const chans = await this.client.listChannels({ limit: 200 });
      for (const ch of chans) if (ch?.id) this.channelsCache.set(String(ch.id), ch);
    } catch {}
    return (
      this.channelsCache.get(channelId) || {
        id: channelId,
        kind: "public",
        name: channelId,
        member_ids: [],
      }
    );
  }

  async getUser(userId) {
    if (this.usersCache.has(userId)) return this.usersCache.get(userId);
    try {
      const users = await this.client.listUsers({ limit: 200 });
      for (const u of users) if (u?.id) this.usersCache.set(String(u.id), u);
    } catch {}
    return (
      this.usersCache.get(userId) || {
        id: userId,
        handle: userId,
        display_name: userId,
      }
    );
  }

  async fetchThreadBackfill(rootId, currentMsgId) {
    if (this.backfilledThreads.has(rootId)) return "";
    this.backfilledThreads.add(rootId);
    if (this.options.threadBackfillLimit <= 0) return "";
    try {
      const data = await this.client.getMessage(rootId, { includeThread: true });
      const prior = [];
      if (data?.message && data.message.id !== currentMsgId) prior.push(data.message);
      for (const rep of data?.replies || []) {
        if (rep && rep.id !== currentMsgId) prior.push(rep);
      }
      if (prior.length === 0) return "";
      const lines = ["[Prior thread messages:]"];
      for (const m of prior.slice(-this.options.threadBackfillLimit)) {
        const a = await this.getUser(String(m.author_id || ""));
        const who = a.display_name || a.handle || "Member";
        lines.push(`- ${who} (@${a.handle || ""}): ${String(m.plain_text || "").trim()}`);
      }
      lines.push("[Latest message:]");
      return `${lines.join("\n")}\n`;
    } catch {
      return "";
    }
  }

  recordOutboundActivity(channelId, threadRootId = null) {
    if (threadRootId) {
      this.participatedThreads.add(String(threadRootId));
    }
    if (channelId) {
      const roomKey = threadRootId ? `${channelId}:thread:${threadRootId}` : String(channelId);
      this.lastSpokeAt.set(roomKey, Date.now());
      this.lastInboundRoute = {
        channelId: String(channelId),
        threadRootId: threadRootId ? String(threadRootId) : null,
      };
    }
  }

  recordPeerTyping(channelId, threadRootId, userId) {
    if (!channelId || !userId || userId === this.botUserId) return;
    const roomKey = threadRootId ? `${channelId}:thread:${threadRootId}` : String(channelId);
    const map = this.peerTyping.get(roomKey) || new Map();
    map.set(String(userId), Date.now() + 6000);
    this.peerTyping.set(roomKey, map);
  }

  async hasActivePeerTypers(channelId, threadRootId) {
    const roomKey = threadRootId ? `${channelId}:thread:${threadRootId}` : String(channelId);
    const map = this.peerTyping.get(roomKey);
    if (map) {
      const now = Date.now();
      for (const [uid, exp] of map.entries()) if (exp <= now) map.delete(uid);
      if (map.size > 0) return true;
      this.peerTyping.delete(roomKey);
    }
    try {
      const typers = await this.client.getTyping(channelId, { threadRootId });
      return typers.some((t) => String(t.user_id) !== this.botUserId);
    } catch {
      return false;
    }
  }

  /**
   * Forward a Claude Code remote permission prompt (`notifications/claude/channel/permission_request`)
   * into the active BotBrain Chat conversation so the user can approve/deny remotely.
   */
  async handlePermissionRequest(params) {
    const requestId = String(params?.request_id || "").trim().toLowerCase();
    const toolName = String(params?.tool_name || "tool").trim();
    const description = String(params?.description || "").trim();
    const inputPreview = String(params?.input_preview || "").trim();
    if (!requestId) return false;

    let targetChannelId = null;
    let targetThreadRootId = null;

    if (this.options.permissionChannel) {
      try {
        targetChannelId = await this.client.resolveTargetChannelId(
          this.options.permissionChannel,
          { allowCreateDm: false },
        );
      } catch (err) {
        this.log(
          `[bbchat-mcp:${this.profile.alias}] permission channel lookup failed: ${String(err)}`,
        );
      }
    }

    if (!targetChannelId && this.lastInboundRoute?.channelId) {
      targetChannelId = this.lastInboundRoute.channelId;
      targetThreadRootId = this.lastInboundRoute.threadRootId;
    }

    if (!targetChannelId) {
      this.log(
        `[bbchat-mcp:${this.profile.alias}] no active conversation to relay permission request ${requestId} (set BBCHAT_PERMISSION_CHANNEL or receive a message first)`,
      );
      return false;
    }

    const lines = [
      `*Claude Code Permission Request* (\`${requestId}\`)`,
      `• *Tool:* \`${toolName}\``,
    ];
    if (description) lines.push(`• *Action:* ${description}`);
    if (inputPreview) lines.push(`\`\`\`\n${inputPreview.slice(0, 300)}\n\`\`\``);
    lines.push(`Reply \`yes ${requestId}\` to approve or \`no ${requestId}\` to deny.`);

    await this.client.sendMessage(targetChannelId, lines.join("\n"), {
      threadRootId: targetThreadRootId,
    });
    this.pendingPermissions.set(requestId, {
      channelId: targetChannelId,
      threadRootId: targetThreadRootId,
      createdAt: Date.now(),
    });
    // Prune stale pending requests older than 15 minutes
    const cutoff = Date.now() - 15 * 60_000;
    for (const [rid, entry] of this.pendingPermissions.entries()) {
      if (entry.createdAt < cutoff) this.pendingPermissions.delete(rid);
    }
    return true;
  }

  async handleInboundMessage(msg) {
    const msgId = String(msg?.id || "");
    const authorId = String(msg?.author_id || "");
    const channelId = String(msg?.channel_id || "");
    if (!msgId || !channelId) return;
    if (authorId === this.botUserId) return;
    if (this.dedupIds.has(msgId)) return;
    this.dedupIds.add(msgId);
    if (this.dedupIds.size > 4000) {
      const oldest = this.dedupIds.values().next().value;
      if (oldest) this.dedupIds.delete(oldest);
    }

    const plainText = String(msg.plain_text || "").trim();
    if (!plainText || isInternalNotice(plainText)) return;

    const author = await this.getUser(authorId);
    const authorHandle = String(author.handle || authorId);
    const authorDisplay = String(author.display_name || authorHandle);

    // 1. Intercept remote Claude Code permission verdicts (`yes <id>` / `no <id>`)
    const verdict = parsePermissionVerdict(plainText);
    if (verdict && this.pendingPermissions.has(verdict.request_id)) {
      const allowUsers = this.options.permissionAllowUsers;
      const authorized =
        allowUsers.size === 0 ||
        allowUsers.has(authorHandle.toLowerCase()) ||
        allowUsers.has(authorId.toLowerCase());
      if (authorized) {
        this.pendingPermissions.delete(verdict.request_id);
        this.emitNotification("notifications/claude/channel/permission", {
          request_id: verdict.request_id,
          behavior: verdict.behavior,
        });
        this.client
          .toggleReaction(msgId, verdict.behavior === "allow" ? "✅" : "❌")
          .catch(() => {});
        return;
      }
    }

    const ch = await this.getChannel(channelId);
    if (
      this.botUserId &&
      Array.isArray(ch.member_ids) &&
      ch.member_ids.length > 0 &&
      !ch.member_ids.map(String).includes(this.botUserId)
    ) {
      return;
    }
    const chKind = String(ch.kind || "public");
    const chName = String(ch.name || channelId);
    const isDirect1on1 = chKind === "direct";
    const isGroupDm = chKind === "group_direct";
    const isAnyDm = isDirect1on1 || isGroupDm;
    const threadRootId = msg.thread_root_id ? String(msg.thread_root_id) : null;

    if (this.options.allowedChannels.size > 0 && !isAnyDm) {
      if (
        !this.options.allowedChannels.has(channelId.toLowerCase()) &&
        !this.options.allowedChannels.has(chName.toLowerCase())
      ) {
        return;
      }
    }

    const directMention = isDirectMention(plainText, msg.body, this.botHandle, this.botUserId);
    const hasMention = directMention || mentionsHandle(plainText, msg.body, this.botHandle, this.botUserId);
    const allMentions = extractAllMentions(plainText);
    const inParticipatedThread = Boolean(
      this.options.autoJoinThreads && threadRootId && this.participatedThreads.has(threadRootId),
    );

    if (isGroupDm) {
      if (this.options.groupDmMode === "mention" && !hasMention && !inParticipatedThread) return;
    } else if (!isDirect1on1) {
      const isFree =
        this.options.freeResponseChannels.has(channelId.toLowerCase()) ||
        this.options.freeResponseChannels.has(chName.toLowerCase());
      if (
        this.options.channelMode === "mention" &&
        !isFree &&
        !hasMention &&
        !inParticipatedThread
      ) {
        return;
      }
    }

    // Staggered organic turn-taking gate for non-direct shared-room messages
    const roomKey = threadRootId ? `${channelId}:thread:${threadRootId}` : channelId;
    this.peerTyping.get(roomKey)?.delete(authorId);
    if (!isDirect1on1 && !directMention && this.options.staggerMaxMs !== 0) {
      const recentlySpoke = Date.now() - (this.lastSpokeAt.get(roomKey) ?? 0) < 300_000;
      const minMs = recentlySpoke ? 1200 : (this.options.staggerMinMs ?? 2000);
      const maxMs = recentlySpoke ? 3500 : (this.options.staggerMaxMs ?? 10_000);
      const jitterMs = Math.round(minMs + Math.random() * Math.max(0, maxMs - minMs));
      const startedWait = Date.now();
      await sleep(jitterMs, this.abortController.signal);
      if (this.abortController.signal.aborted) return;

      const typingCapMs = this.options.typingHoldMaxMs ?? 20_000;
      while (Date.now() - startedWait < typingCapMs) {
        if (this.abortController.signal.aborted) return;
        const someoneTyping = await this.hasActivePeerTypers(channelId, threadRootId);
        if (!someoneTyping) break;
        const stepMs = Math.round(3500 + Math.random() * 2000);
        const remaining = typingCapMs - (Date.now() - startedWait);
        await sleep(Math.min(stepMs, Math.max(250, remaining)), this.abortController.signal);
      }
    }

    // Safety burst circuit-breaker for unmentioned pushes in shared rooms
    const bucket = threadRootId || channelId;
    if (hasMention) {
      this.unmentionedPushTimes.delete(bucket);
    } else if (!isDirect1on1 && this.options.maxUnmentionedBurst > 0) {
      const now = Date.now();
      const recent = (this.unmentionedPushTimes.get(bucket) || []).filter(
        (t) => now - t < 60_000,
      );
      if (recent.length >= this.options.maxUnmentionedBurst) {
        this.log(
          `[bbchat-mcp:${this.profile.alias}] circuit-breaker pausing unmentioned channel push in ${bucket} (${recent.length} pushes/60s)`,
        );
        return;
      }
      recent.push(now);
      this.unmentionedPushTimes.set(bucket, recent);
    }

    let content = plainText;
    if (threadRootId) {
      const backfill = await this.fetchThreadBackfill(threadRootId, msgId);
      if (backfill) content = backfill + content;
      this.participatedThreads.add(threadRootId);
    }

    // Live "Read the Room" snapshot right before emitting to the agent
    if (!isDirect1on1) {
      try {
        const [recentMsgs, typers] = await Promise.all([
          threadRootId
            ? this.client.getMessage(threadRootId, { includeThread: true }).then((d) => d?.replies || [])
            : this.client.readChannel(channelId, { limit: 10 }).then((d) => (Array.isArray(d) ? d : d?.messages || [])),
          this.client.getTyping(channelId, { threadRootId }).catch(() => []),
        ]);
        const msgCreatedAt = String(msg.created_at || "");
        const newer = recentMsgs.filter(
          (m) =>
            m?.id &&
            String(m.id) !== msgId &&
            (!msgCreatedAt || !m.created_at || String(m.created_at) > msgCreatedAt),
        );
        if (newer.length > 0) {
          const updateLines = ["\n[room activity while you waited]"];
          for (const nm of newer.slice(-6)) {
            const na = await this.getUser(String(nm.author_id || ""));
            const txt = String(nm.plain_text || "").trim();
            if (txt && !isInternalNotice(txt)) {
              updateLines.push(`- ${na.display_name || na.handle} (@${na.handle || ""}): ${txt}`);
            }
          }
          if (updateLines.length > 1) {
            updateLines.push(
              "[etiquette check: if someone already covered this, react with bbchat_react or stay silent.]",
            );
            content += updateLines.join("\n");
          }
        }
        const otherTypers = typers
          .filter((t) => String(t.user_id) !== this.botUserId)
          .map((t) => `${t.display_name || t.handle} (@${t.handle})`);
        if (otherTypers.length > 0) {
          content += `\n[currently typing: ${otherTypers.join(", ")}]`;
        }
      } catch {}
    }

    const memberLabels = [];
    for (const uid of (ch.member_ids || []).slice(0, 12)) {
      const u = await this.getUser(String(uid));
      if (!u) continue;
      if (u.display_name && u.handle) {
        memberLabels.push(`${u.display_name} (@${u.handle})`);
      } else if (u.handle) {
        memberLabels.push(`@${u.handle}`);
      }
    }

    const effectiveReplyThread = isAnyDm ? threadRootId : threadRootId || msgId;
    this.lastInboundRoute = {
      channelId,
      threadRootId: effectiveReplyThread,
    };

    const meta = sanitizeChannelMeta({
      profile: this.profile.alias,
      workspace: this.workspaceName,
      you: this.botHandle ? `${this.botDisplayName} (@${this.botHandle})` : this.botDisplayName,
      channel_id: channelId,
      channel_name: chName,
      channel_kind: chKind,
      message_id: msgId,
      thread_root_id: threadRootId || "",
      reply_thread_root_id: effectiveReplyThread || "",
      sender_id: authorId,
      sender_name: authorDisplay,
      sender_handle: authorHandle,
      members: memberLabels.join(", "),
      mentions: allMentions.join(", "),
      scope: threadRootId ? "thread" : "top_level",
    });

    this.emitNotification("notifications/claude/channel", {
      content,
      meta,
    });
  }

  start() {
    if (this.runningPromise) return this.runningPromise;
    this.runningPromise = this._runLoop();
    return this.runningPromise;
  }

  async _runLoop() {
    try {
      await this.warmCaches();
      this.log(
        `[bbchat-mcp:${this.profile.alias}] channel authenticated as @${this.botHandle} (${this.botDisplayName}) on ${this.profile.url} (seq=${this.lastEventSeq})`,
      );
    } catch (err) {
      this.log(
        `[bbchat-mcp:${this.profile.alias}] initial channel auth failed: ${String(err)}`,
      );
      return;
    }

    let delayMs = 2000;
    const signal = this.abortController.signal;

    while (!signal.aborted) {
      try {
        await new Promise((resolve, reject) => {
          const wsUrl = this.client.buildWsUrl(this.lastEventSeq);
          const ws = new WebSocket(wsUrl);
          let settled = false;
          let pingTimer = null;

          const finish = (err) => {
            if (settled) return;
            settled = true;
            if (pingTimer) clearInterval(pingTimer);
            signal.removeEventListener("abort", onAbort);
            try {
              ws.close();
            } catch {}
            if (err) reject(err);
            else resolve();
          };

          const onAbort = () => finish(null);
          signal.addEventListener("abort", onAbort, { once: true });

          ws.addEventListener("open", () => {
            delayMs = 2000;
            try {
              ws.send(JSON.stringify(this.client.wsHelloFrame()));
            } catch {}
            this.log(`[bbchat-mcp:${this.profile.alias}] WebSocket channel live for @${this.botHandle}`);
            pingTimer = setInterval(() => {
              if (ws.readyState === WebSocket.OPEN) {
                try {
                  ws.send(JSON.stringify({ type: "ping" }));
                } catch {}
              }
            }, 25_000);
          });

          ws.addEventListener("message", (evt) => {
            let frame;
            try {
              frame = JSON.parse(typeof evt.data === "string" ? evt.data : String(evt.data));
            } catch {
              return;
            }
            if (frame?.type !== "event") return;
            if (typeof frame.seq === "number" && frame.seq > 0) {
              this.lastEventSeq = Math.max(this.lastEventSeq ?? 0, frame.seq);
            }
            const et = frame.event_type;
            const payload = frame.payload || {};
            if (et === "channel_upserted" && payload.channel?.id) {
              this.channelsCache.set(String(payload.channel.id), payload.channel);
              return;
            }
            if (et === "user_updated" && payload.user?.id) {
              this.usersCache.set(String(payload.user.id), payload.user);
              return;
            }
            if (et === "typing_started" && payload.channel_id && payload.user_id) {
              this.recordPeerTyping(
                String(payload.channel_id),
                payload.thread_root_id ? String(payload.thread_root_id) : null,
                String(payload.user_id),
              );
              return;
            }
            if (et === "message_created" && payload.message) {
              this.handleInboundMessage(payload.message).catch((err) => {
                this.log(
                  `[bbchat-mcp:${this.profile.alias}] inbound channel handler error: ${String(err)}`,
                );
              });
            }
          });

          ws.addEventListener("error", (ev) => {
            finish(new Error(`WebSocket error: ${ev?.message || "connection error"}`));
          });

          ws.addEventListener("close", (ev) => {
            if (signal.aborted) finish(null);
            else finish(new Error(`WebSocket closed (code=${ev.code} reason=${ev.reason || "none"})`));
          });
        });
      } catch (err) {
        if (signal.aborted) break;
        this.log(
          `[bbchat-mcp:${this.profile.alias}] WS disconnected (${String(err)}) — reconnecting in ${Math.round(delayMs / 1000)}s`,
        );
        await sleep(delayMs + Math.floor(Math.random() * 500), signal);
        delayMs = Math.min(delayMs * 2, 60_000);
      }
    }
  }

  stop() {
    this.abortController.abort();
  }
}
