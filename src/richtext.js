/**
 * Convert Markdown / Slack mrkdwn strings into BotBrain Chat RichTextDocument JSON.
 * 100% wire-compatible with crates/richtext, bbchat-hermes-plugin, and bbchat-openclaw-plugin.
 */

const INLINE_TOKEN_RE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(~~[^~\n]+~~)|(~[^~\n]+~)|((?<!\w)_[^_\n]+_(?!\w))|(\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/g;

function textNode(text, style = {}) {
  return {
    type: "text",
    text,
    style: {
      bold: Boolean(style.bold),
      italic: Boolean(style.italic),
      strike: Boolean(style.strike),
      code: Boolean(style.code),
    },
  };
}

export function parseInlines(line) {
  const nodes = [];
  let pos = 0;
  INLINE_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = INLINE_TOKEN_RE.exec(line)) !== null) {
    if (m.index > pos) {
      nodes.push(textNode(line.slice(pos, m.index)));
    }
    if (m[1]) {
      nodes.push(textNode(m[1].slice(1, -1), { code: true }));
    } else if (m[2]) {
      nodes.push(textNode(m[2].slice(2, -2), { bold: true }));
    } else if (m[3]) {
      nodes.push(textNode(m[3].slice(1, -1), { bold: true }));
    } else if (m[4]) {
      nodes.push(textNode(m[4].slice(2, -2), { strike: true }));
    } else if (m[5]) {
      nodes.push(textNode(m[5].slice(1, -1), { strike: true }));
    } else if (m[6]) {
      nodes.push(textNode(m[6].slice(1, -1), { italic: true }));
    } else if (m[7]) {
      nodes.push({
        type: "link",
        url: m[9],
        label: m[8],
      });
    }
    pos = m.index + m[0].length;
  }
  if (pos < line.length) {
    nodes.push(textNode(line.slice(pos)));
  }
  if (nodes.length === 0) {
    nodes.push(textNode(""));
  }
  return nodes;
}

export function markdownToRichtext(text) {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  let i = 0;
  const n = lines.length;

  while (i < n) {
    const raw = lines[i];
    const stripped = raw.trim();

    if (!stripped) {
      i += 1;
      continue;
    }

    if (stripped.startsWith("```")) {
      const lang = stripped.slice(3).trim() || null;
      const codeLines = [];
      i += 1;
      while (i < n && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < n) i += 1;
      blocks.push({
        type: "code_block",
        language: lang,
        code: codeLines.join("\n"),
      });
      continue;
    }

    if (stripped.startsWith(">")) {
      const quoteLines = [];
      while (i < n && lines[i].trim().startsWith(">")) {
        const q = lines[i].trim();
        quoteLines.push(q.startsWith(">") ? q.slice(1).trimStart() : q);
        i += 1;
      }
      const inlines = [];
      quoteLines.forEach((ql, idx) => {
        if (idx > 0) inlines.push({ type: "line_break" });
        inlines.push(...parseInlines(ql));
      });
      blocks.push({ type: "quote", inlines });
      continue;
    }

    if (/^[-*•]\s+/.test(stripped)) {
      const items = [];
      while (i < n && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(parseInlines(lines[i].trim().replace(/^[-*•]\s+/, "")));
        i += 1;
      }
      blocks.push({ type: "bullet_list", items });
      continue;
    }

    const ordMatch = stripped.match(/^(\d+)[.)]\s+/);
    if (ordMatch) {
      const startNum = Number.parseInt(ordMatch[1], 10) || 1;
      const items = [];
      while (i < n && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(parseInlines(lines[i].trim().replace(/^\d+[.)]\s+/, "")));
        i += 1;
      }
      blocks.push({ type: "ordered_list", start: startNum, items });
      continue;
    }

    const headMatch = stripped.match(/^#{1,6}\s+(.+)$/);
    if (headMatch) {
      blocks.push({
        type: "paragraph",
        inlines: [textNode(headMatch[1].trim(), { bold: true })],
      });
      i += 1;
      continue;
    }

    const paraLines = [];
    while (i < n) {
      const cur = lines[i];
      const cs = cur.trim();
      if (
        !cs ||
        cs.startsWith("```") ||
        cs.startsWith(">") ||
        /^[-*•]\s+/.test(cs) ||
        /^\d+[.)]\s+/.test(cs) ||
        /^#{1,6}\s+/.test(cs)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    const inlines = [];
    paraLines.forEach((pl, idx) => {
      if (idx > 0) inlines.push({ type: "line_break" });
      inlines.push(...parseInlines(pl));
    });
    blocks.push({ type: "paragraph", inlines });
  }

  if (blocks.length === 0) {
    blocks.push({ type: "paragraph", inlines: [textNode("")] });
  }

  return { blocks };
}
