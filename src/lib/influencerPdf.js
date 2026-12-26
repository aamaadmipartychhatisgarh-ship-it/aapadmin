import { Document, Page, View, Text, StyleSheet } from "@react-pdf/renderer";
import { renderToBuffer } from "@/lib/pdf/render";
import React from "react";
import { PdfHeader, loadPdfHeaderPhoto, PDF_HEADER_HEIGHT } from "@/lib/pdf/commonHeader";
import { ensureFonts, FONT_FAMILY, cleanPdfText, breakLongTokens } from "@/lib/pdf/generatePdf";

// INFLUENCER PAGE PDFs
//   • "Influencer-wise Count": the page's count cards (Total / BJP / INC / Others) and the Assembly-wise Influencer Count table,
//     grouped Zone → District exactly like the page (with each group's total and, where assigned, the Assembly Manager).
//   • "Influencer List": the influencers shown by the list (same search / filters), grouped by Joined By — each Joined By
//     person with the complete list of influencers they added and their total — with a Joined By summary first.
// Hindi names use the bundled Devanagari font.

const h = React.createElement;
const dash = (v) => (v == null || String(v).trim() === "" ? "—" : cleanPdfText(v));
const n = (v) => Number(v || 0).toLocaleString("en-IN");
const CONTENT_WIDTH = 595 - 44;   // A4 portrait minus side padding

const styles = StyleSheet.create({
  page: { paddingTop: PDF_HEADER_HEIGHT + 10, paddingBottom: 32, paddingHorizontal: 22, fontSize: 8.5 },
  title: { fontSize: 14, fontWeight: 700, color: "#0B3A82", marginBottom: 2 },
  subtitle: { fontSize: 8, color: "#555", marginBottom: 6 },
  criteria: { flexDirection: "row", flexWrap: "wrap", marginBottom: 8 },
  chip: { fontSize: 7.5, color: "#333", backgroundColor: "#EEF3FB", paddingVertical: 2, paddingHorizontal: 5, marginRight: 4, marginBottom: 3, borderRadius: 3 },
  statRow: { flexDirection: "row", marginBottom: 10 },
  stat: { flex: 1, marginRight: 6, paddingVertical: 6, paddingHorizontal: 8, backgroundColor: "#EEF3FB", borderRadius: 4 },
  statLabel: { fontSize: 7.5, color: "#555" },
  statValue: { fontSize: 15, fontWeight: 700, color: "#164FA3", marginTop: 2 },
  section: { fontSize: 10, fontWeight: 700, color: "#164FA3", marginBottom: 4, marginTop: 6 },
  headerRow: { flexDirection: "row", backgroundColor: "#164FA3", paddingVertical: 4 },
  hcell: { paddingHorizontal: 3, color: "#fff", fontWeight: 700 },
  row: { flexDirection: "row", borderBottomWidth: 1, borderColor: "#E6E9EF", paddingVertical: 3.5 },
  rowAlt: { backgroundColor: "#F6F8FC" },
  cell: { paddingHorizontal: 3 },
  bold: { fontWeight: 700, color: "#111" },
  lsRow: { flexDirection: "row", justifyContent: "space-between", backgroundColor: "#E3ECF9", borderTopWidth: 1.2, borderColor: "#164FA3", paddingVertical: 4, paddingHorizontal: 4, marginTop: 5 },
  lsText: { fontSize: 9, fontWeight: 700, color: "#0B3A82" },
  distRow: { flexDirection: "row", justifyContent: "space-between", backgroundColor: "#F3F4F6", paddingVertical: 3, paddingHorizontal: 4, paddingLeft: 10 },
  distText: { fontSize: 8, fontWeight: 700, color: "#374151" },
  groupRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: "#E3ECF9", borderTopWidth: 1.2, borderColor: "#164FA3", paddingVertical: 5, paddingHorizontal: 5, marginTop: 8 },
  groupText: { fontSize: 9.5, fontWeight: 700, color: "#0B3A82" },
  groupSub: { fontSize: 7.5, color: "#374151" },
  groupTotal: { flexDirection: "row", justifyContent: "flex-end", borderTopWidth: 1, borderColor: "#164FA3", paddingVertical: 3, paddingHorizontal: 5, backgroundColor: "#F8FAFD" },
  totalRow: { flexDirection: "row", backgroundColor: "#EEF3FB", borderTopWidth: 1.5, borderColor: "#164FA3", paddingVertical: 4.5 },
  empty: { marginTop: 14, color: "#888", fontSize: 10 },
  footer: { position: "absolute", bottom: 14, left: 22, right: 22, flexDirection: "row", justifyContent: "space-between", fontSize: 7, color: "#888" },
});

function kit() {
  const u = ensureFonts() ? { fontFamily: FONT_FAMILY } : {};
  const T = (style, children, extra = {}) => h(Text, { style: [u, ...[].concat(style).filter(Boolean)], ...extra }, children);
  return { u, T };
}
const stampNow = () => new Date().toLocaleString("en-GB", { timeZone: "Asia/Kolkata" });
function footer(T, title) {
  return h(View, { style: styles.footer, fixed: true },
    T([], `Aam Aadmi Party, Chhattisgarh — ${title}`),
    T([], null, { render: ({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}` }));
}
function heading(T, { photo, title, subtitle, criteria = [] }) {
  return [
    h(PdfHeader, { key: "h", photo, subtitle: title }),
    T(styles.title, title, { key: "t" }),
    T(styles.subtitle, subtitle, { key: "s" }),
    criteria.length ? h(View, { key: "c", style: styles.criteria }, criteria.map((c, i) => T(styles.chip, cleanPdfText(c), { key: i }))) : null,
  ];
}
const fitText = (cols, c, v) => {
  const total = cols.reduce((a, x) => a + x.flex, 0);
  return typeof v === "string" ? breakLongTokens(v, (CONTENT_WIDTH * c.flex / total - 8) / (8.5 * 0.62)) : v;
};
const al = (c) => (c.align ? { textAlign: c.align } : null);

// ---- Influencer-wise Count -------------------------------------------------------------------------------------------
// stats = influencerStats(scope); groups = the page's Zone → District grouping; managers: assembly id → manager name.
export function groupAssemblies(assemblies) {
  const m = new Map();
  for (const a of assemblies || []) {
    const key = a.zone_id != null ? `z:${a.zone_id}` : "none";
    if (!m.has(key)) m.set(key, { key, name: a.zone_name || "Zone not set", sort: a.zone_sort, none: key === "none", items: [] });
    m.get(key).items.push(a);
  }
  const cmp = (x, y) => String(x || "").localeCompare(String(y || ""));
  return [...m.values()].sort((x, y) => (x.none - y.none) || ((x.sort ?? 1e9) - (y.sort ?? 1e9)) || cmp(x.name, y.name)).map((g) => {
    const d = new Map();
    for (const a of g.items) { const k = a.district_name || "District not set"; if (!d.has(k)) d.set(k, []); d.get(k).push(a); }
    // Districts in their Master Data (Excel) sequence, then name.
    const dsort = (items) => Math.min(...items.map((a) => (a.district_sort ?? 1e9)));
    const districts = [...d.entries()].sort((x, y) => (dsort(x[1]) - dsort(y[1])) || cmp(x[0], y[0])).map(([name, items]) => ({
      name, items: [...items].sort((x, y) => (y.total - x.total) || cmp(x.assembly_name, y.assembly_name)),
      total: items.reduce((t, a) => t + (Number(a.total) || 0), 0),
    }));
    return { ...g, count: g.items.length, total: g.items.reduce((t, a) => t + (Number(a.total) || 0), 0), districts };
  });
}

function CountsDoc({ stats, managers, photo, stamp, scopeNote }) {
  const { u, T } = kit();
  const title = "Influencer-wise Count";
  const withMgr = !!managers;
  const cols = [
    { key: "asm", label: "Assembly", flex: 2.6, bold: true },
    { key: "total", label: "Total", flex: 0.8, align: "right" },
    { key: "bjp", label: "BJP", flex: 0.7, align: "right" },
    { key: "inc", label: "INC", flex: 0.7, align: "right" },
    { key: "others", label: "Others", flex: 0.8, align: "right" },
    ...(withMgr ? [{ key: "mgr", label: "Assembly Manager", flex: 2 }] : []),
  ];
  const t = stats.totals || {};
  const groups = groupAssemblies(stats.assemblies);
  const body = [];
  for (const g of groups) {
    body.push(h(View, { key: `ls${g.key}`, style: styles.lsRow, wrap: false, minPresenceAhead: 40 },
      T(styles.lsText, g.none || /zone/i.test(g.name) ? cleanPdfText(g.name) : `${cleanPdfText(g.name)} Zone`),
      T(styles.lsText, `${n(g.count)} assembl${g.count === 1 ? "y" : "ies"} · ${n(g.total)} influencer${g.total === 1 ? "" : "s"}`)));
    for (const dg of g.districts) {
      body.push(h(View, { key: `d${g.key}${dg.name}`, style: styles.distRow, wrap: false, minPresenceAhead: 30 },
        T(styles.distText, `${cleanPdfText(dg.name)} District`), T(styles.distText, `${n(dg.items.length)} · ${n(dg.total)} influencer${dg.total === 1 ? "" : "s"}`)));
      dg.items.forEach((a, i) => {
        const v = { asm: dash(a.assembly_name), total: n(a.total), bjp: n(a.bjp), inc: n(a.inc), others: n(a.others), mgr: dash(managers?.get(Number(a.assembly_id))) };
        body.push(h(View, { key: `a${a.assembly_id}`, wrap: false, style: i % 2 ? [styles.row, styles.rowAlt] : styles.row },
          cols.map((c) => T([styles.cell, { flex: c.flex }, al(c), c.bold || c.key === "total" ? styles.bold : null, c.key === "asm" ? { paddingLeft: 12 } : null], fitText(cols, c, v[c.key]), { key: c.key }))));
      });
    }
  }
  const sum = (k) => (stats.assemblies || []).reduce((s, a) => s + (Number(a[k]) || 0), 0);
  const unmapped = Object.fromEntries(["total", "bjp", "inc", "others"].map((k) => [k, Math.max(0, (Number(t[k]) || 0) - sum(k))]));
  return h(Document, { title },
    h(Page, { size: "A4", style: [styles.page, u], wrap: true },
      ...heading(T, { photo, title, subtitle: `Influencer counts by Zone → District → Assembly${scopeNote ? ` · ${scopeNote}` : ""} · exported ${stamp}` }),
      h(View, { style: styles.statRow, wrap: false },
        [["Total Influencers", t.total], ["BJP", t.bjp], ["INC", t.inc], ["Others", t.others]].map(([l, v], i) =>
          h(View, { key: i, style: styles.stat }, T(styles.statLabel, l), T(styles.statValue, n(v))))),
      stats.managers ? T(styles.subtitle, `Assembly Manager — assigned: ${n(stats.managers.assigned)} · pending: ${n(stats.managers.pending)}`) : null,
      T(styles.section, "Assembly-wise Influencer Count"),
      h(View, { style: styles.headerRow, fixed: true }, cols.map((c) => T([styles.hcell, { flex: c.flex }, al(c)], c.label, { key: c.key }))),
      body.length ? body : T(styles.empty, "No assemblies found."),
      // Influencers without an Assembly (or with one not in the master list) — so the table adds up to the Total card.
      unmapped.total > 0 ? h(View, { style: [styles.row, { backgroundColor: "#FFF7E6" }], wrap: false },
        cols.map((c) => T([styles.cell, { flex: c.flex }, al(c), c.key === "asm" ? styles.bold : null], c.key === "asm" ? "Not mapped to an Assembly" : c.key === "mgr" ? "" : n(unmapped[c.key]), { key: c.key }))) : null,
      h(View, { style: styles.totalRow, wrap: false },
        cols.map((c) => T([styles.cell, { flex: c.flex }, al(c), styles.bold], c.key === "asm" ? "Total" : c.key === "mgr" ? "" : n(sum(c.key) + (unmapped[c.key] || 0)), { key: c.key }))),
      footer(T, title)));
}

export async function buildInfluencerCountsPdf(stats, { managers = null, scopeNote = "" } = {}) {
  const photo = await loadPdfHeaderPhoto();
  return renderToBuffer(h(CountsDoc, { stats, managers, photo, stamp: stampNow(), scopeNote }));
}

// ---- Influencer List, grouped by Joined By ---------------------------------------------------------------------------
// rows: enriched influencers (enrichJoinedBy) in list order. Groups: one per Joined By person (by linked contact / phone),
// largest first, "Joined By not set" last.
export function groupByJoinedBy(rows) {
  const ten = (v) => { const d = String(v ?? "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
  const m = new Map();
  for (const r of rows) {
    const phone = ten(r.joined_by_mobile || r.joined_by_phone);
    const key = r.joined_by_contact_id ? `c${r.joined_by_contact_id}` : phone ? `p${phone}` : (r.joined_by_name ? `n${String(r.joined_by_name).trim().toLowerCase()}` : "none");
    if (!m.has(key)) m.set(key, { key, none: key === "none", name: r.joined_by_name || (phone ? phone : "Joined By not set"), designation: r.joined_by_designation || "", phone, assembly: r.joined_by_assembly || "", items: [] });
    m.get(key).items.push(r);
  }
  return [...m.values()].sort((a, b) => (a.none - b.none) || (b.items.length - a.items.length) || String(a.name).localeCompare(String(b.name)));
}
const joinedByLabel = (g) => [g.name, g.designation].filter(Boolean).join(" – ");

function ListDoc({ rows, criteria, photo, stamp }) {
  const { u, T } = kit();
  const title = "Influencer List — Joined By-wise";
  const cols = [
    { key: "sno", label: "S. No.", flex: 0.55 },
    { key: "name", label: "Influencer Name", flex: 2.1, bold: true },
    { key: "phone", label: "Phone Number", flex: 1.25 },
    { key: "asm", label: "Assembly", flex: 1.5 },
    { key: "party", label: "Party", flex: 1.1 },
    { key: "jb", label: "Joined By", flex: 2 },
  ];
  const groups = groupByJoinedBy(rows);
  // Joined By summary (who added how many).
  const sumCols = [
    { key: "i", label: "#", flex: 0.5 }, { key: "jb", label: "Joined By", flex: 3.2, bold: true }, { key: "ph", label: "Phone", flex: 1.4 },
    { key: "c", label: "Influencers", flex: 1, align: "right" },
  ];
  const summary = [
    T(styles.section, "Joined By summary", { key: "ss" }),
    h(View, { key: "sh", style: styles.headerRow }, sumCols.map((c) => T([styles.hcell, { flex: c.flex }, al(c)], c.label, { key: c.key }))),
    ...groups.map((g, i) => h(View, { key: `s${g.key}`, wrap: false, style: i % 2 ? [styles.row, styles.rowAlt] : styles.row },
      sumCols.map((c) => T([styles.cell, { flex: c.flex }, al(c), c.bold ? styles.bold : null],
        fitText(sumCols, c, c.key === "i" ? String(i + 1) : c.key === "jb" ? dash(joinedByLabel(g)) : c.key === "ph" ? dash(g.phone) : n(g.items.length)), { key: c.key })))),
    h(View, { key: "st", style: styles.totalRow, wrap: false },
      T([styles.cell, { flex: 0.5 }], ""), T([styles.cell, { flex: 3.2 }, styles.bold], `Total — ${n(groups.length)} Joined By`), T([styles.cell, { flex: 1.4 }], ""),
      T([styles.cell, { flex: 1, textAlign: "right" }, styles.bold], n(rows.length))),
  ];
  const body = [];
  for (const g of groups) {
    body.push(h(View, { key: `g${g.key}`, style: styles.groupRow, wrap: false, minPresenceAhead: 50 },
      h(View, { style: { flex: 1 } },
        T(styles.groupText, `Joined By: ${dash(joinedByLabel(g))}`),
        (g.phone || g.assembly) ? T(styles.groupSub, [g.phone, g.assembly].filter(Boolean).map(cleanPdfText).join("  ·  ")) : null),
      T(styles.groupText, `${n(g.items.length)} influencer${g.items.length === 1 ? "" : "s"}`)));
    body.push(h(View, { key: `gh${g.key}`, style: styles.headerRow, wrap: false }, cols.map((c) => T([styles.hcell, { flex: c.flex }], c.label, { key: c.key }))));
    g.items.forEach((r, i) => {
      const v = { sno: String(i + 1), name: dash(r.name), phone: dash(r.phone), asm: dash(r.assembly_name), party: dash(r.current_party), jb: dash(joinedByLabel(g)) };
      body.push(h(View, { key: `r${r.id}`, wrap: false, style: i % 2 ? [styles.row, styles.rowAlt] : styles.row },
        cols.map((c) => T([styles.cell, { flex: c.flex }, c.bold ? styles.bold : null], fitText(cols, c, v[c.key]), { key: c.key }))));
    });
    body.push(h(View, { key: `gt${g.key}`, style: styles.groupTotal, wrap: false },
      T([styles.bold, { fontSize: 8.5 }], `Total under ${cleanPdfText(g.none ? "Joined By not set" : g.name)}: ${n(g.items.length)}`)));
  }
  return h(Document, { title },
    h(Page, { size: "A4", style: [styles.page, u], wrap: true },
      ...heading(T, { photo, title, subtitle: `${n(rows.length)} influencer${rows.length === 1 ? "" : "s"} · ${n(groups.length)} Joined By · exported ${stamp}`, criteria }),
      rows.length ? [...summary, T(styles.section, "Influencers by Joined By", { key: "ls", break: true }), ...body] : T(styles.empty, "No influencers match the current filters."),
      footer(T, title)));
}

export async function buildInfluencerListPdf(rows, { criteria = [] } = {}) {
  const photo = await loadPdfHeaderPhoto();
  const seen = new Set();
  const uniq = rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  return renderToBuffer(h(ListDoc, { rows: uniq, criteria, photo, stamp: stampNow() }));
}
