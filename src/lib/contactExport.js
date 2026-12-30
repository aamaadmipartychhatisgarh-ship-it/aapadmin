import { ensureRfaSchema } from "@/lib/rfa";
import { qualificationLabel } from "@/lib/qualificationOptions";
import { vehicleLabel } from "@/lib/vehicleOptions";
import { occupationLabel } from "@/lib/occupationOptions";
import { ensureProfileExtraColumns } from "@/lib/contactProfileExtras";
import { ensureContactAnnouncementColumns } from "@/lib/announcementPending";
import ExcelJS from "exceljs";
import { Document, Page, View, Text, Image, StyleSheet } from "@react-pdf/renderer";
import { renderToBuffer } from "@/lib/pdf/render";
import React from "react";
import { query } from "@/lib/db";
import { photosToDataUris } from "@/lib/photoDataUri";
import { DESIGNATION_NAMES_SQL, ensureContactDesignationsSchema, attachDesignationWingLists, designationWingText, WING_NOT_SET } from "@/lib/contactDesignations";
import { ensureContactWingsSchema } from "@/lib/contactWings";
import { wingShortLabel } from "@/lib/wingLabel";
import { qualificationLabel as qualOnly } from "@/lib/qualificationOptions";
import { CONTACT_DEFAULT_ORDER_BY } from "@/lib/contactSort";
import { PdfHeader, loadPdfHeaderPhoto, PDF_HEADER_HEIGHT } from "@/lib/pdf/commonHeader";
import { ensureFonts, FONT_FAMILY, cleanPdfText } from "@/lib/pdf/generatePdf";
import { zoneNameSql, effectiveZoneSql } from "@/lib/assignmentRules";
import { zoneStateNameSql, liveStates } from "@/lib/politicalHierarchy";

// Shared Excel export for the Contacts module (admin + supervisor). Both list
// routes build the SAME WHERE clause + params they use for the on-screen table;
// they hand that straight here, so the export ALWAYS matches exactly what the
// user is looking at (filters, search, status, and — for a supervisor — their
// territory scope, since the scope clause is already baked into `where`).

// One row per contact, with every displayable field resolved in a single query
// (no N+1): geography is the contact's own column when set, else derived from
// the district hierarchy; call stats come from a grouped subquery.
export async function fetchContactExportRows(where, params, orderBy) {
  // Designation resolution MUST match the on-screen list exactly: prefer the
  // contact's OWN authoritative designation set (contact_designations, kept
  // current by the edit flow), then the worker's legacy free-text position, then
  // the single legacy designation. The export previously started from w.position,
  // which is NOT rewritten on a designation change — so a contact changed to
  // "Member" still exported the stale "Vidhansabha Prabhari". Using the same
  // COALESCE as the list guarantees the export shows the latest saved designation.
  // Same default as the on-screen list (photo first, then designation priority),
  // so an unsorted export matches the list exactly.
  const order = orderBy && String(orderBy).trim() ? orderBy : CONTACT_DEFAULT_ORDER_BY;
  // The Wing columns read contact_designations.wing / contact_wings / designation_wings - make sure they exist.
  await ensureContactDesignationsSchema();
  await ensureContactWingsSchema();
  await ensureRfaSchema();
  await ensureProfileExtraColumns();
  await ensureContactAnnouncementColumns().catch(() => {});
  const rows = await query(
    `SELECT c.*,
            lw.name AS block_name,
            (SELECT GROUP_CONCAT(cw2.wing ORDER BY cw2.id SEPARATOR ', ') FROM contact_wings cw2 WHERE cw2.contact_id = c.id) AS all_wings,
            w.photo_url AS worker_photo_url,
            u.username AS assigned_caller_name,
            COALESCE(${DESIGNATION_NAMES_SQL}, NULLIF(TRIM(w.position), ''), dsg.name) AS designation_name,
            ${zoneStateNameSql(effectiveZoneSql("c"))} AS state_name,
            ${zoneNameSql("c")} AS zone_name,
            la.name AS assembly_name,
            ld.name AS district_name,
            cl.total_calls, cl.last_call_date,
            (SELECT r.status FROM contact_rfa_reviews r WHERE r.contact_id = c.id AND r.removed_at IS NULL ORDER BY r.id DESC LIMIT 1) AS rfa_status,
            (SELECT r.review_remark FROM contact_rfa_reviews r WHERE r.contact_id = c.id AND r.removed_at IS NULL ORDER BY r.id DESC LIMIT 1) AS rfa_reason
       FROM contacts c
       LEFT JOIN workers w ON w.id = c.worker_id
       LEFT JOIN users u ON u.id = c.assigned_to_user_id
       LEFT JOIN locations ld ON ld.id = c.district_id
       LEFT JOIN locations cz ON cz.id = c.zone_id
       LEFT JOIN locations la ON la.id = c.assembly_id
       LEFT JOIN locations lw ON lw.id = c.ward_id
       LEFT JOIN designations dsg ON dsg.id = c.designation_id
       LEFT JOIN (
         SELECT contact_id, COUNT(*) AS total_calls, MAX(called_at) AS last_call_date
           FROM calls GROUP BY contact_id
       ) cl ON cl.contact_id = c.id
       ${where}
       ORDER BY ${order}`,
    params
  );
  // State column: the State of the contact's Zone; a contact with some location but no Zone-with-a-State (e.g. only an
  // older District) gets the only live State (all of this data is one State's); no location at all → blank.
  const states = await liveStates().catch(() => []);
  const onlyState = states.length === 1 ? states[0].name : "";
  if (onlyState) {
    for (const r of rows) if (!r.state_name && (r.zone_id || r.district_id || r.assembly_id || r.ward_id)) r.state_name = onlyState;
  }
  // Designation–Wing pairs in a SEPARATE query (an export never fails because of them).
  return attachDesignationWingLists(rows);
}

// "DD-MM-YYYY HH:mm" in the application timezone. `dateOnly` drops the time for
// pure-date columns (e.g. follow-up date) so they don't read "… 05:30".
function fmt(v, dateOnly = false) {
  if (!v) return "";
  const d = new Date(v);
  if (isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(d);
  const g = (t) => parts.find((x) => x.type === t)?.value || "";
  const date = `${g("day")}-${g("month")}-${g("year")}`;
  return dateOnly ? date : `${date} ${g("hour")}:${g("minute")}`;
}

// Designation order is the contact's list order; the aligned Wing list matches it 1:1. Wing tags the contact
// holds that belong to no designation row are appended (so every saved Wing is exported).
function wingCell(c) {
  // Wing of each designation (from the Designation–Wing pairs), then saved Wing tags with no designation.
  const aligned = (c.designation_wing_list || []).filter((p) => p.wing).map((p) => p.wing_label || wingShortLabel(p.wing, p.is_main));
  const extra = String(c.all_wings || "").split(", ").filter(Boolean).map((w) => wingShortLabel(w));
  // Each Wing once (the "Designation with Wing" column carries the per-designation mapping).
  return [...new Set([...aligned, ...extra])].join(", ");
}

// The contact's Designation–Wing pairs joined by "; " (falls back to the plain designation for a contact that holds
// no designation rows of its own, e.g. a legacy worker-position designation).
function designationWingCell(c) {
  const tags = String(c.all_wings || "").split(", ").filter(Boolean);
  const text = designationWingText(c.designation_wing_list, "; ", tags);
  if (text) return text;
  // A contact with no assignment rows (legacy worker-position designation): no Wing is saved for it.
  return String(c.designation_name || "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => `${x} – ${WING_NOT_SET}`).join("; ");
}

function statusLabel(c) {
  if (c.is_completed) return "Done";
  if (c.assigned_to_user_id) return "Assigned";
  return "Pool";
}

// Column order matches the requested export spec. `text` columns are forced to
// Excel text so phone numbers / pincodes keep leading zeros and never get
// reformatted into scientific notation. Fields with no backing column resolve
// to "" (kept as columns on purpose, per the spec's "show blank if unavailable").
const COLUMNS = [
  { key: "id", header: "Contact ID", width: 11, get: (c) => c.id },
  { key: "name", header: "Name", width: 24, get: (c) => c.person_name || "" },
  { key: "phone", header: "Mobile Number", width: 16, text: true, get: (c) => c.phone_number || "" },
  { key: "alt_phone", header: "Alternate Mobile", width: 16, text: true, get: (c) => c.alt_phone_number || c.alternate_mobile || "" },
  { key: "designation", header: "Designation", width: 20, get: (c) => c.designation_name || "" },
  // Wing of each designation, same order; standalone Wing tags (no designation) follow.
  { key: "wing", header: "Wing", width: 22, get: (c) => wingCell(c) },
  // Every Designation–Wing pair the contact holds: "Vidhansabha Prabhari — Main Organisation; Lok Sabha Adhyaksh — Mahila Wing".
  { key: "designation_wing", header: "Designation with Wing", width: 40, get: (c) => designationWingCell(c) },
  // Political location in the hierarchy order State → Zone → District → Assembly → Block (no Lok Sabha).
  { key: "state", header: "State", width: 15, get: (c) => c.state_name || "" },
  { key: "zone", header: "Zone", width: 15, get: (c) => c.zone_name || "" },
  { key: "district", header: "District", width: 16, get: (c) => c.district_name || "" },
  { key: "assembly", header: "Assembly", width: 18, get: (c) => c.assembly_name || "" },
  { key: "block", header: "Block", width: 18, get: (c) => c.block_name || "" },
  // Address — three separate columns: House No. / Village Name / Full Address.
  { key: "house_no", header: "House No.", width: 12, text: true, get: (c) => c.house_no || "" },
  { key: "village", header: "Village Name", width: 18, get: (c) => c.village || "" },
  { key: "address", header: "Full Address", width: 30, get: (c) => c.address || "" },
  { key: "pincode", header: "Pincode", width: 11, text: true, get: (c) => c.pincode || "" },
  { key: "qualification", header: "Qualification", width: 22, get: (c) => qualificationLabel(c.qualification, c.education_level) },
  { key: "education_level", header: "Education Level", width: 18, get: (c) => (c.qualification === "literate" ? (qualOnly("literate", c.education_level).split(" – ")[1] || "") : "") },
  { key: "vehicle", header: "Vehicle", width: 14, get: (c) => vehicleLabel(c.vehicle) },
  { key: "age", header: "Age", width: 7, number: true, get: (c) => (c.age != null && c.age !== "" ? Number(c.age) : "") },
  { key: "occupation", header: "Occupation", width: 12, get: (c) => occupationLabel(c.occupation) },
  { key: "occupation_remark", header: "Occupation Remark", width: 30, get: (c) => (c.occupation === "private" ? c.private_remark : c.occupation === "business" ? c.business_remark : "") || "" },
  { key: "permanent_caller_remark", header: "Permanent Caller Remark", width: 40, get: (c) => c.permanent_caller_remark || "" },
  { key: "photo_url", header: "Photo URL", width: 30, get: (c) => c.photo_url || "" },
  { key: "status", header: "Status", width: 12, get: (c) => statusLabel(c) },
  { key: "assigned_caller", header: "Assigned Caller", width: 18, get: (c) => c.assigned_caller_name || "" },
  { key: "assigned_supervisor", header: "Assigned Supervisor", width: 18, get: (c) => c.assigned_supervisor_name || "" },
  { key: "created_by", header: "Created By", width: 16, get: (c) => c.created_by_name || "" },
  { key: "created_date", header: "Created Date", width: 19, get: (c) => fmt(c.created_at) },
  { key: "last_updated", header: "Last Updated", width: 19, get: (c) => fmt(c.updated_at) },
  { key: "last_call_date", header: "Last Call Date", width: 19, get: (c) => fmt(c.last_call_date) },
  { key: "total_calls", header: "Total Calls", width: 11, number: true, get: (c) => Number(c.total_calls || 0) },
  { key: "followup_date", header: "Follow-up Date", width: 15, get: (c) => fmt(c.follow_up_date, true) },
  { key: "complaint_status", header: "Complaint Status", width: 16, get: (c) => c.complaint_status || "" },
  { key: "remarks", header: "Remarks/Notes", width: 32, get: (c) => c.remarks || "" },
  { key: "vip", header: "VIP", width: 7, get: (c) => (c.is_vip ? "Yes" : "") },
  // Review for Announce: the contact's latest review status and its complete reason (the reviewer's remark).
  { key: "rfa_status", header: "RfA Status", width: 12, get: (c) => c.rfa_status || "" },
  { key: "rfa_reason", header: "RfA Reason", width: 45, get: (c) => c.rfa_reason || "" },
  { key: "announcement_status", header: "Announcement Status", width: 14, get: (c) => c.announcement_status || "" },
  { key: "announced_on", header: "Announced On", width: 14, get: (c) => (c.announcement_status === "Announced" && c.announced_on ? fmt(c.announced_on, true) : "") },
];

// Photo is a PDF-only visual column (Excel/CSV can't embed the image), offered in
// the picker so a user can drop it from the PDF too.
export const CONTACT_PDF_PHOTO_KEY = "photo";
// The full set of selectable export columns for the frontend column picker, in
// canonical order — every data column plus the PDF photo column.
export const CONTACT_EXPORT_COLUMNS = [
  ...COLUMNS.map((c) => ({ key: c.key, label: c.header })),
  { key: CONTACT_PDF_PHOTO_KEY, label: "Photo (PDF only)" },
];

// Resolve which DATA columns to emit. `cols` null/undefined → the full default
// set (unchanged behavior). An explicit list → exactly those keys, in canonical
// order (a customized selection). The photo key is not a data column, so it never
// appears here.
function pickColumns(cols) {
  if (cols == null) return COLUMNS;
  const set = new Set(cols);
  return COLUMNS.filter((c) => set.has(c.key));
}

// Build the .xlsx as a Buffer: bold white-on-blue header, frozen first row,
// sized columns, phone/pincode as text. Unicode (Hindi) is preserved natively.
export async function buildContactsWorkbookBuffer(rows, cols) {
  const columns = pickColumns(cols);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Contacts", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = columns.map((col) => ({ header: col.header, key: col.key, width: col.width }));

  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF164FA3" } };
  header.alignment = { vertical: "middle" };
  header.height = 20;

  for (const c of rows) {
    const row = ws.addRow(columns.map((col) => col.get(c)));
    columns.forEach((col, i) => {
      const cell = row.getCell(i + 1);
      if (col.text) { cell.value = String(col.get(c) ?? ""); cell.numFmt = "@"; }
    });
  }
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

// Build a UTF-8 CSV string from the SAME selected COLUMNS as the .xlsx export, so
// both formats are byte-for-byte consistent in content. A leading BOM makes Excel
// open Unicode (Hindi) correctly; RFC-4180 quoting handles commas/quotes/newlines.
export function buildContactsCsv(rows, cols) {
  const columns = pickColumns(cols);
  const esc = (v) => {
    const s = v == null ? "" : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((col) => esc(col.header)).join(",")];
  for (const c of rows) lines.push(columns.map((col) => esc(col.get(c))).join(","));
  return "\uFEFF" + lines.join("\r\n");
}

// A focused, readable column set for the PDF (the .xlsx keeps every field; a PDF
// page can't fit 24 columns legibly). Covers the spec's requested fields.
const PDF_COLUMNS = [
  { header: "Name", flex: 2, get: (c) => c.person_name || "" },
  { header: "Mobile", flex: 1.5, get: (c) => c.phone_number || "" },
  { header: "Designation with Wing", flex: 2.6, get: (c) => designationWingCell(c) },
  { header: "Zone", flex: 1.2, get: (c) => c.zone_name || "" },
  { header: "District", flex: 1.4, get: (c) => c.district_name || "" },
  { header: "Assembly", flex: 1.4, get: (c) => c.assembly_name || "" },
  { header: "Address", flex: 2.2, get: (c) => c.address || "" },
  { header: "Status", flex: 0.9, get: (c) => statusLabel(c) },
];

const PHOTO_FLEX = 0.7;
const pdfStyles = StyleSheet.create({
  page: { paddingTop: PDF_HEADER_HEIGHT + 10, paddingBottom: 22, paddingHorizontal: 22, fontSize: 8, fontFamily: "Helvetica" },
  title: { fontSize: 15, fontFamily: "Helvetica-Bold", marginBottom: 2 },
  subtitle: { fontSize: 9, color: "#555", marginBottom: 10 },
  row: { flexDirection: "row", borderBottom: 1, borderColor: "#eee", paddingVertical: 3, alignItems: "flex-start" },
  headerRow: { backgroundColor: "#164FA3", paddingVertical: 5, alignItems: "center" },
  cell: { paddingHorizontal: 3 },
  cellHeader: { paddingHorizontal: 3, color: "#fff", fontFamily: "Helvetica-Bold" },
  photoWrap: { flex: PHOTO_FLEX, alignItems: "center", justifyContent: "center" },
  photoImg: { width: 28, height: 28, borderRadius: 3, objectFit: "contain" },
  photoPlaceholder: { width: 26, height: 26, borderRadius: 3, backgroundColor: "#E7EDF6", alignItems: "center", justifyContent: "center" },
  photoInitials: { fontSize: 8, color: "#164FA3", fontFamily: "Helvetica-Bold" },
  empty: { marginTop: 16, color: "#888", fontSize: 10 },
});

// Photo cell — the record's OWN embedded image, or an initials placeholder when
// there is no photo (never a broken image, never another record's picture).
export function photoInitials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
export function PdfPhotoCell({ dataUri, name }) {
  if (dataUri) {
    return React.createElement(View, { style: pdfStyles.photoWrap },
      React.createElement(Image, { src: dataUri, style: pdfStyles.photoImg }));
  }
  return React.createElement(View, { style: pdfStyles.photoWrap },
    React.createElement(View, { style: pdfStyles.photoPlaceholder },
      React.createElement(Text, { style: pdfStyles.photoInitials }, photoInitials(name))));
}

// Rough number of text lines a cell needs in its column (8pt text, ~4.4pt per character), counting every paragraph. Used only to decide
// whether a row can be kept on one page; the real wrapping is done by the PDF library.
const PAGE_CONTENT_WIDTH = 842 - 44;
const MAX_KEEP_TOGETHER_LINES = 30;
// Unbroken runs (ids, URLs, "aaaa…") cannot wrap on their own and would be clipped by the
// cell. Put them on separate lines every few characters; no character is added or dropped
// (a hyphen from automatic hyphenation would alter the saved value).
function breakLongTokens(text, widthPt) {
  const chunk = Math.max(6, Math.min(20, Math.floor(widthPt / 6.5)));
  const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return text.replace(new RegExp(`\\S{${chunk + 4},}`, "g"), (t) => {
    const g = Array.from(seg.segment(t), (x) => x.segment);
    const out = [];
    for (let i = 0; i < g.length; i += chunk) out.push(g.slice(i, i + chunk).join(""));
    return out.join("\n");
  });
}
function estimateLines(text, widthPt) {
  const cpl = Math.max(4, Math.floor(widthPt / 4.4));
  return String(text ?? "").split("\n").reduce((n, para) => n + Math.max(1, Math.ceil(para.length / cpl)), 0);
}

function ContactsPdfDoc({ rows, photos, subtitle, columns, includePhoto, headerPhoto }) {
  // The Address (like every free-text column) used Helvetica, which has NO Devanagari glyphs, so Hindi addresses came out blank or
  // garbled. Use the bundled Noto Sans Devanagari (it carries the Latin glyphs too) whenever it is available.
  const uni = ensureFonts();
  const font = uni ? { fontFamily: FONT_FAMILY } : {};
  const fontBold = uni ? { fontFamily: FONT_FAMILY, fontWeight: 700 } : { fontFamily: "Helvetica-Bold" };
  const totalFlex = columns.reduce((a, c) => a + c.flex, includePhoto ? PHOTO_FLEX : 0);
  return React.createElement(Document, null,
    React.createElement(Page, { size: "A4", orientation: "landscape", style: [pdfStyles.page, font] },
      React.createElement(PdfHeader, { photo: headerPhoto, subtitle: "Contacts Export" }),
      React.createElement(Text, { style: pdfStyles.title }, "Contacts Export"),
      React.createElement(Text, { style: pdfStyles.subtitle }, subtitle),
      React.createElement(View, { style: [pdfStyles.row, pdfStyles.headerRow] },
        [includePhoto && React.createElement(Text, { key: "ph", style: [pdfStyles.cellHeader, fontBold, { flex: PHOTO_FLEX, textAlign: "center" }] }, "Photo"),
         ...columns.map((c, i) => React.createElement(Text, { key: i, style: [pdfStyles.cellHeader, fontBold, { flex: c.flex }] }, c.header))]),
      rows.length === 0
        ? React.createElement(Text, { style: pdfStyles.empty }, "No contacts match the current selection.")
        : rows.map((r, i) => {
            // The complete saved value, only cleaned of control characters (never shortened); long text wraps inside its column and the
            // row grows with it. A row is kept on one page unless it is so tall it could not fit one - then it flows onto the next page
            // (nothing is ever cut off).
            const texts = columns.map((col, j) => breakLongTokens(cleanPdfText(col.get(r)), PAGE_CONTENT_WIDTH * col.flex / totalFlex - 6));
            const maxLines = Math.max(...texts.map((tx, j) => estimateLines(tx, PAGE_CONTENT_WIDTH * columns[j].flex / totalFlex - 6)));
            return React.createElement(View, { key: i, style: pdfStyles.row, wrap: maxLines > MAX_KEEP_TOGETHER_LINES },
              [includePhoto && React.createElement(PdfPhotoCell, { key: "ph", dataUri: photos[i], name: r.person_name }),
               ...columns.map((col, j) => React.createElement(Text, { key: j, style: [pdfStyles.cell, { flex: col.flex }] }, texts[j]))]);
          })
    )
  );
}

// Build the contacts export as a landscape PDF table. `cols` (optional) selects
// which columns appear: null → the default focused column set + photo (unchanged);
// an explicit list → exactly those columns, and the photo only when its key is
// included. Each row shows that contact's OWN photo (embedded from durable
// storage; initials placeholder when none) when the photo column is on.
export async function buildContactsPdfBuffer(rows, subtitle = "", cols) {
  const sub = subtitle || `${rows.length} contact${rows.length === 1 ? "" : "s"} · ${new Date().toLocaleString("en-GB")}`;
  const includePhoto = cols == null || cols.includes(CONTACT_PDF_PHOTO_KEY);
  // Default keeps the hand-tuned focused layout; a custom selection derives a
  // sensible flex from each column's Excel width.
  const columns = cols == null
    ? PDF_COLUMNS
    : COLUMNS.filter((c) => cols.includes(c.key)).map((c) => ({ header: c.header, flex: Math.max(0.8, c.width / 12), get: c.get }));
  // Only resolve photos when the photo column is actually shown.
  const photos = includePhoto
    ? await photosToDataUris(rows.map((r) => r.photo_url || r.worker_photo_url || null))
    : [];
  const embedded = photos.filter(Boolean).length;
  console.log(`[Contacts PDF] ${rows.length} rows, ${columns.length} cols, photo=${includePhoto}, ${embedded} photos embedded`);
  const headerPhoto = await loadPdfHeaderPhoto();
  return renderToBuffer(React.createElement(ContactsPdfDoc, { rows, photos, subtitle: sub, columns, includePhoto, headerPhoto }));
}

// Descriptive, timestamped filename (application timezone). `ext` picks the
// extension so the same helper serves the .xlsx, .csv and .pdf exports.
export function contactsExportFilename(isSupervisor, ext = "xlsx") {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const g = (t) => parts.find((x) => x.type === t)?.value || "";
  const stamp = `${g("year")}-${g("month")}-${g("day")}_${g("hour")}-${g("minute")}`;
  return `${isSupervisor ? "Supervisor_Contacts_Export" : "Contacts_Export"}_${stamp}.${ext}`;
}
