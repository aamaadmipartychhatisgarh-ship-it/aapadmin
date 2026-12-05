// RICH TEXT for the Announcement page — the editor (TipTap) stores formatted text as a small JSON document; the same JSON
// is drawn by the on-page preview and by the PDF, so formatting is identical on screen, in the PDF and in print.
// Shared by client and server (no DOM / Node APIs).
//
// Document shape (a safe subset of TipTap's JSON):
//   { type: "doc", content: [block…] }
//   block  = paragraph { attrs: { textAlign, lineHeight, spaceBefore, spaceAfter, nowrap }, content: [inline…] }
//          | bulletList / orderedList { attrs: { start }, content: [listItem { content: [paragraph…] }] }
//   inline = text { text, marks: [bold | italic | underline | subscript | superscript |
//                                  textStyle { color, fontFamily, fontSize }] }
//          | hardBreak
// Fonts in fontFamily are the bundled families ("LF-<key>"); fontSize is "<n>px" (1px = 1pt on the A4 page).

const ALIGNS = ["left", "center", "right", "justify"];
export const LINE_HEIGHTS = [1, 1.15, 1.35, 1.5, 1.6, 2, 2.5, 3];
export const PARA_SPACINGS = [0, 2, 4, 6, 8, 12, 18, 24];
const hex = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
const clampNum = (v, lo, hi) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : null; };

export const isRichDoc = (x) => !!x && typeof x === "object" && x.type === "doc";
export const emptyDoc = () => ({ type: "doc", content: [{ type: "paragraph" }] });

// Plain text (with the older **bold** marker) → rich doc: every line becomes a paragraph.
export function textToDoc(str) {
  const lines = String(str ?? "").split("\n");
  return {
    type: "doc",
    content: lines.map((line) => {
      const content = [];
      String(line).split(/(\*\*[^*]+\*\*)/g).forEach((part) => {
        if (!part) return;
        if (/^\*\*[^*]+\*\*$/.test(part)) content.push({ type: "text", text: part.slice(2, -2), marks: [{ type: "bold" }] });
        else content.push({ type: "text", text: part });
      });
      return content.length ? { type: "paragraph", content } : { type: "paragraph" };
    }),
  };
}

// Rich doc (or plain string) → plain text (lines joined with \n).
export function docToText(doc) {
  if (!isRichDoc(doc)) return String(doc ?? "");
  const out = [];
  const inline = (nodes) => (nodes || []).map((n) => (n.type === "text" ? n.text : n.type === "hardBreak" ? "\n" : "")).join("");
  const walk = (blocks) => (blocks || []).forEach((b) => {
    if (b.type === "paragraph") out.push(inline(b.content));
    else if (b.type === "bulletList" || b.type === "orderedList") (b.content || []).forEach((li) => walk(li.content));
  });
  walk(doc.content);
  return out.join("\n");
}
export const docIsEmpty = (doc) => !docToText(doc).trim();

function cleanMarks(marks, fontKeys) {
  const out = [];
  for (const m of Array.isArray(marks) ? marks : []) {
    if (!m || typeof m !== "object") continue;
    if (["bold", "italic", "underline", "subscript", "superscript"].includes(m.type)) { if (!out.some((x) => x.type === m.type)) out.push({ type: m.type }); continue; }
    if (m.type === "textStyle") {
      const a = m.attrs || {}, attrs = {};
      if (hex(a.color)) attrs.color = a.color.toLowerCase();
      if (typeof a.fontFamily === "string" && fontKeys.includes(a.fontFamily.replace(/['"]/g, "").trim())) attrs.fontFamily = a.fontFamily.replace(/['"]/g, "").trim();
      const fs = clampNum(a.fontSize, 5, 72); if (fs) attrs.fontSize = `${fs}px`;
      if (Object.keys(attrs).length) out.push({ type: "textStyle", attrs });
    }
  }
  return out;
}
function cleanInline(nodes, fontKeys) {
  const out = [];
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n?.type === "text" && typeof n.text === "string" && n.text) {
      const marks = cleanMarks(n.marks, fontKeys);
      out.push(marks.length ? { type: "text", text: n.text.slice(0, 20000), marks } : { type: "text", text: n.text.slice(0, 20000) });
    } else if (n?.type === "hardBreak") out.push({ type: "hardBreak" });
  }
  return out;
}
function cleanPara(b, fontKeys) {
  const a = b?.attrs || {}, attrs = {};
  if (ALIGNS.includes(a.textAlign)) attrs.textAlign = a.textAlign;
  const lh = clampNum(a.lineHeight, 0.8, 4); if (lh) attrs.lineHeight = lh;
  const sb = clampNum(a.spaceBefore, 0, 72); if (sb) attrs.spaceBefore = sb;
  const sa = clampNum(a.spaceAfter, 0, 72); if (sa) attrs.spaceAfter = sa;
  if (a.nowrap === true) attrs.nowrap = true;        // Wrap text OFF for this line: one line, shrunk to fit the width
  const content = cleanInline(b?.content, fontKeys);
  const p = { type: "paragraph" };
  if (Object.keys(attrs).length) p.attrs = attrs;
  if (content.length) p.content = content;
  return p;
}
function cleanBlocks(blocks, fontKeys, depth = 0) {
  const out = [];
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (b?.type === "paragraph" || b?.type === "heading") out.push(cleanPara(b, fontKeys));
    else if ((b?.type === "bulletList" || b?.type === "orderedList") && depth < 4) {
      const items = (b.content || []).filter((li) => li?.type === "listItem").map((li) => {
        const inner = cleanBlocks(li.content, fontKeys, depth + 1);
        return { type: "listItem", content: inner.length ? inner : [{ type: "paragraph" }] };
      });
      if (!items.length) continue;
      const list = { type: b.type, content: items };
      if (b.type === "orderedList") { const st = clampNum(b.attrs?.start, 1, 9999); list.attrs = { start: st ? Math.trunc(st) : 1 }; }
      out.push(list);
    }
  }
  return out;
}
// Keep only the supported nodes / marks / attributes (stored documents and uploaded PDFs are untrusted input).
export function normalizeRichDoc(doc, fontKeys = []) {
  if (!isRichDoc(doc)) return textToDoc(doc);
  const content = cleanBlocks(doc.content, fontKeys);
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}
// Stored value of a rich field / table cell → rich doc (plain strings from older saves are converted).
export const toDoc = (v, fontKeys) => (isRichDoc(v) ? normalizeRichDoc(v, fontKeys) : textToDoc(v));
