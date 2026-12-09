//! The markdown drawn inside an open card. Only paired inline markers acquire a
//! style. Everything else, including an unmatched opener, keeps its original text.
import { palette } from "./palette";
import { sendable, width, wrapSegs, type Seg, type Style } from "./text";

export interface MarkdownBlock {
  segs: Seg[];
  hang: number;
  hard: boolean;
  rule?: boolean;
}

const code = { fg: palette.cyan };
const dim = { fg: palette.dim };
type Emphasis = "bold" | "italic" | "strike";
interface Token {
  text: string;
  style?: Style;
  open?: Emphasis;
  close?: boolean;
}

// Match protected spans before standalone delimiter runs. Each alternative consumes
// its input as one token, so punctuation inside code and URLs stays literal.
const inlineSyntax = [
  /(?<!`)(?<ticks>`{1,2})(?!`)(?<code>[\s\S]+?)(?<!`)\k<ticks>(?!`)|`+/,
  /(?<image>!?)\[(?<label>[^\[\]\n]+)\]\((?<url>(?:[^\s()]|\([^\s()]*\))+)\)/,
  /(?<bare>\b(?:https?|ftp):\/\/[^\s<>]+)/,
  /<!--[^\n]*?-->|<(?<tag>[a-z][\w-]*)\b[^>\n]*>[^\n]*?<\/\k<tag>\s*>|<\/?[a-z][^>\n]*>/,
  /\\[\*`_~\[\]]|\*+|_+|~+/,
].map(pattern => pattern.source).join("|");
const word = /[\p{L}\p{N}\p{M}\uD800-\uDFFF]/u;
// A marker opens only at the start of a word and closes only at the end of one. Looser rules eat the
// stars of a glob (src/*.ts, **/*.test.ts), of a pointer and of arithmetic, and what is shown is then wrong.
const OPEN_BEFORE = /[\s(\[{"'“‘*_~]/;
const OPEN_AFTER = /[`(\[{"'“‘*_~<$#@]/;
const CLOSE_BEFORE = /[.,;:!?)\]}"'”’`*_~%>]/;
const CLOSE_AFTER = /[\s,;:!?)\]}"'”’*_~\-—…]/;

function inline(text: string, base: Style = {}, question = false): Seg[] {
  const tokens: Token[] = [];
  const pending: Token[] = [];
  const syntax = new RegExp(inlineSyntax, "gi");
  let end = 0;
  for (let match; (match = syntax.exec(text)); ) {
    const i = match.index;
    const raw = match[0];
    const groups = match.groups!;
    if (i > end) tokens.push({ text: text.slice(end, i) });
    end = syntax.lastIndex;
    if (groups.code !== undefined) {
      // A span fenced by two backticks may hold one; a space on both sides of it is the fence's.
      const inner = groups.ticks.length === 2 ? groups.code.replace(/^ ([\s\S]*) $/, "$1") : groups.code;
      tokens.push({ text: inner, style: code });
      continue;
    }
    if (groups.label !== undefined && !groups.image && !question) {
      for (const [t, style] of inline(groups.label)) tokens.push({ text: t, style });
      if (groups.label !== groups.url) tokens.push({ text: ` (${groups.url})`, style: dim });
      continue;
    }
    if (groups.bare) {
      // In **https://example.org** the final ** belongs to the surrounding text.
      const tail = /([*_~]+)$/.exec(raw)?.[1];
      if (tail && pending.some(t => tail.endsWith(t.text))) {
        end -= tail.length;
        syntax.lastIndex = end;
      }
      tokens.push({ text: text.slice(i, end) });
      continue;
    }
    if (raw[0] === "\\") {
      // An escaped marker is the character itself.
      tokens.push({ text: raw.slice(1) });
      continue;
    }
    const ch = raw[0];
    const before = text[i - 1] ?? "";
    const after = text[end] ?? "";
    const insideWord = (ch === "*" || ch === "_") && word.test(before) && word.test(after);
    const pathPart = ch === "_" && (/[\/\\]/.test(before + after) || (after === "." && word.test(text[end + 1] ?? "")));
    if (!"*_~".includes(ch) || raw.length > 3 || (ch === "~" && (question || raw.length !== 2)) || insideWord || pathPart) {
      tokens.push({ text: raw });
      continue;
    }
    const canOpen = (!before || OPEN_BEFORE.test(before)) && (word.test(after) || OPEN_AFTER.test(after));
    const canClose = !!before && (word.test(before) || CLOSE_BEFORE.test(before)) && (!after || CLOSE_AFTER.test(after) || (after === "." && !word.test(text[end + 1] ?? "")));
    let left = raw.length;
    if (canClose) {
      // Close inner styles first. A run of three may close italic and bold.
      while (left) {
        // A run closes an opener of its own length; only a run of three closes two (italic inside bold).
        const n = pending.findLastIndex(t => t.text[0] === ch && (t.text.length === left || (left === 3 && t.text.length < 3)));
        if (n < 0) break;
        const opener = pending[n];
        pending.length = n;
        opener.open = ch === "~" ? "strike" : opener.text.length === 2 ? "bold" : "italic";
        tokens.push({ text: "", close: true });
        left -= opener.text.length;
      }
    }
    while (left) {
      const count = Math.min(2, left);
      const token = { text: ch.repeat(count) };
      tokens.push(token);
      if (canOpen) {
        // A fresh opener of the same kind supersedes an unpaired one, which
        // stays literal. The pending stack has at most five distinct markers.
        const previous = pending.findIndex(t => t.text === token.text);
        if (previous >= 0) pending.splice(previous, 1);
        pending.push(token);
      }
      left -= count;
    }
  }
  if (end < text.length) tokens.push({ text: text.slice(end) });

  const segs: Seg[] = [];
  const styles = [base];
  for (const t of tokens) {
    const style = styles[styles.length - 1];
    if (t.open) styles.push({ ...style, [t.open]: true });
    else if (t.close) styles.pop();
    else segs.push([t.text, t.style ? { ...style, ...t.style } : style]);
  }
  return segs;
}

/** A question keeps its bold sentence, with only code and emphasis drawn inside. */
export function questionSegs(text: string): Seg[] {
  return sendable(text).split(/(\n[ \t]*\n)/).flatMap(part => inline(part, { bold: true }, true));
}

export function markdown(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = sendable(text).replaceAll("\t", " ").split("\n");
  const paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ segs: inline(paragraph.join("\n")), hang: 0, hard: false });
    paragraph.length = 0;
  };
  const add = (segs: Seg[], hang = 0, hard = false) => {
    flush();
    blocks.push({ segs, hang, hard });
  };
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const marker = /^(`{3,}|~{3,})(?: *([^\s`~]+))?$/.exec(trimmed);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2]) fence = "";
      else add([[line, code]], 0, true);
      continue;
    }
    if (marker) {
      flush();
      fence = marker[1];
      continue;
    }
    const heading = /^ {0,3}#{1,6}\s+(.*)$/.exec(line);
    const item = /^( *)([-*+]|\d+\.)( +)(.*)$/.exec(line);
    const quote = /^( *)> (.*)$/.exec(line);
    const rule = /^(---|\*\*\*|___)$/.test(trimmed);
    // Pipe tables (including ones without outer pipes) and HTML blocks stay literal.
    const table = line.includes("|") && /^\s*\|?\s*:?-+:?\s*\|[\s:|\-]*$/.test(lines[i + 1] ?? "");
    const html = /^<([a-z][\w-]*)(?=[\s/>])[^>]*>/i.exec(trimmed);
    if (table) {
      add([[line]]);
      while (i + 1 < lines.length && lines[i + 1].includes("|")) add([[lines[++i]]]);
    } else if (html || trimmed.startsWith("<!--")) {
      const tag = html?.[1].toLowerCase();
      const close = tag ? `</${tag}>` : "-->";
      add([[line]]);
      if (!html?.[0].endsWith("/>") && !/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag ?? "")) {
        while (!lines[i].toLowerCase().includes(close) && i + 1 < lines.length) add([[lines[++i]]]);
      }
    } else if (!trimmed || trimmed.startsWith("|")) add([[line]]);
    else if (rule) {
      flush();
      blocks.push({ segs: [["─", dim]], hang: 0, hard: false, rule: true });
    } else if (heading) add(inline(heading[1], { bold: true }));
    else if (item) {
      const prefix = item[1] + (item[2].endsWith(".") ? item[2] : "•") + item[3];
      add([[prefix], ...inline(item[4])], width(prefix));
    } else if (quote) add([[quote[1] + "│ ", dim], ...inline(quote[2], dim)], quote[1].length + 2);
    else paragraph.push(line);
  }
  flush();
  return blocks;
}

/** Wrap after the syntax is gone. Leave room for a wide glyph even in a deeply nested list. */
export function markdownRows(blocks: MarkdownBlock[], cells: number): Seg[][] {
  return blocks.flatMap((block): Seg[][] => {
    if (block.rule) return [[["─".repeat(Math.max(0, cells)), dim]]];
    const hang = Math.min(block.hang, Math.max(0, cells - 2));
    return wrapSegs(block.segs, cells, hang, block.hard);
  });
}
