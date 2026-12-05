import { renderToBuffer, Document, Page, View, Text, Image, Svg, Path, Line, Font } from "@react-pdf/renderer";
import React from "react";
import zlib from "zlib";
import path from "path";
import { existsSync } from "fs";
import {
  normalizeDocument, broomLines, blockStyle, boldRuns, FONTS, fontFamilyName,
  PAGE_W, PAGE_H, SWOOSH_ORANGE, SWOOSH_GREEN, GREY_ARC,
} from "@/lib/letterTemplates";

// Announcement / letterhead PDF — the same document object the editor previews. Every document PAGE starts a new PDF page
// drawn on the party letterhead (name, address, contact line, election symbol, saffron + green swooshes, grey arc, footer);
// a page whose content is longer than one sheet continues onto the next sheet with the same letterhead and the table
// heading repeated. Each text block uses its own font / size / bold / alignment; **word** in text = bold.
const h = React.createElement;
const BLUE = "#0B3A9A";
const isImg = (s) => typeof s === "string" && /^data:image\/(png|jpe?g);base64,/i.test(s);

// Register every bundled font family once (regular + bold). A missing file falls back to the default family.
const FONT_DIR = path.join(process.cwd(), "public", "fonts");
let fontsDone = false;
const available = new Set();
function ensureLetterFonts() {
  if (fontsDone) return;
  for (const f of FONTS) {
    const reg = path.join(FONT_DIR, f.regular), bold = path.join(FONT_DIR, f.bold);
    if (!existsSync(reg) || !existsSync(bold)) continue;
    try {
      Font.register({ family: fontFamilyName(f.key), fonts: [{ src: reg, fontWeight: 400 }, { src: bold, fontWeight: 700 }] });
      available.add(fontFamilyName(f.key));
    } catch (e) { console.error("[letter pdf] font", f.key, e?.message || e); }
  }
  Font.registerHyphenationCallback((word) => {
    if (word.length <= 28) return [word];
    const out = [];
    for (let i = 0; i < word.length; i += 20) out.push(word.slice(i, i + 20));
    return out;
  });
  fontsDone = true;
}
const fam = (f) => (available.has(f) ? f : available.has("LF-noto") ? "LF-noto" : "Helvetica");
const ts = (st, extra = {}) => ({ fontFamily: fam(st.family), fontSize: st.size, fontWeight: st.bold ? 700 : 400, ...extra });
// Text with **bold** runs.
const rich = (text, st, extra) => h(Text, { style: ts(st, extra) },
  ...boldRuns(text).map((r, i) => (r.b ? h(Text, { key: i, style: { fontWeight: 700 } }, r.t) : r.t)));

function Letterhead({ lh, base }) {
  return h(View, { fixed: true, style: { position: "absolute", top: 0, left: 0, width: PAGE_W, height: PAGE_H } },
    h(Svg, { width: PAGE_W, height: PAGE_H, viewBox: `0 0 ${PAGE_W} ${PAGE_H}`, style: { position: "absolute", top: 0, left: 0 } },
      h(Path, { d: GREY_ARC, fill: "#E6E7EA" }),
      h(Path, { d: SWOOSH_ORANGE, fill: "#FF7A00" }),
      h(Path, { d: SWOOSH_GREEN, fill: "#139A2E" }),
      h(Line, { x1: 18, y1: 788, x2: PAGE_W - 18, y2: 788, strokeWidth: 1.2, stroke: "#1F2A44" })),
    h(View, { style: { position: "absolute", top: 8, left: 20, width: 400 } },
      h(Text, { style: { fontFamily: base, fontSize: 22, fontWeight: 700, color: "#111" } }, lh.party_name),
      lh.address ? h(Text, { style: { fontFamily: base, fontSize: 7.5, color: "#222", marginTop: 1 } }, lh.address) : null,
      lh.contact ? h(Text, { style: { fontFamily: base, fontSize: 7.5, color: "#222", marginTop: 1 } }, lh.contact) : null),
    h(View, { style: { position: "absolute", top: 14, right: 16, width: 110, alignItems: "flex-end" } },
      isImg(lh.symbol_img)
        ? h(Image, { src: lh.symbol_img, style: { width: 70, height: 26, objectFit: "contain" } })
        : h(Svg, { width: 70, height: 21, viewBox: "0 0 100 30" }, ...broomLines().map(([x1, y1, x2, y2], i) => h(Line, { key: i, x1, y1, x2, y2, stroke: "#111", strokeWidth: i === 0 ? 2.4 : 0.8 }))),
      lh.symbol_label ? h(Text, { style: { fontFamily: base, fontSize: 6, color: "#222", marginTop: 3 } }, lh.symbol_label) : null),
    h(View, { style: { position: "absolute", top: 794, left: 20, width: PAGE_W - 40, alignItems: "center" } },
      lh.footer1 ? h(Text, { style: { fontFamily: base, fontSize: 7.5, color: "#333" } }, lh.footer1) : null,
      lh.footer2 ? h(Text, { style: { fontFamily: base, fontSize: 7.5, color: "#333", marginTop: 2 } }, lh.footer2) : null),
    h(Text, { style: { position: "absolute", top: 822, right: 22, fontFamily: base, fontSize: 6.5, color: "#888" }, render: ({ pageNumber, totalPages }) => (totalPages > 1 ? `Page ${pageNumber} / ${totalPages}` : "") }));
}

const JUSTIFY = { left: "flex-start", center: "center", right: "flex-end" };

function TitleBadge({ text, st }) {
  const lines = st.align === "center";
  return h(View, { style: { flexDirection: "row", alignItems: "center", justifyContent: JUSTIFY[st.align] || "center", marginTop: 14 } },
    lines ? h(View, { style: { width: 90, height: 1.2, backgroundColor: BLUE } }) : null,
    h(View, { style: { backgroundColor: BLUE, borderRadius: 5, paddingHorizontal: 14, paddingVertical: 2, marginHorizontal: lines ? 6 : 0 } },
      h(Text, { style: ts(st, { color: "#fff" }) }, text)),
    lines ? h(View, { style: { width: 90, height: 1.2, backgroundColor: BLUE } }) : null);
}

function Table({ doc, page }) {
  const cols = page.columns;
  const serialW = 0.9;
  const hs = blockStyle(doc, "table_head"), cs = blockStyle(doc, "table");
  // Each cell is a bordered View holding its Text: the border never depends on the text (an empty cell in some fonts
  // collapsed and lost its border when the border sat on the Text itself).
  const box = (flex, last, color, key, text, textStyle) => h(View, { key, style: { flex, borderRightWidth: last ? 0 : 0.8, borderColor: color, paddingVertical: 3, paddingHorizontal: 4, justifyContent: "center" } },
    h(Text, { style: textStyle }, text === "" || text == null ? "\u00A0" : text));
  const head = h(View, { fixed: true, style: { flexDirection: "row", backgroundColor: BLUE, borderWidth: 0.8, borderColor: "#111" } },
    page.serial ? box(serialW, cols.length === 0, "#fff", "s", page.serial_label, ts(hs, { color: "#fff", textAlign: "center" })) : null,
    ...cols.map((c, i) => box(c.width, i === cols.length - 1, "#fff", i, c.label, ts(hs, { color: "#fff", textAlign: hs.align }))));
  const rows = page.rows.map((r, ri) => h(View, { key: ri, wrap: false, style: { flexDirection: "row", borderLeftWidth: 0.8, borderRightWidth: 0.8, borderBottomWidth: 0.8, borderColor: "#111", minHeight: 18 } },
    page.serial ? box(serialW, cols.length === 0, "#111", "s", String(ri + 1), ts(cs, { textAlign: "center", fontWeight: 700 })) : null,
    ...cols.map((c, i) => box(c.width, i === cols.length - 1, "#111", i, r[i] || "", ts(cs, { textAlign: cs.align })))));
  return h(View, { style: { marginTop: 14, marginHorizontal: 8 } }, head, ...rows);
}

function PageContent({ doc, page }) {
  const st = (k) => blockStyle(doc, k);
  const body = st("body");
  const field = (label, value, align) => h(View, { style: { flexDirection: "row", alignItems: "flex-end", justifyContent: align } },
    h(Text, { style: ts(body, { fontSize: 10.5, fontWeight: 700 }) }, `${label} : `),
    h(View, { style: { borderBottomWidth: 0.8, borderColor: "#111", minWidth: 110, paddingHorizontal: 2 } }, h(Text, { style: ts(body, { fontSize: 10, fontWeight: 400 }) }, value || " ")));
  const sig = st("signature");
  const copy = doc.copy_to.filter((x) => x.trim());
  const cst = st("copy_to");
  return [
    page.show_ref ? h(View, { key: "ref", style: { flexDirection: "row", justifyContent: "space-between", marginTop: 6 } }, field("Ref. No.", doc.ref_no, "flex-start"), field("Dated", doc.dated, "flex-end")) : null,
    page.title ? h(TitleBadge, { key: "title", text: page.title, st: st("title") }) : null,
    page.subtitle ? h(Text, { key: "sub", style: ts(st("subtitle"), { textAlign: st("subtitle").align, marginTop: 8 }) }, page.subtitle) : null,
    page.show_to && page.to ? h(View, { key: "to", style: { marginTop: 14 } }, rich(page.to, st("to"), { textAlign: st("to").align, lineHeight: 1.5 })) : null,
    page.show_subject && page.subject ? h(View, { key: "subj", style: { marginTop: 10 } }, rich(`विषय : ${page.subject}`, st("subject"), { textAlign: st("subject").align })) : null,
    page.show_body && page.body ? h(View, { key: "body", style: { marginTop: 12 } }, rich(page.body, body, { textAlign: body.align, lineHeight: 1.6 })) : null,
    page.show_table && page.columns.length ? h(Table, { key: "table", doc, page }) : null,
    page.show_signature ? h(View, { key: "sig", wrap: false, style: { marginTop: 40, alignItems: doc.signature_align === "right" ? "flex-end" : "flex-start" } },
      h(View, { style: { alignItems: "center", width: 150 } },
        isImg(doc.signature_img) ? h(Image, { src: doc.signature_img, style: { width: 120, height: 42, objectFit: "contain" } }) : h(View, { style: { height: 42 } }),
        doc.signatory_name ? h(Text, { style: ts(sig, { marginTop: 4, textAlign: "center" }) }, doc.signatory_name) : null,
        doc.signatory_designation ? h(Text, { style: ts(sig, { textAlign: "center" }) }, doc.signatory_designation) : null)) : null,
    page.show_copy_to && copy.length ? h(View, { key: "copy", wrap: false, style: { marginTop: 18 } },
      h(Text, { style: ts(cst, { fontSize: cst.size + 1, fontWeight: 700, textAlign: cst.align }) }, doc.copy_to_label),
      ...copy.map((x, i) => h(View, { key: i, style: { marginTop: 1.5 } }, rich(`${i + 1}. ${x}`, cst, { textAlign: cst.align })))) : null,
  ];
}

// EDITABLE PDF: the exported PDF carries the whole document (gzip + base64, behind the marker "AAPDOC1:") in its
// Keywords field, so uploading that PDF back on the Announcement page reopens it fully editable. Plain viewers ignore it.
export const EMBED_MARKER = "AAPDOC1:";
export function embedPayload(doc) {
  return EMBED_MARKER + zlib.gzipSync(Buffer.from(JSON.stringify({ v: 2, doc }), "utf8")).toString("base64");
}
// The document inside an uploaded PDF, or null when the PDF was not exported from this page (or was re-saved elsewhere).
export function extractEmbeddedDoc(buffer) {
  const m = Buffer.from(buffer).toString("latin1").match(/AAPDOC1:([A-Za-z0-9+/=]+)/);
  if (!m) return null;
  try {
    const parsed = JSON.parse(zlib.gunzipSync(Buffer.from(m[1], "base64")).toString("utf8"));
    return parsed && typeof parsed.doc === "object" ? normalizeDocument(parsed.doc) : null;
  } catch { return null; }
}

function LetterDocument({ doc }) {
  const base = fam(fontFamilyName(doc.font));
  const first = doc.pages[0] || {};
  return h(Document, { title: String(first.title || first.subject || "Announcement"), author: doc.letterhead.party_name, creator: "AAP Admin · Announcement", keywords: embedPayload(doc) },
    ...doc.pages.map((page, i) => h(Page, { key: i, size: "A4", style: { fontFamily: base, paddingTop: 122, paddingBottom: 66, paddingHorizontal: 38, color: "#111" } },
      h(Letterhead, { lh: doc.letterhead, base: fam("LF-noto") }),   // letterhead = fixed branding, always the default font
      ...PageContent({ doc, page }).filter(Boolean))));
}

export async function buildLetterPdf(input) {
  ensureLetterFonts();
  const doc = normalizeDocument(input);
  return renderToBuffer(h(LetterDocument, { doc }));
}
