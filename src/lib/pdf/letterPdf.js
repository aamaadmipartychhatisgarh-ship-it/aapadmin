import { ensureStdFonts } from "@/lib/pdf/stdFonts";
import { Document, Page, View, Text, Image, Svg, Path, Line, Rect, Ellipse, Font } from "@react-pdf/renderer";
import { renderToBuffer } from "@/lib/pdf/render";
import React from "react";
import zlib from "zlib";
import path from "path";
import { existsSync } from "fs";
import { isRichDoc, textToDoc, docToText } from "@/lib/richText";
import { contactPhotoMap } from "@/lib/contactPhotos";
import { photoToDataUri } from "@/lib/photoDataUri";
import {
  nameColumnIndex, rowPhotoFor, rowShade, textOn, serialFlex, serialNeed, SERIAL_PAD, normalizeDocument, broomLines, blockStyle, resolveTextStyle, letterheadBase, pageFit, normalizePageLayout, refSlots, refBase, TITLE_LINE_W, CONTENT_W, titleAvail, boldRuns, FONTS, fontFamilyName, headerMetrics, rowCells, ITALIC_FAMILY, ITALIC_FONT,
  PAGE_W, PAGE_H, SWOOSH_ORANGE, SWOOSH_GREEN, GREY_ARC, coveredSigGeometry,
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
const BROOM_FILE = path.join(process.cwd(), "public", "letter", "broom.png");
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
  try {
    const ir = path.join(FONT_DIR, ITALIC_FONT.regular), ib = path.join(FONT_DIR, ITALIC_FONT.bold);
    if (existsSync(ir) && existsSync(ib)) {
      Font.register({ family: ITALIC_FAMILY, fonts: [{ src: ir, fontWeight: 400 }, { src: ib, fontWeight: 700 }] });
      available.add(ITALIC_FAMILY);
    }
  } catch (e) { console.error("[letter pdf] italic font", e?.message || e); }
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

// ---- Rich text (TipTap JSON → PDF) — every run keeps its own bold / italic / underline / sub- & superscript / colour /
// font / size; every paragraph its own alignment, line spacing and paragraph spacing; bullet and numbered lists.
function runStyle(marks, st, scale = 1) {
  const out = {};
  let italic = false, shift = null;
  for (const m of marks || []) {
    if (m.type === "bold") out.fontWeight = 700;
    else if (m.type === "italic") italic = true;
    else if (m.type === "underline") out.textDecoration = "underline";
    else if (m.type === "subscript") shift = "sub";
    else if (m.type === "superscript") shift = "super";
    else if (m.type === "textStyle") {
      const a = m.attrs || {};
      if (a.color) out.color = a.color;
      if (a.fontFamily) out.fontFamily = fam(a.fontFamily);
      if (a.fontSize) out.fontSize = Number.parseFloat(a.fontSize);
    }
  }
  if (italic) out.fontFamily = fam(ITALIC_FAMILY);
  if (shift) { out.verticalAlign = shift; out.fontSize = (out.fontSize || st.size) * 0.65; }
  if (scale !== 1) out.fontSize = (out.fontSize || st.size) * scale;
  return out;
}
const inlineRuns = (nodes, st, scale) => (nodes || []).map((n, i) => (n.type === "hardBreak" ? "\n" : h(Text, { key: i, style: runStyle(n.marks, st, scale) }, n.text)));

// ---- Text measuring (Wrap text OFF) — the real font files, so a one-line paragraph is shrunk exactly enough to fit.
const FONT_FILES = Object.fromEntries([
  ...FONTS.map((f) => [fontFamilyName(f.key), { 400: f.regular, 700: f.bold }]),
  [ITALIC_FAMILY, { 400: ITALIC_FONT.regular, 700: ITALIC_FONT.bold }],
]);
// fontkit is loaded on first use (buildLetterPdf); if it cannot load, widths fall back to an estimate and the PDF is
// still produced.
let fkOpen = null;
async function loadFontkit() {
  if (fkOpen !== null) return;
  try { const m = await import("fontkit"); fkOpen = m.openSync || m.default?.openSync || false; }
  catch (e) { console.error("[letter pdf] fontkit unavailable, estimating widths:", e?.message || e); fkOpen = false; }
}
const fontCache = new Map();
function measureFont(family, bold) {
  const files = FONT_FILES[family] || FONT_FILES["LF-noto"];
  const file = files[bold ? 700 : 400];
  if (!fontCache.has(file)) {
    try { fontCache.set(file, fkOpen ? fkOpen(path.join(FONT_DIR, file)) : null); } catch { fontCache.set(file, null); }
  }
  return fontCache.get(file);
}
function textWidth(text, family, bold, size) {
  const f = measureFont(family, bold);
  if (!f) return String(text).length * size * 0.55;
  try { return (f.layout(String(text)).advanceWidth / f.unitsPerEm) * size; } catch { return String(text).length * size * 0.55; }
}
// Width of a paragraph's widest line at scale 1.
function paraWidth(nodes, st, prefix) {
  let line = 0, widest = 0;
  if (prefix) line += textWidth(prefix, st.family, true, st.size);
  for (const n of nodes || []) {
    if (n.type === "hardBreak") { widest = Math.max(widest, line); line = 0; continue; }
    const marks = n.marks || [];
    const tsm = marks.find((m) => m.type === "textStyle")?.attrs || {};
    const italic = marks.some((m) => m.type === "italic");
    const shifted = marks.some((m) => m.type === "subscript" || m.type === "superscript");
    const family = italic ? ITALIC_FAMILY : tsm.fontFamily || st.family;
    const size = (Number.parseFloat(tsm.fontSize) || st.size) * (shifted ? 0.65 : 1);
    line += textWidth(n.text, family, st.bold || marks.some((m) => m.type === "bold"), size);
  }
  return Math.max(widest, line);
}

// ---- One element's own text style (Ref. No., Dated, Title, Heading, table heading, SRL numbers, letterhead lines).
// rs = resolveTextStyle(...) → { family, size, bold, italic, underline, color, align, wrap }.
const rsFamily = (rs) => (rs.italic ? ITALIC_FAMILY : rs.family);
const sts = (rs, size, extra = {}) => ({
  fontFamily: fam(rsFamily(rs)), fontSize: size ?? rs.size, fontWeight: rs.bold ? 700 : 400,
  ...(rs.underline ? { textDecoration: "underline" } : {}), ...(rs.color ? { color: rs.color } : {}), ...extra,
});
const widest = (text, rs, size) => Math.max(0, ...String(text ?? "").split("\n").map((l) => textWidth(l, rsFamily(rs), rs.bold, size)));
// Wrap OFF → the size that keeps the text on one line inside `avail` points (never cut off). Wrap ON → the set size.
function fitSize(text, rs, avail) {
  if (rs.wrap || !avail) return rs.size;
  const w = widest(text, rs, rs.size);
  return w > avail ? Math.max(2, (rs.size * avail) / w * 0.995) : rs.size;
}
function SText({ text, rs, avail, style }) {
  return h(Text, { style: { ...sts(rs, fitSize(text, rs, avail)), textAlign: rs.align, ...style } }, text);
}

// avail = width the text can use (points). nowrapAll = Wrap text OFF for every line (a table cell set to no-wrap).
function richBlocks(doc, st, { lineHeight = 1.4, prefix = null, avail = 519, nowrapAll = false } = {}) {
  let first = true;
  const para = (b, key, width) => {
    const a = b.attrs || {};
    const pre = first && prefix ? prefix : null;
    first = false;
    // Wrap text OFF: keep the line on one line and shrink it to the available width (never cut off / overflowing).
    let scale = 1;
    if (a.nowrap || nowrapAll) {
      const need = paraWidth(b.content, st, pre);
      if (need > width * 0.97) scale = Math.max(0.2, (width * 0.97) / need);
    }
    const runs = inlineRuns(b.content, st, scale);
    if (pre) runs.unshift(h(Text, { key: "pre", style: { fontWeight: 700 } }, pre));
    // A bigger word in the paragraph must make its lines taller (the PDF engine sizes lines from the paragraph's own font
    // size only — a larger run would overflow into the next paragraph).
    let maxSize = st.size;
    for (const n of b.content || []) {
      const shifted = (n.marks || []).some((m) => m.type === "subscript" || m.type === "superscript");
      const fsMark = (n.marks || []).find((m) => m.type === "textStyle" && m.attrs?.fontSize);
      if (fsMark && !shifted) maxSize = Math.max(maxSize, Number.parseFloat(fsMark.attrs.fontSize) || 0);
    }
    const lh = (a.lineHeight || lineHeight) * (maxSize / st.size);
    return h(Text, { key, style: ts(st, { fontSize: st.size * scale, textAlign: a.textAlign || st.align, lineHeight: lh, marginTop: a.spaceBefore || 0, marginBottom: a.spaceAfter || 0 }) },
      ...(runs.length ? runs : ["\u00A0"]));
  };
  const blocks = (list, depth, width) => (list || []).map((b, i) => {
    if (b.type === "paragraph") return para(b, i, width);
    const ordered = b.type === "orderedList";
    const start = ordered ? (b.attrs?.start || 1) : 1;
    const indent = (depth ? 12 : 4) + (ordered ? 18 : 12);
    return h(View, { key: i, style: { marginLeft: depth ? 12 : 4 } },
      ...(b.content || []).map((li, j) => h(View, { key: j, wrap: false, style: { flexDirection: "row" } },
        h(Text, { style: ts(st, { width: ordered ? 18 : 12, lineHeight, fontWeight: 400 }) }, ordered ? `${start + j}.` : depth % 2 ? "◦" : "•"),
        h(View, { style: { flexGrow: 1, flexShrink: 1, flexBasis: 0 } }, ...blocks(li.content, depth + 1, width - indent)))));
  });
  return blocks(doc?.content, 0, avail);
}

// Signatures — up to 5 on ONE line, never split across sheets. Arrangement (spread evenly / left / centre / right),
// gap and top space for the row; each signature has its own alignment, optional fixed width and a fine nudge.
function Signatures({ doc }) {
  const L = doc.sig_layout, sigs = doc.signatures || [];
  if (!sigs.length) return null;
  const st = blockStyle(doc, "signature");
  const just = { left: "flex-start", center: "center", right: "flex-end", spread: "space-between" }[L.arrange] || "flex-start";
  const AI = { left: "flex-start", center: "center", right: "flex-end" };
  return h(View, { wrap: false, style: { marginTop: L.margin_top, flexDirection: "row", justifyContent: just, alignItems: "flex-start" } },
    ...sigs.map((g, i) => {
      const slot = g.width ? { width: g.width } : L.arrange === "spread" ? { flexGrow: 1, flexShrink: 1, flexBasis: 0 } : { width: 150 };
      return h(View, { key: i, style: { ...slot, marginLeft: i ? L.gap : 0, alignItems: AI[g.align] || "center", position: "relative", left: g.dx, top: g.dy } },
        isImg(g.img) && L.area === "box" && L.img_pos === "covered"
          // Signature fixed in the centre of the grey box, covered by it (≈5% shows at each side) unless "Show signature".
          ? (() => { const G = coveredSigGeometry(L, g.ar); return h(View, { style: { position: "relative", width: G.W, height: G.boxH, backgroundColor: L.box_color || "#e5e7eb", borderRadius: 3 } },
              h(Image, { src: g.img, style: { position: "absolute", left: G.left, top: G.top, width: G.imgW, height: G.imgH, objectFit: "contain" } }),
              L.reveal ? null : h(View, { style: { position: "absolute", left: 0, top: 0, width: G.W, height: G.boxH, backgroundColor: L.box_color || "#e5e7eb", borderRadius: 3 } })); })()
        : isImg(g.img) ? h(Image, { src: g.img, style: { width: "100%", maxWidth: 140, height: L.img_h, objectFit: "contain" } })
          // No image yet: the signature area prints too (box / line), so it can be signed by hand after printing.
          : L.area === "box" ? h(View, { style: { width: "100%", maxWidth: 120, height: L.img_h, backgroundColor: L.box_color || "#e5e7eb", borderRadius: 3 } })
            : L.area === "line" ? h(View, { style: { width: "100%", maxWidth: 120, height: L.img_h, borderBottomWidth: 0.8, borderColor: "#374151" } })
              : h(View, { style: { height: L.img_h } }),
        g.name ? h(Text, { style: ts(st, { marginTop: 4, textAlign: g.align }) }, g.name) : null,
        g.designation ? h(Text, { style: ts(st, { textAlign: g.align }) }, g.designation) : null);
    }));
}

function Symbol({ lh, base, align = "flex-end", width = 110 }) {
  const rs = lhStyle(lh, "symbol_label", base);
  return h(View, { style: { alignItems: align } },
    isImg(lh.symbol_img)
      ? h(Image, { src: lh.symbol_img, style: { width: 70, height: 26, objectFit: "contain" } })
      : existsSync(BROOM_FILE)
        ? h(Image, { src: BROOM_FILE, style: { width: 76, height: 24, objectFit: "contain" } })   // the party's broom symbol (public/letter/broom.png)
        : h(Svg, { width: 70, height: 21, viewBox: "0 0 100 30" }, ...broomLines().map(([x1, y1, x2, y2], i) => h(Line, { key: i, x1, y1, x2, y2, stroke: "#111", strokeWidth: i === 0 ? 2.4 : 0.8 }))),
    lh.symbol_label ? h(SText, { text: lh.symbol_label, rs, avail: width, style: { marginTop: 3, textAlign: rs.align === "left" ? undefined : rs.align } }) : null);
}

// A letterhead line's own style (size, bold, colour, wrap…), on top of the design's base.
const lhStyle = (lh, key, base) => resolveTextStyle({ ...letterheadBase(lh, key), family: base }, lh.text_styles?.[key]);

// The letterhead drawn on every sheet, in the chosen design.
function Letterhead({ lh, base }) {
  const L = lh.layout;
  const m = headerMetrics(lh);
  // key = which letterhead line (its own style); width = the space the line has (Wrap OFF shrinks it to fit).
  const t = (txt, key, width, style = {}) => {
    if (!txt) return null;
    const rs = lhStyle(lh, key, base);
    const own = lh.text_styles?.[key]?.align;
    return h(SText, { text: txt, rs, avail: width, style: { ...style, textAlign: own || style.textAlign || "left" } });
  };
  const bg = [];
  if (lh.show_arc && L !== "none") bg.push(h(Path, { key: "arc", d: GREY_ARC, fill: "#E6E7EA" }));
  if (L === "classic") bg.push(h(Path, { key: "o", d: SWOOSH_ORANGE, fill: lh.color_a }), h(Path, { key: "g", d: SWOOSH_GREEN, fill: lh.color_b }));
  if (L === "centered") bg.push(h(Rect, { key: "o", x: 0, y: 88, width: PAGE_W, height: 6, fill: lh.color_a }), h(Rect, { key: "g", x: 0, y: 96, width: PAGE_W, height: 6, fill: lh.color_b }));
  if (L === "minimal") bg.push(h(Rect, { key: "o", x: 20, y: 70, width: PAGE_W - 40, height: 2.2, fill: lh.color_a }), h(Rect, { key: "g", x: 20, y: 74, width: PAGE_W - 40, height: 1, fill: lh.color_b }));
  const footerY = PAGE_H - m.bottom + 6;
  if (lh.show_footer && !lh.footer_img) bg.push(h(Line, { key: "fl", x1: 18, y1: footerY, x2: PAGE_W - 18, y2: footerY, strokeWidth: 1.2, stroke: "#1F2A44" }));
  let head = null;
  if (L === "classic") {
    head = [
      h(View, { key: "n", style: { position: "absolute", top: 8, left: 20, width: 400 } },
        t(lh.party_name, "party_name", 400), t(lh.address, "address", 400, { marginTop: 1 }), t(lh.contact, "contact", 400, { marginTop: 1 })),
      h(View, { key: "s", style: { position: "absolute", top: 14, right: 16, width: 110 } }, h(Symbol, { lh, base, width: 110 })),
    ];
  } else if (L === "centered") {
    head = [
      h(View, { key: "n", style: { position: "absolute", top: 10, left: 90, width: PAGE_W - 180, alignItems: "center" } },
        t(lh.party_name, "party_name", PAGE_W - 180, { textAlign: "center" }), t(lh.address, "address", PAGE_W - 180, { marginTop: 2, textAlign: "center" }), t(lh.contact, "contact", PAGE_W - 180, { marginTop: 1, textAlign: "center" })),
      h(View, { key: "s", style: { position: "absolute", top: 16, right: 16, width: 80 } }, h(Symbol, { lh, base, width: 80 })),
    ];
  } else if (L === "minimal") {
    head = [
      h(View, { key: "n", style: { position: "absolute", top: 10, left: 20, width: 420 } },
        t(lh.party_name, "party_name", 420), t([lh.address, lh.contact].filter(Boolean).join("  ·  "), "address", 420, { marginTop: 2 })),
      h(View, { key: "s", style: { position: "absolute", top: 10, right: 16, width: 110 } }, h(Symbol, { lh, base, width: 110 })),
    ];
  } else if (L === "image" && isImg(lh.header_img)) {
    head = h(Image, { src: lh.header_img, style: { position: "absolute", top: 0, left: 0, width: PAGE_W, height: m.imgH, objectFit: "fill" } });
  }
  let foot = null;
  if (lh.show_footer) {
    foot = isImg(lh.footer_img)
      ? h(Image, { src: lh.footer_img, style: { position: "absolute", top: PAGE_H - m.fImgH, left: 0, width: PAGE_W, height: m.fImgH, objectFit: "fill" } })
      : h(View, { style: { position: "absolute", top: footerY + 6, left: 20, width: PAGE_W - 40, alignItems: "center" } },
        t(lh.footer1, "footer1", PAGE_W - 40, { textAlign: "center", width: PAGE_W - 40 }), t(lh.footer2, "footer2", PAGE_W - 40, { marginTop: 2, textAlign: "center", width: PAGE_W - 40 }));
  }
  return h(View, { fixed: true, style: { position: "absolute", top: 0, left: 0, width: PAGE_W, height: PAGE_H } },
    h(Svg, { width: PAGE_W, height: PAGE_H, viewBox: `0 0 ${PAGE_W} ${PAGE_H}`, style: { position: "absolute", top: 0, left: 0 } }, ...bg),
    ...(Array.isArray(head) ? head : [head]), foot,
    h(Text, { style: { position: "absolute", top: PAGE_H - 14, right: 22, fontFamily: base, fontSize: 6.5, color: "#888" }, render: ({ pageNumber, totalPages }) => (totalPages > 1 ? `Page ${pageNumber} / ${totalPages}` : "") }));
}

// Photos & shapes placed on a page (absolute, in page points).
function Items({ items }) {
  return items.map((it, i) => {
    const pos = { position: "absolute", left: it.x, top: it.y, width: it.w, height: it.h, opacity: it.opacity };
    // "No fill" = white at 0 opacity ("none" turned black inside the front layer).
    const fillProps = it.fill === "transparent" ? { fill: "#FFFFFF", fillOpacity: 0 } : { fill: it.fill };
    const strokeProps = it.sw ? { stroke: it.stroke, strokeWidth: it.sw } : { stroke: "#FFFFFF", strokeOpacity: 0, strokeWidth: 0 };
    if (it.type === "image") {
      return h(Image, { key: i, src: it.src, style: { ...pos, objectFit: it.fit, borderRadius: it.radius, borderWidth: it.sw, borderColor: it.stroke } });
    }
    if (it.type === "line") {
      return h(Svg, { key: i, style: pos, width: it.w, height: it.h, viewBox: `0 0 ${it.w} ${it.h}` },
        h(Line, { x1: 0, y1: it.h / 2, x2: it.w, y2: it.h / 2, stroke: it.stroke, strokeWidth: Math.max(0.5, it.sw) }));
    }
    const half = it.sw / 2;
    const shape = it.type === "ellipse"
      ? h(Ellipse, { cx: it.w / 2, cy: it.h / 2, rx: Math.max(1, it.w / 2 - half), ry: Math.max(1, it.h / 2 - half), ...fillProps, ...strokeProps })
      : h(Rect, { x: half, y: half, width: Math.max(1, it.w - it.sw), height: Math.max(1, it.h - it.sw), rx: it.radius, ry: it.radius, ...fillProps, ...strokeProps });
    return h(View, { key: i, style: pos },
      h(Svg, { style: { position: "absolute", top: 0, left: 0 }, width: it.w, height: it.h, viewBox: `0 0 ${it.w} ${it.h}` }, shape),
      it.text ? h(View, { style: { position: "absolute", top: 0, left: 0, width: it.w, height: it.h, justifyContent: "center", paddingHorizontal: 6 } },
        h(Text, { style: { fontFamily: fam("LF-noto"), fontSize: it.size, fontWeight: it.bold ? 700 : 400, color: it.color, textAlign: it.align } }, it.text)) : null);
  });
}

const JUSTIFY = { left: "flex-start", center: "center", right: "flex-end" };

// Title heading — its own background / text colour (doc.title_bg / title_color), independent of the table headings.
// rs = this page's own title style; Wrap OFF keeps the title on one line (shrunk to fit), ON wraps it inside the badge.
function TitleBadge({ text, rs, bg = BLUE }) {
  const lines = rs.align === "center";
  const avail = titleAvail(rs.align);
  return h(View, { style: { flexDirection: "row", alignItems: "center", justifyContent: JUSTIFY[rs.align] || "center", marginTop: 14 } },
    lines ? h(View, { style: { width: 90, height: 1.2, backgroundColor: bg } }) : null,
    h(View, { style: { backgroundColor: bg, borderRadius: 5, paddingHorizontal: 14, paddingVertical: 2, marginHorizontal: lines ? 6 : 0, maxWidth: avail + 28 } },
      h(SText, { text, rs, avail, style: { textAlign: "center" } })),
    lines ? h(View, { style: { width: 90, height: 1.2, backgroundColor: bg } }) : null);
}

// One table of the page (a page can have several). Its heading uses the table's own colours; the heading repeats at the
// top of every sheet this table continues onto (it is "fixed" inside the table's own box).
// Contact photo beside a name in a table (points) — the same size as the editor preview (LetterEditor PHOTO_*).
const PHOTO_W = 22, PHOTO_H = 26, PHOTO_GAP = 4;
function Table({ doc, table: page }) {
  const cols = page.columns;
  // Srl. No. width: fit / 1x / 2x, the same maths as the editor (fit = the widest number or heading word, measured here).
  const hsW = resolveTextStyle({ ...blockStyle(doc, "table_head"), color: page.head_color || "#fff", wrap: true }, page.head_style);
  const ssW = resolveTextStyle({ ...blockStyle(doc, "table"), bold: true, align: "center", wrap: false }, page.serial_style);
  const serialW = serialFlex(page, (t) => serialNeed(t, (txt, rs) => textWidth(txt, rsFamily(rs), rs.bold, rs.size), hsW, ssW));
  const cs = blockStyle(doc, "table");
  // This table's own heading style and SRL-number style (each SRL number can also have its own size).
  const hs = resolveTextStyle({ ...blockStyle(doc, "table_head"), color: page.head_color || "#fff", wrap: true }, page.head_style);
  const ss = resolveTextStyle({ ...cs, bold: true, align: "center", wrap: false }, page.serial_style);
  // Each cell is a bordered View holding its Text: the border never depends on the text (an empty cell in some fonts
  // collapsed and lost its border when the border sat on the Text itself).
  // Cell text width = the table width × the cell's share of the columns, minus padding and border.
  const tableW = PAGE_W - 2 * 38 - 16;
  const totalFlex = (page.serial ? serialW : 0) + cols.reduce((a, x) => a + x.width, 0) || 1;
  const cellAvail = (flex) => Math.max(10, (tableW * flex) / totalFlex - 9);
  const srlAvail = Math.max(4, (tableW * serialW) / totalFlex - 2 * SERIAL_PAD - 0.8);   // the narrow Srl. No. cells
  // photo = the row person's contact photo (data URI) for the Name cell: drawn at a fixed size on the left of the name, which
  // takes the rest of the cell (its text width is reduced by the photo, so nothing overlaps).
  const box = (flex, last, color, key, text, textStyle, bg, nowrap, photo = null) => {
    const avail = cellAvail(flex) - (photo ? PHOTO_W + PHOTO_GAP : 0);
    const inner = isRichDoc(text) || (nowrap && text)
      ? h(View, photo ? { style: { flex: 1 } } : null, ...richBlocks(isRichDoc(text) ? text : textToDoc(text), cs, { lineHeight: 1.3, avail, nowrapAll: !!nowrap }))
      : h(Text, { style: photo ? { ...textStyle, flex: 1 } : textStyle }, text === "" || text == null ? "\u00A0" : text);
    return h(View, { key, style: { flex, borderRightWidth: last ? 0 : 0.8, borderColor: color, paddingVertical: 3, paddingHorizontal: key === "s" ? SERIAL_PAD : 4, justifyContent: "center", ...(bg ? { backgroundColor: bg } : {}) } },
      photo
        ? h(View, { style: { flexDirection: "row", alignItems: "center" } },
          h(Image, { src: photo, style: { width: PHOTO_W, height: PHOTO_H, objectFit: "cover", borderRadius: 2, marginRight: PHOTO_GAP } }), inner)
        : inner);
  };
  const nameCol = nameColumnIndex(page);
  const photoOf = (ri) => { const e = rowPhotoFor(page, ri); return e ? (doc._photos?.get(Number(e.contact_id)) || null) : null; };
  const hb = page.head_bg || BLUE, hc = page.head_color || "#fff";
  const hText = (text, flex, align) => sts(hs, fitSize(text, hs, cellAvail(flex)), { textAlign: align });
  const head = h(View, { fixed: true, style: { flexDirection: "row", backgroundColor: hb, borderWidth: 0.8, borderColor: "#111" } },
    page.serial ? box(serialW, cols.length === 0, hc, "s", page.serial_label, sts(hs, Math.min(...String(page.serial_label || " ").split(/\s+/).filter(Boolean).concat(" ").map((w) => fitSize(w, { ...hs, wrap: false }, srlAvail))), { textAlign: "center" })) : null,
    ...cols.map((c, i) => box(c.width, i === cols.length - 1, hc, i, c.label, hText(c.label, c.width, hs.align))));
  const srl = (ri) => { const r = { ...ss, size: page.serial_sizes?.[ri] ?? ss.size }; return sts(r, fitSize(String(ri + 1), r, srlAvail), { textAlign: r.align }); };
  // Merged cells span several columns (their width = the columns' widths added up); text wraps inside every cell.
  const rows = page.rows.map((r, ri) => h(View, { key: ri, wrap: false, style: { flexDirection: "row", borderLeftWidth: 0.8, borderRightWidth: 0.8, borderBottomWidth: 0.8, borderColor: "#111", minHeight: 18, backgroundColor: rowShade(ri) } },
    page.serial ? box(serialW, cols.length === 0, "#111", "s", String(ri + 1), srl(ri)) : null,
    ...rowCells(page.merges, ri, cols.length).map(({ c, n }) => {
      const w = cols.slice(c, c + n).reduce((a, x) => a + x.width, 0);
      return box(w, c + n - 1 === cols.length - 1, "#111", c, r[c] || "", ts(cs, { textAlign: cs.align }), page.cell_bg[`${ri}:${c}`], page.cell_nowrap[`${ri}:${c}`], c === nameCol ? photoOf(ri) : null);
    })));
  return h(View, { style: { marginTop: 14, marginHorizontal: 8 } }, head, ...rows);
}

const refStyle = (doc, key, body) => resolveTextStyle(refBase(body), doc[`${key}_style`]);

function PageContent({ doc, page }) {
  const st = (k) => blockStyle(doc, k);
  const body = st("body");
  // Ref. No. / Dated — each with its own label, place (left / centre / right) and style. Wrap OFF: the whole field stays
  // on one line in its slot (shrunk if needed); ON: the value wraps under its underline.
  const field = (key, label, value, slotW) => {
    const rs = refStyle(doc, key, body);
    const lab = `${label} :`;
    const labW = textWidth(lab, rs.family, true, rs.size) + rs.size * 0.3;   // label + the gap after it
    let k = 1;
    if (!rs.wrap) {
      const need = labW + Math.max(110, widest(value || " ", rs, rs.size) + 4);
      if (need > slotW) k = Math.max(0.2, (slotW / need) * 0.995);
    }
    const size = rs.size * k;
    return h(View, { key, style: { flexDirection: "row", alignItems: "flex-end", maxWidth: slotW } },
      h(Text, { style: sts({ ...rs, bold: true, italic: false, underline: false }, size, { marginRight: size * 0.3, flexShrink: 0 }) }, lab),
      h(View, { style: { borderBottomWidth: 0.8, borderColor: "#111", minWidth: Math.max(20, Math.min(110 * k, slotW - labW * k - 1)), paddingHorizontal: 2, flexShrink: 1 } },
        h(Text, { style: sts(rs, size) }, value || " ")));
  };
  const refRow = () => {
    const slots = refSlots(doc);
    const used = ["left", "center", "right"].filter((p) => slots[p].length);
    const slotW = slots.center.length ? CONTENT_W / 3 : CONTENT_W / 2;
    return h(View, { key: "ref", style: { flexDirection: "row", marginTop: 6 } },
      ...["left", "center", "right"].filter((p) => p !== "center" || used.includes("center")).map((p) => h(View, { key: p, style: { flex: 1, alignItems: JUSTIFY[p] } },
        ...slots[p].map(([key, label, value], i) => h(View, { key: i, style: { marginTop: i ? 4 : 0 } }, field(key, label, value, slotW))))));
  };
  const tst = resolveTextStyle({ ...st("title"), color: doc.title_color }, page.title_style);
  const sst = resolveTextStyle(st("subtitle"), page.subtitle_style);
  const copy = doc.copy_to.filter((x) => x.trim());
  const cst = st("copy_to");
  return [
    page.show_ref ? refRow() : null,
    page.title ? h(TitleBadge, { key: "title", text: page.title, rs: tst, bg: doc.title_bg }) : null,
    page.subtitle ? h(SText, { key: "sub", text: page.subtitle, rs: sst, avail: CONTENT_W, style: { marginTop: 8 } }) : null,
    page.show_to && page.to.trim() ? h(View, { key: "to", style: { marginTop: 14 } }, ...richBlocks(page.to_doc, st("to"), { lineHeight: 1.5 })) : null,
    page.show_subject && page.subject.trim() ? h(View, { key: "subj", style: { marginTop: 10 } }, ...richBlocks(page.subject_doc, st("subject"), { lineHeight: 1.4, prefix: "विषय : " })) : null,
    // Content blocks in order: text and tables, any number, exactly as arranged in the editor.
    ...(page.flow || []).map((b, i) => (b.type === "table"
      ? (b.columns.length ? h(Table, { key: `f${i}`, doc, table: b }) : null)
      : docToText(b.doc).trim() ? h(View, { key: `f${i}`, style: { marginTop: 12 } }, ...richBlocks(b.doc, body, { lineHeight: 1.6 })) : null)),
    page.show_signature ? h(Signatures, { key: "sig", doc }) : null,
    page.show_copy_to && copy.length ? h(View, { key: "copy", wrap: false, style: { marginTop: 18 } },
      // The heading takes the Theme colour as its background (badge) when one is chosen; none → no fill (as before).
      doc.theme_color
        ? h(View, { style: { alignSelf: { left: "flex-start", center: "center", right: "flex-end" }[cst.align] || "flex-start", backgroundColor: doc.theme_color, borderRadius: 5, paddingVertical: 2, paddingHorizontal: 10, marginBottom: 3 } },
          h(Text, { style: ts(cst, { fontSize: cst.size + 1, fontWeight: 700, color: textOn(doc.theme_color) }) }, doc.copy_to_label))
        : h(Text, { style: ts(cst, { fontSize: cst.size + 1, fontWeight: 700, textAlign: cst.align }) }, doc.copy_to_label),
      ...copy.map((x, i) => h(View, { key: i, style: { marginTop: 1.5 } }, rich(`${i + 1}. ${x}`, cst, { textAlign: cst.align })))) : null,
  ];
}

// ---- SINGLE-PAGE LAYOUT (see pageFit in letterTemplates) -------------------------------------------------------------
// The page content is built at its normal size (CONTENT_W wide) and then ZOOMED by k: every size in it — font sizes, widths,
// margins, paddings, borders — is multiplied by k, so the whole letter shrinks evenly onto one A4 sheet exactly like the editor
// (which applies the same k as a CSS scale). Line-height multipliers, flex ratios and SVG view boxes are proportions and stay.
const ZOOM_KEYS = new Set(["fontSize", "width", "height", "minWidth", "minHeight", "maxWidth", "maxHeight", "top", "left", "right", "bottom",
  "margin", "marginTop", "marginBottom", "marginLeft", "marginRight", "marginHorizontal", "marginVertical",
  "padding", "paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "paddingHorizontal", "paddingVertical",
  "borderWidth", "borderTopWidth", "borderBottomWidth", "borderLeftWidth", "borderRightWidth", "borderRadius", "letterSpacing", "gap", "rowGap", "columnGap"]);
const flatStyle = (st) => (Array.isArray(st) ? Object.assign({}, ...st.flat(Infinity).filter(Boolean)) : st);
function zoomStyle(st, k) {
  if (!st) return st;
  const o = { ...flatStyle(st) };
  for (const key of Object.keys(o)) {
    const v = o[key];
    if (typeof v !== "number") continue;
    if (ZOOM_KEYS.has(key)) o[key] = v * k;
    else if (key === "lineHeight" && v > 4) o[key] = v * k;   // an absolute line height (points); small numbers are multipliers
  }
  return o;
}
// Resolve function components (TitleBadge, SText, Table, Signatures…) down to react-pdf elements.
function hostOf(node) {
  let n = node, guard = 0;
  while (React.isValidElement(n) && typeof n.type === "function" && guard++ < 20) n = n.type(n.props);
  return n;
}
function zoomTree(node, k) {
  if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return node;
  if (Array.isArray(node)) return node.map((c) => zoomTree(c, k));
  if (!React.isValidElement(node)) return node;
  if (typeof node.type === "function") return zoomTree(hostOf(node), k);
  const { children, ...props } = node.props;
  if (props.style) props.style = zoomStyle(props.style, k);
  if (node.type === Svg) { if (typeof props.width === "number") props.width *= k; if (typeof props.height === "number") props.height *= k; }
  const kids = children === undefined ? [] : [].concat(children).map((c) => zoomTree(c, k));
  return h(node.type, { ...props, key: node.key ?? undefined }, ...kids);
}
// Section spacing (gap %): the space ABOVE each section of the page.
function gapTop(node, g) {
  if (g === 1 || !node) return node;
  const host = hostOf(node);
  if (!React.isValidElement(host)) return host;
  const st = flatStyle(host.props.style) || {};
  if (typeof st.marginTop !== "number") return host;
  return React.cloneElement(host, { style: { ...st, marginTop: st.marginTop * g } });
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
    ...doc.pages.map((page, i) => {
      const m = headerMetrics(doc.letterhead);
      const L = normalizePageLayout(page.layout);
      const fit = pageFit(L, m);
      const content = PageContent({ doc, page }).filter(Boolean).map((el) => gapTop(el, fit.gap));
      const items = page.items.length ? h(View, { fixed: true, style: { position: "absolute", top: 0, left: 0, width: PAGE_W, height: PAGE_H },
        render: ({ subPageNumber }) => (subPageNumber === 1 ? h(View, { style: { position: "absolute", top: 0, left: 0, width: PAGE_W, height: PAGE_H } }, ...Items({ items: page.items })) : null) }) : null;
      // ONE fixed A4 sheet ("Fit to one page" / "Fixed size"): the content zoomed by k, never broken onto another sheet. A "fit"
      // page that the editor has not measured yet (an old saved letter opened only here) falls back to the old flowing layout.
      if (L.mode === "manual" || (L.mode === "fit" && L.measured_h)) {
        // The sheet is ALWAYS a full A4 page (v0.1.746): a Page with wrap:false is sized to its content by the PDF engine, which
        // cut the letterhead's bottom (footer) off. Instead the page keeps its A4 size and the content sits in one box that
        // can never break onto another sheet, exactly the height left under the top space (anything taller is clipped).
        return h(Page, { key: i, size: "A4", style: { fontFamily: base, color: "#111", paddingTop: fit.top, paddingLeft: fit.left, paddingRight: 0, paddingBottom: 0 } },
          h(Letterhead, { lh: doc.letterhead, base: fam("LF-noto") }),
          h(View, { wrap: false, style: { width: CONTENT_W * fit.k, height: PAGE_H - fit.top, overflow: "hidden" } }, ...zoomTree(content, fit.k)),
          items);
      }
      return h(Page, { key: i, size: "A4", style: { fontFamily: base, paddingTop: m.top, paddingBottom: m.bottom, paddingHorizontal: 38, color: "#111" } },
        h(Letterhead, { lh: doc.letterhead, base: fam("LF-noto") }),   // letterhead = fixed branding, always the default font
        ...content,
        // Photos & shapes IN FRONT of the text (as in the editor), on the first sheet of this page only — a fixed layer
        // drawn last, rendering its items just on sub-page 1 (an absolute element after long content would land on the
        // last sheet instead).
        items);
    }));
}

export async function buildLetterPdf(input) {
  await ensureStdFonts();
  ensureLetterFonts();
  await loadFontkit();
  const doc = normalizeDocument(input);
  // The photos of the people linked in the tables, read LIVE from their contacts (Contact Page = source of truth) and embedded
  // as images. Kept off the document's own data (non-enumerable), so they are never saved into the PDF's embedded document.
  const ids = new Set();
  for (const pg of doc.pages) for (const b of pg.flow || []) if (b.type === "table") for (const e of Object.values(b.row_photos || {})) ids.add(Number(e.contact_id));
  const photos = new Map();
  if (ids.size) {
    const urls = await contactPhotoMap([...ids]);
    await Promise.all([...urls].map(async ([id, url]) => { if (url) { const uri = await photoToDataUri(url).catch(() => null); if (uri) photos.set(id, uri); } }));
  }
  Object.defineProperty(doc, "_photos", { value: photos, enumerable: false });
  return renderToBuffer(h(LetterDocument, { doc }));
}
