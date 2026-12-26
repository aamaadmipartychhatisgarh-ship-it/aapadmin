import React from "react";
import { Document, Page, View, Text, StyleSheet } from "@react-pdf/renderer";
import { renderToBuffer } from "@/lib/pdf/render";
import { ensureStdFonts } from "@/lib/pdf/stdFonts";
import { PdfHeader, loadPdfHeaderPhoto, PDF_HEADER_HEIGHT } from "@/lib/pdf/commonHeader";
import { ensureFonts, FONT_FAMILY, cleanPdfText, breakLongTokens } from "@/lib/pdf/generatePdf";
import { toHindi } from "@/lib/hindi";
import { query } from "@/lib/db";

// RfA Review PDF — in HINDI.
// • Every text uses the bundled Noto Sans Devanagari font (Helvetica has no Devanagari glyphs, which is what turned the
//   Hindi remarks into "( > (>. ,M2I …" garbage).
// • Each column has a FIXED width (points) and every cell wraps inside it; long unbroken runs (mobile numbers, ids, long
//   words) are split to fit, so no text runs into the next column.
// • Headings, title, status and the posts / places / names are shown in Hindi (Master Data Hindi names first, then the
//   glossary + transliteration of lib/hindi). Free text typed by users (Address, Remarks, Reason) and user account names is printed exactly as
//   entered — Hindi stays Hindi — so nothing a reviewer wrote is altered.

const STATUS_HI = { Pending: "लंबित", Correct: "सही", Incorrect: "गलत", All: "सभी", Announced: "घोषित", AnnPending: "घोषणा लंबित" };
const FILTER_HI = { "Start Date": "प्रारंभ तिथि", "End Date": "अंतिम तिथि", Zone: "ज़ोन", District: "जिला", Assembly: "विधानसभा", Block: "ब्लॉक", Designation: "पद", Search: "खोज" };

// Page: A4 landscape = 842pt wide; 18pt side padding → 806pt of table.
const COLS = [
  { key: "sno", hi: "क्र.", w: 24 },
  { key: "name", hi: "नाम", w: 78 },
  { key: "mobile", hi: "मोबाइल नंबर", w: 60 },
  { key: "designation", hi: "पद", w: 70 },
  { key: "zone", hi: "ज़ोन", w: 50 },
  { key: "district", hi: "जिला", w: 50 },
  { key: "assembly", hi: "विधानसभा", w: 54 },
  { key: "address", hi: "पता", w: 80 },
  { key: "remarks", hi: "टिप्पणी", w: 90 },
  { key: "status", hi: "स्थिति", w: 34 },
  { key: "reason", hi: "कारण", w: 100 },
  { key: "submitted", hi: "भेजा गया (द्वारा / दिनांक)", w: 62 },
  { key: "reviewed", hi: "समीक्षा (द्वारा / दिनांक)", w: 54 },
];

const st = StyleSheet.create({
  page: { paddingTop: PDF_HEADER_HEIGHT + 10, paddingBottom: 28, paddingHorizontal: 18, fontSize: 7.5, color: "#111" },
  title: { fontSize: 15, fontWeight: 700, color: "#0B3A82", marginBottom: 1 },
  subtitle: { fontSize: 8.5, color: "#555", marginBottom: 8 },
  headRow: { flexDirection: "row", backgroundColor: "#164FA3" },
  headCell: { color: "#fff", fontWeight: 700, fontSize: 7.5, paddingVertical: 4, paddingHorizontal: 3, borderRightWidth: 0.5, borderRightColor: "#3b6fc0" },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#d1d5db" },
  rowAlt: { backgroundColor: "#f5f8fd" },
  cell: { fontSize: 7.5, lineHeight: 1.35, paddingVertical: 3, paddingHorizontal: 3, borderRightWidth: 0.5, borderRightColor: "#e5e7eb" },
  empty: { marginTop: 14, fontSize: 10, color: "#888" },
  footer: { position: "absolute", bottom: 10, left: 18, right: 18, fontSize: 7, color: "#9ca3af", textAlign: "center" },
});

// Roughly how many characters of 7.5pt text fit on one line of a column (used to split unbroken runs).
const fitChars = (w) => Math.max(6, Math.floor((w - 6) / 4.1));

async function masterHindi() {
  const m = {};
  const add = (en, hi) => { const k = String(en || "").trim().toLowerCase(); const v = String(hi || "").trim(); if (k && v && !m[k]) m[k] = v; };
  try {
    if ((await query("SHOW COLUMNS FROM locations LIKE 'name_hi'")).length) {
      for (const r of await query("SELECT name, name_hi FROM locations WHERE name_hi IS NOT NULL AND TRIM(name_hi) <> ''")) add(r.name, r.name_hi);
    }
  } catch { /* glossary only */ }
  try {
    if ((await query("SHOW COLUMNS FROM designations LIKE 'name_hi'")).length) {
      for (const r of await query("SELECT name, name_hi FROM designations WHERE name_hi IS NOT NULL AND TRIM(name_hi) <> ''")) add(r.name, r.name_hi);
    }
  } catch { /* glossary only */ }
  return m;
}

// rows: RfA rows as read by /api/rfa; fmtDate formats a timestamp; label = Pending / Correct / Incorrect / Announced /
// AnnPending / All; filters = [[label, value]…] the list was filtered with (printed under the title).
export async function renderRfaPdfHindi({ rows, label, fmtDate, generatedBy, filters = [] }) {
  await ensureStdFonts();
  ensureFonts();
  const headerPhoto = await loadPdfHeaderPhoto();
  const extra = await masterHindi();
  const hi = (v) => (v ? toHindi(String(v), extra) : "");
  const statusHi = (s) => STATUS_HI[s] || hi(s);
  const by = (name, at) => [name || "", fmtDate(at)].filter(Boolean).join("\n");

  const data = rows.map((r, i) => ({
    sno: String(i + 1),
    name: hi(r.person_name),
    mobile: r.phone_number || "",
    designation: hi(r.designation_name),
    zone: hi(r.zone_name),
    district: hi(r.district_name),
    assembly: hi(r.assembly_name),
    address: r.address || "",
    remarks: [r.contact_remarks, (r.permanent_caller_remark || r.caller_remark) ? `कॉलर टिप्पणी: ${r.permanent_caller_remark || r.caller_remark}` : ""].filter(Boolean).join("\n"),
    status: [statusHi(r.status), r.workflow_state === "announced" ? STATUS_HI.Announced : r.workflow_state === "pending" ? STATUS_HI.AnnPending : ""].filter(Boolean).join("\n"),
    reason: r.review_remark || "",
    submitted: by(r.submitted_by_name, r.submitted_at),
    reviewed: by(r.reviewed_by_name, r.reviewed_at),
  }));

  const font = { fontFamily: FONT_FAMILY };
  const stamp = new Date().toLocaleString("en-GB", { timeZone: "Asia/Kolkata" });
  const cellText = (c, v) => breakLongTokens(cleanPdfText(v), fitChars(c.w)) || "—";

  const doc = React.createElement(
    Document, null,
    React.createElement(
      Page, { size: "A4", orientation: "landscape", style: [st.page, font] },
      React.createElement(PdfHeader, { photo: headerPhoto, title: "आम आदमी पार्टी छत्तीसगढ़", subtitle: "RfA समीक्षा", titleStyle: font }),
      React.createElement(Text, { style: [st.title, font] }, "RfA समीक्षा रिपोर्ट"),
      React.createElement(Text, { style: [st.subtitle, font] }, `स्थिति: ${STATUS_HI[label] || label}  ·  कुल ${rows.length} रिकॉर्ड`
        + (filters.length ? `  ·  फ़िल्टर: ${filters.map(([k, v]) => `${FILTER_HI[k] || k}: ${["Zone", "District", "Assembly", "Block", "Designation"].includes(k) ? hi(v) : v}`).join(", ")}` : "")),
      React.createElement(
        View, { style: st.headRow, fixed: true },
        COLS.map((c) => React.createElement(Text, { key: c.key, style: [st.headCell, font, { width: c.w }] }, c.hi))
      ),
      data.length === 0
        ? React.createElement(Text, { style: [st.empty, font] }, "कोई रिकॉर्ड नहीं मिला।")
        : data.map((d, ri) => {
            // A normal row is kept whole on one page; only a very long row may continue on the next page.
            const long = COLS.reduce((n, c) => n + String(d[c.key] || "").length, 0) > 900;
            return React.createElement(
              View, { key: ri, style: [st.row, ri % 2 ? st.rowAlt : null], wrap: long },
              COLS.map((c) => React.createElement(Text, { key: c.key, style: [st.cell, font, { width: c.w }] }, cellText(c, d[c.key])))
            );
          }),
      React.createElement(Text, {
        style: [st.footer, font], fixed: true,
        render: ({ pageNumber, totalPages }) =>
          `आम आदमी पार्टी छत्तीसगढ़  ·  तैयार: ${stamp}${generatedBy ? `  ·  ${generatedBy}` : ""}  —  पृष्ठ ${pageNumber} / ${totalPages}`,
      })
    )
  );
  return renderToBuffer(doc);
}
