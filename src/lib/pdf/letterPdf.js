import { renderToBuffer, Document, Page, View, Text, Image, Svg, Path, Line } from "@react-pdf/renderer";
import React from "react";
import zlib from "zlib";
import { ensureFonts, FONT_FAMILY } from "@/lib/pdf/generatePdf";
import { normalizeDocument, broomLines, PAGE_W, PAGE_H, SWOOSH_ORANGE, SWOOSH_GREEN, GREY_ARC } from "@/lib/letterTemplates";

// Announcement / letterhead PDF — the same document object the editor previews, drawn on the party letterhead: name,
// address and contact line, election symbol, saffron + green swooshes, the grey arc and the footer on EVERY page; then
// Ref. No. / Dated, the title badge, subtitle, To / Subject, the body, the table (header repeats on each page), signature
// and Copy-to list — each only when switched on.
const h = React.createElement;
const BLUE = "#0B3A9A";
const isImg = (s) => typeof s === "string" && /^data:image\/(png|jpe?g);base64,/i.test(s);

function Letterhead({ lh }) {
  return h(View, { fixed: true, style: { position: "absolute", top: 0, left: 0, width: PAGE_W, height: PAGE_H } },
    h(Svg, { width: PAGE_W, height: PAGE_H, viewBox: `0 0 ${PAGE_W} ${PAGE_H}`, style: { position: "absolute", top: 0, left: 0 } },
      h(Path, { d: GREY_ARC, fill: "#E6E7EA" }),
      h(Path, { d: SWOOSH_ORANGE, fill: "#FF7A00" }),
      h(Path, { d: SWOOSH_GREEN, fill: "#139A2E" }),
      h(Line, { x1: 18, y1: 788, x2: PAGE_W - 18, y2: 788, strokeWidth: 1.2, stroke: "#1F2A44" })),
    h(View, { style: { position: "absolute", top: 8, left: 20, width: 400 } },
      h(Text, { style: { fontSize: 22, fontWeight: 700, color: "#111" } }, lh.party_name),
      lh.address ? h(Text, { style: { fontSize: 7.5, color: "#222", marginTop: 1 } }, lh.address) : null,
      lh.contact ? h(Text, { style: { fontSize: 7.5, color: "#222", marginTop: 1 } }, lh.contact) : null),
    h(View, { style: { position: "absolute", top: 14, right: 16, width: 110, alignItems: "flex-end" } },
      isImg(lh.symbol_img)
        ? h(Image, { src: lh.symbol_img, style: { width: 70, height: 26, objectFit: "contain" } })
        : h(Svg, { width: 70, height: 21, viewBox: "0 0 100 30" }, ...broomLines().map(([x1, y1, x2, y2], i) => h(Line, { key: i, x1, y1, x2, y2, stroke: "#111", strokeWidth: i === 0 ? 2.4 : 0.8 }))),
      lh.symbol_label ? h(Text, { style: { fontSize: 6, color: "#222", marginTop: 3 } }, lh.symbol_label) : null),
    h(View, { style: { position: "absolute", top: 794, left: 20, width: PAGE_W - 40, alignItems: "center" } },
      lh.footer1 ? h(Text, { style: { fontSize: 7.5, color: "#333" } }, lh.footer1) : null,
      lh.footer2 ? h(Text, { style: { fontSize: 7.5, color: "#333", marginTop: 2 } }, lh.footer2) : null),
    h(Text, { style: { position: "absolute", top: 822, right: 22, fontSize: 6.5, color: "#888" }, render: ({ pageNumber, totalPages }) => (totalPages > 1 ? `Page ${pageNumber} / ${totalPages}` : "") }));
}

function TitleBadge({ text }) {
  return h(View, { style: { flexDirection: "row", alignItems: "center", justifyContent: "center", marginTop: 14 } },
    h(View, { style: { width: 90, height: 1.2, backgroundColor: BLUE } }),
    h(View, { style: { backgroundColor: BLUE, borderRadius: 5, paddingHorizontal: 14, paddingVertical: 2, marginHorizontal: 6 } },
      h(Text, { style: { color: "#fff", fontSize: 17, fontWeight: 700 } }, text)),
    h(View, { style: { width: 90, height: 1.2, backgroundColor: BLUE } }));
}

function Table({ doc }) {
  const cols = doc.columns;
  const serialW = 0.9;
  const cell = { borderRightWidth: 0.8, borderColor: "#111", paddingVertical: 3, paddingHorizontal: 4, fontSize: 9.5 };
  const head = h(View, { fixed: true, style: { flexDirection: "row", backgroundColor: BLUE, borderWidth: 0.8, borderColor: "#111" } },
    doc.serial ? h(Text, { style: [cell, { flex: serialW, color: "#fff", fontWeight: 700, textAlign: "center", borderColor: "#fff" }] }, doc.serial_label) : null,
    ...cols.map((c, i) => h(Text, { key: i, style: [cell, { flex: c.width, color: "#fff", fontWeight: 700, textAlign: "center", borderColor: "#fff", borderRightWidth: i === cols.length - 1 ? 0 : 0.8 }] }, c.label)));
  const rows = doc.rows.map((r, ri) => h(View, { key: ri, wrap: false, style: { flexDirection: "row", borderLeftWidth: 0.8, borderRightWidth: 0.8, borderBottomWidth: 0.8, borderColor: "#111", minHeight: 18 } },
    doc.serial ? h(Text, { style: [cell, { flex: serialW, textAlign: "center", fontWeight: 700 }] }, String(ri + 1)) : null,
    ...cols.map((c, i) => h(Text, { key: i, style: [cell, { flex: c.width, borderRightWidth: i === cols.length - 1 ? 0 : 0.8 }] }, r[i] || ""))));
  return h(View, { style: { marginTop: 14, marginHorizontal: 8 } }, head, ...rows);
}

// EDITABLE PDF: the exported PDF carries the whole document (gzip + base64, behind the marker "AAPDOC1:") in its
// Keywords field, so uploading that PDF back on the Announcement page reopens it fully editable. Plain viewers ignore it.
export const EMBED_MARKER = "AAPDOC1:";
export function embedPayload(doc) {
  return EMBED_MARKER + zlib.gzipSync(Buffer.from(JSON.stringify({ v: 1, doc }), "utf8")).toString("base64");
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
  const lh = doc.letterhead;
  const font = ensureFonts() ? FONT_FAMILY : "Helvetica";
  const field = (label, value, align) => h(View, { style: { flexDirection: "row", alignItems: "flex-end", justifyContent: align } },
    h(Text, { style: { fontSize: 10.5, fontWeight: 700 } }, `${label} : `),
    h(View, { style: { borderBottomWidth: 0.8, borderColor: "#111", minWidth: 110, paddingHorizontal: 2 } }, h(Text, { style: { fontSize: 10 } }, value || " ")));
  const sigAlign = doc.signature_align === "right" ? "flex-end" : "flex-start";
  return h(Document, { title: String(doc.title || doc.subject || "Announcement"), author: lh.party_name, creator: "AAP Admin · Announcement", keywords: embedPayload(doc) },
    h(Page, { size: "A4", style: { fontFamily: font, paddingTop: 122, paddingBottom: 66, paddingHorizontal: 38, color: "#111" } },
      h(Letterhead, { lh }),
      doc.show_ref ? h(View, { style: { flexDirection: "row", justifyContent: "space-between", marginTop: 6 } }, field("Ref. No.", doc.ref_no, "flex-start"), field("Dated", doc.dated, "flex-end")) : null,
      doc.title ? h(TitleBadge, { text: doc.title }) : null,
      doc.subtitle ? h(Text, { style: { textAlign: "center", fontSize: 12, fontWeight: 700, marginTop: 8 } }, doc.subtitle) : null,
      doc.show_to && doc.to ? h(Text, { style: { fontSize: 10.5, marginTop: 14, lineHeight: 1.5 } }, doc.to) : null,
      doc.show_subject && doc.subject ? h(Text, { style: { fontSize: 10.5, marginTop: 10, fontWeight: 700 } }, `विषय : ${doc.subject}`) : null,
      doc.show_body && doc.body ? h(Text, { style: { fontSize: 10.5, marginTop: 12, lineHeight: 1.6, textAlign: "justify" } }, doc.body) : null,
      doc.show_table && doc.columns.length ? h(Table, { doc }) : null,
      doc.show_signature ? h(View, { wrap: false, style: { marginTop: 40, alignItems: sigAlign } },
        h(View, { style: { alignItems: "center", width: 150 } },
          isImg(doc.signature_img) ? h(Image, { src: doc.signature_img, style: { width: 120, height: 42, objectFit: "contain" } }) : h(View, { style: { height: 42 } }),
          doc.signatory_name ? h(Text, { style: { fontSize: 9.5, fontWeight: 700, marginTop: 4, textAlign: "center" } }, doc.signatory_name) : null,
          doc.signatory_designation ? h(Text, { style: { fontSize: 9.5, fontWeight: 700, textAlign: "center" } }, doc.signatory_designation) : null)) : null,
      doc.show_copy_to && doc.copy_to.filter((x) => x.trim()).length ? h(View, { wrap: false, style: { marginTop: 18 } },
        h(Text, { style: { fontSize: 10, fontWeight: 700 } }, doc.copy_to_label),
        ...doc.copy_to.filter((x) => x.trim()).map((x, i) => h(Text, { key: i, style: { fontSize: 9, marginTop: 1.5 } }, `${i + 1}. ${x}`))) : null));
}

export async function buildLetterPdf(input) {
  const doc = normalizeDocument(input);
  return renderToBuffer(h(LetterDocument, { doc }));
}
