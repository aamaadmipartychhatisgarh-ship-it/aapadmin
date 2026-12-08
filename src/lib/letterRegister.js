import { query, withConnection } from "@/lib/db";
import { docToText } from "@/lib/richText";
import { normalizeDocument } from "@/lib/letterTemplates";
import { ensureLetterTables, letterStatus } from "@/lib/letters";

// ANNOUNCEMENT REGISTER — one register line per person announced in a saved Announcement letter (one line per filled
// table row; a letter without a table gets one line of its own). Lines are rebuilt from the letter every time it is saved,
// and are KEPT when the letter is deleted (marked doc_deleted), so the register is a complete record of old and new
// announcements. Letters saved before the register existed are added the first time it is used.
//
// REFERENCE NUMBERS — AAP/DL/<serial>/<month>/<financial year>, e.g. AAP/DL/301/12/26-27. The serial goes up by one for
// every new announcement (it never goes back, even when a letter is deleted); month and financial year follow today's date
// (India time). A number is never given to two letters: saving a letter whose number is already used by another one either
// moves it to the next free serial (when it is an automatic number) or is refused (when it was typed by hand).
//
// DRAFT / FINAL — only FINAL letters are in the register. A Draft is saved and can be reopened and edited, but has no
// register lines and does not use up a number; when it is marked Final its number is checked (an automatic number someone
// else took meanwhile moves to the next free one) and its register lines are written. Editing a Final letter rewrites its
// lines (never duplicates them).

export const REF_PREFIX = "AAP/DL";
export const REF_FIRST_SERIAL = 301;
const AUTO_REF = /^AAP\/DL\/(\d+)\/(\d{1,2})\/(\d{2}-\d{2})$/i;
const SERIAL_OF = /^AAP\/DL\/(\d+)\//i;

let regReady;
export function ensureRegisterTable() {
  if (!regReady) {
    regReady = (async () => {
      await ensureLetterTables();
      await query(`CREATE TABLE IF NOT EXISTS letter_register (
        id INT AUTO_INCREMENT PRIMARY KEY,
        doc_id INT NULL,
        page_no INT NOT NULL DEFAULT 1,
        row_no INT NOT NULL DEFAULT 0,
        ref_no VARCHAR(120) NOT NULL DEFAULT '',
        ref_serial INT NULL,
        dated VARCHAR(80) NOT NULL DEFAULT '',
        name VARCHAR(255) NOT NULL DEFAULT '',
        designation VARCHAR(255) NOT NULL DEFAULT '',
        lok_sabha VARCHAR(255) NOT NULL DEFAULT '',
        district VARCHAR(255) NOT NULL DEFAULT '',
        vidhan_sabha VARCHAR(255) NOT NULL DEFAULT '',
        block VARCHAR(255) NOT NULL DEFAULT '',
        title VARCHAR(500) NOT NULL DEFAULT '',
        subtitle VARCHAR(1000) NOT NULL DEFAULT '',
        doc_deleted TINYINT NOT NULL DEFAULT 0,
        doc_created_at DATETIME NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_letter_register_doc (doc_id),
        INDEX idx_letter_register_serial (ref_serial)
      ) DEFAULT CHARSET=utf8mb4`);
      // The highest serial ever issued (a deleted / renumbered letter never frees its number for reuse).
      await query(`CREATE TABLE IF NOT EXISTS letter_ref_counter (
        id INT PRIMARY KEY,
        last_serial INT NOT NULL DEFAULT 0
      )`);
      await backfill();
      return true;
    })().catch((e) => { regReady = undefined; throw e; });
  }
  return regReady;
}

// ---- What a letter puts in the register ----------------------------------------------------------------------------
const clean = (v, max = 255) => docToText(v).replace(/\s+/g, " ").trim().slice(0, max);
// Table column → register field, by its heading (Hindi or English). Order matters: "पद नाम" is the Designation, not Name.
const FIELD_RULES = [
  ["designation", /पद|designation|post/i],
  ["lok_sabha", /लोक\s*सभा|लोकसभा|lok\s*sabha|loksabha|parliament/i],
  ["vidhan_sabha", /विधान\s*सभा|विधानसभा|vidhan|assembly|\bac\b/i],
  ["district", /जिला|ज़िला|district/i],
  ["block", /ब्लॉक|ब्लाक|block/i],
  ["name", /नाम|name/i],
];
export function columnField(label) {
  const l = String(label || "");
  for (const [field, re] of FIELD_RULES) if (re.test(l)) return field;
  return null;
}
export const refSerial = (ref) => { const m = SERIAL_OF.exec(String(ref || "").trim()); return m ? Number(m[1]) : null; };

export function registerEntries(rawDoc) {
  const doc = normalizeDocument(rawDoc);
  const ref = String(doc.ref_no || "").trim().slice(0, 120);
  const dated = String(doc.dated || "").trim().slice(0, 80);
  const out = [];
  const headed = doc.pages.find((p) => String(p.title || "").trim() || String(p.subtitle || "").trim()) || doc.pages[0] || {};
  doc.pages.forEach((page, pi) => {
    // Subject = the page's Title and the underlined line under it (a page without its own uses the letter's first ones).
    const own = String(page.title || "").trim() || String(page.subtitle || "").trim();
    const title = String((own ? page.title : headed.title) || "").trim().slice(0, 500);
    const subtitle = String((own ? page.subtitle : headed.subtitle) || "").trim().slice(0, 1000);
    for (const b of page.flow || []) {
      if (b.type !== "table") continue;
      const fields = b.columns.map((c) => columnField(c.label));
      if (!fields.some(Boolean)) continue;
      b.rows.forEach((r, ri) => {
        const e = { page_no: pi + 1, row_no: out.length, ref_no: ref, dated, title, subtitle, name: "", designation: "", lok_sabha: "", district: "", vidhan_sabha: "", block: "" };
        fields.forEach((f, ci) => { if (f && !e[f]) e[f] = clean(r[ci]); });
        if (e.name || e.designation || e.lok_sabha || e.district || e.vidhan_sabha || e.block) out.push(e);
      });
    }
  });
  // A letter with nobody in a table (a notice, a letter…) is still one register line.
  if (!out.length) out.push({ page_no: 1, row_no: 0, ref_no: ref, dated, title: String(headed.title || "").trim().slice(0, 500), subtitle: String(headed.subtitle || "").trim().slice(0, 1000), name: "", designation: "", lok_sabha: "", district: "", vidhan_sabha: "", block: "" });
  return out;
}

const COLS = ["doc_id", "page_no", "row_no", "ref_no", "ref_serial", "dated", "name", "designation", "lok_sabha", "district", "vidhan_sabha", "block", "title", "subtitle", "doc_created_at"];
async function writeEntries(q, docId, doc, createdAt) {
  await q("DELETE FROM letter_register WHERE doc_id = ?", [docId]);
  const rows = registerEntries(doc);
  for (const e of rows) {
    await q(`INSERT INTO letter_register (${COLS.join(", ")}) VALUES (${COLS.map(() => "?").join(", ")})`,
      [docId, e.page_no, e.row_no, e.ref_no, refSerial(e.ref_no), e.dated, e.name, e.designation, e.lok_sabha, e.district, e.vidhan_sabha, e.block, e.title, e.subtitle, createdAt || null]);
  }
  const s = refSerial(doc?.ref_no);
  if (s) await q("UPDATE letter_ref_counter SET last_serial = GREATEST(last_serial, ?) WHERE id = 1", [s]);
  return rows.length;
}

// Letters saved before the register existed → added once (never touches lines that are already there).
async function backfill() {
  await query("INSERT IGNORE INTO letter_ref_counter (id, last_serial) VALUES (1, 0)");
  const docs = await query(`SELECT d.id, d.data, d.created_at FROM letter_docs d
     WHERE NOT EXISTS (SELECT 1 FROM letter_register r WHERE r.doc_id = d.id) AND (d.status IS NULL OR d.status <> 'draft') ORDER BY d.id`);
  for (const d of docs) {
    let doc = {}; try { doc = JSON.parse(d.data); } catch { /* unreadable → an empty line */ }
    await writeEntries(query, d.id, doc, d.created_at);
  }
}

// ---- Reference numbers ---------------------------------------------------------------------------------------------
function istParts(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "numeric" })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { year: Number(p.year), month: Number(p.month) };
}
// Financial year April–March: Dec 2026 → "26-27", Feb 2027 → "26-27", Apr 2027 → "27-28".
export function financialYear(now = new Date()) {
  const { year, month } = istParts(now);
  const start = month >= 4 ? year : year - 1;
  return `${String(start % 100).padStart(2, "0")}-${String((start + 1) % 100).padStart(2, "0")}`;
}
export function formatRef(serial, now = new Date()) {
  return `${REF_PREFIX}/${serial}/${istParts(now).month}/${financialYear(now)}`;
}
async function highestSerial(q) {
  const [{ m }] = await q("SELECT COALESCE(MAX(ref_serial), 0) AS m FROM letter_register");
  const [c] = await q("SELECT last_serial FROM letter_ref_counter WHERE id = 1");
  return Math.max(Number(m) || 0, Number(c?.last_serial) || 0, REF_FIRST_SERIAL - 1);
}
// The number the next new announcement would get (shown in the editor; only fixed when the letter is saved).
export async function suggestRef() {
  await ensureRegisterTable();
  return formatRef((await highestSerial(query)) + 1);
}

// Is this reference number already used by another letter (kept letters and deleted ones alike)?
// A number left only by a DELETED letter may be given back to the same letter saved again ("Delete", then "Save"): those
// old lines are replaced by the re-saved letter's lines.
async function refTakenBy(q, ref, docId) {
  if (!ref) return null;
  const rows = await q("SELECT doc_id, doc_deleted FROM letter_register WHERE LOWER(TRIM(ref_no)) = LOWER(?) AND (doc_id IS NULL OR doc_id <> ?)", [ref.trim(), docId || 0]);
  if (!rows.length) return null;
  if (rows.some((r) => !r.doc_deleted)) return rows.find((r) => !r.doc_deleted);
  await q("DELETE FROM letter_register WHERE LOWER(TRIM(ref_no)) = LOWER(?) AND doc_deleted = 1 AND (doc_id IS NULL OR doc_id <> ?)", [ref.trim(), docId || 0]);
  return null;
}

// Save a letter (new: docId null) together with its register lines, under one lock so two people saving at the same time
// can never get the same reference number. Returns { id, ref_no, renumbered } or { error, status }.
export async function saveLetterWithRegister({ docId = null, doc, title, template, userId, status = null }) {
  await ensureRegisterTable();
  return withConnection(async (conn) => {
    const q = async (sql, p = []) => (await conn.execute(sql, p))[0];
    const [lock] = await q("SELECT GET_LOCK('aap_letter_ref', 15) AS ok");
    if (!lock?.ok) return { error: "Another letter is being saved right now. Please try again.", status: 503 };
    try {
      // Status: as asked; otherwise a stored letter keeps its own, and a new letter starts as a Draft.
      let st = status ? letterStatus(status) : null;
      if (!st && docId) { const [cur] = await q("SELECT status FROM letter_docs WHERE id = ?", [docId]); st = cur ? letterStatus(cur.status) : "draft"; }
      if (!st) st = "draft";
      let ref = String(doc.ref_no || "").trim();
      let renumbered = false;
      const taken = st === "final" ? await refTakenBy(q, ref, docId) : null;
      if (taken) {
        if (AUTO_REF.test(ref)) {
          ref = formatRef((await highestSerial(q)) + 1);   // an automatic number someone else took meanwhile → the next free one
          renumbered = true;
        } else {
          return { error: `Reference No. "${ref}" is already used by another announcement. Please use a different number.`, status: 409 };
        }
      }
      const saved = { ...doc, ref_no: ref };
      const data = JSON.stringify(saved);
      let id = docId, createdAt = null;
      if (docId) {
        const r = await q("UPDATE letter_docs SET title = ?, template = ?, data = ?, status = ?, updated_by_user_id = ? WHERE id = ?",
          [title(saved), template, data, st, userId, docId]);
        if (!r.affectedRows) return { error: "Not found", status: 404 };
        const [row] = await q("SELECT created_at FROM letter_docs WHERE id = ?", [docId]);
        createdAt = row?.created_at || null;
      } else {
        const r = await q("INSERT INTO letter_docs (title, template, data, status, created_by_user_id, updated_by_user_id) VALUES (?, ?, ?, ?, ?, ?)",
          [title(saved), template, data, st, userId, userId]);
        id = r.insertId;
        const [row] = await q("SELECT created_at FROM letter_docs WHERE id = ?", [id]);
        createdAt = row?.created_at || null;
      }
      if (st === "final") await writeEntries(q, id, saved, createdAt);
      else await q("DELETE FROM letter_register WHERE doc_id = ?", [id]);   // a Draft is never in the register
      return { id, ref_no: ref, renumbered, status: st };
    } finally {
      await q("SELECT RELEASE_LOCK('aap_letter_ref')");
    }
  });
}

// A deleted letter stays in the register (marked), so no announcement record is ever lost.
export async function markLetterDeleted(docId) {
  await ensureRegisterTable();
  await query("UPDATE letter_register SET doc_deleted = 1 WHERE doc_id = ?", [docId]);
}

// "Dated" as written on the letter → a sortable "YYYY-MM-DD" (null when it cannot be read).
// Understands 08-12-2026, 8/12/26, 08.12.2026, 2026-12-08, "8 December 2026", "December 8, 2026" and Hindi month names.
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  "जनवरी": 1, "फरवरी": 2, "फ़रवरी": 2, "मार्च": 3, "अप्रैल": 4, "मई": 5, "जून": 6, "जुलाई": 7, "अगस्त": 8, "सितंबर": 9, "सितम्बर": 9,
  "अक्टूबर": 10, "अक्तूबर": 10, "नवंबर": 11, "नवम्बर": 11, "दिसंबर": 12, "दिसम्बर": 12 };
const DEV = "०१२३४५६७८९";
export function datedKey(v) {
  const s = String(v || "").replace(/[०-९]/g, (c) => String(DEV.indexOf(c))).trim();
  if (!s) return null;
  const yy = (y) => (y.length <= 2 ? 2000 + Number(y) : Number(y));
  const out = (y, m, d) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 2200
    ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null);
  const monthOf = (w) => { const k = String(w).toLowerCase(); return MONTHS[k] || MONTHS[k.slice(0, 3)] || null; };
  let m = s.match(/(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})/);
  if (m) return out(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{2,4})/);
  if (m) return out(yy(m[3]), Number(m[2]), Number(m[1]));
  m = s.match(/(\d{1,2})(?:st|nd|rd|th)?[\s,.-]+([A-Za-zऀ-ॿ]+)[\s,.-]+(\d{2,4})/);
  if (m && monthOf(m[2])) return out(yy(m[3]), monthOf(m[2]), Number(m[1]));
  m = s.match(/([A-Za-zऀ-ॿ]+)[\s.-]+(\d{1,2})(?:st|nd|rd|th)?[\s,.-]+(\d{2,4})/);
  if (m && monthOf(m[1])) return out(yy(m[3]), monthOf(m[1]), Number(m[2]));
  return null;
}

// REGISTER ORDER — the LATEST Dated first; letters of the same date by their Reference No. serial (the later number first);
// then by when they were saved. A letter's own lines stay together, in their table order. A letter whose Dated cannot be
// read uses the day it was saved.
export function sortRegister(rows) {
  const day = (r) => datedKey(r.dated) || (r.created_at ? new Date(r.created_at).toISOString().slice(0, 10) : "");
  const serial = (r) => (r.ref_serial != null ? Number(r.ref_serial) : refSerial(r.ref_no)) ?? -1;
  const t = (r) => (r.created_at ? new Date(r.created_at).getTime() : 0);
  // Sort letters (one key per doc), then lay out their lines.
  const byDoc = new Map();
  for (const r of rows) { const k = r.doc_id ?? `x${r.id}`; if (!byDoc.has(k)) byDoc.set(k, []); byDoc.get(k).push(r); }
  const letters = [...byDoc.values()].map((lines) => ({ lines: lines.sort((a, b) => (a.row_no - b.row_no) || (a.id - b.id)), head: lines[0] }));
  letters.sort((A, B) => {
    const a = A.head, b = B.head;
    const da = day(a), db = day(b);
    if (da !== db) return da < db ? 1 : -1;
    const sa = serial(a), sb = serial(b);
    if (sa !== sb) return sb - sa;
    return (t(b) - t(a)) || ((b.doc_id || 0) - (a.doc_id || 0));
  });
  return letters.flatMap((l) => l.lines.map((r) => ({ ...r, dated_key: datedKey(r.dated) })));
}

export async function registerList() {
  await ensureRegisterTable();
  const rows = await query(`SELECT r.id, r.doc_id, r.page_no, r.row_no, r.ref_no, r.ref_serial, r.dated, r.name, r.designation, r.lok_sabha,
                                   r.district, r.vidhan_sabha, r.block, r.title, r.subtitle, r.doc_deleted,
                                   COALESCE(r.doc_created_at, r.created_at) AS created_at
                              FROM letter_register r`);
  return sortRegister(rows);
}
