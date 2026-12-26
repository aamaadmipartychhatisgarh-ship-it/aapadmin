import { query } from "@/lib/db";
import { ensureRfaSchema, alreadyEnteredMap } from "@/lib/rfa";
import { effectiveZoneSql } from "@/lib/assignmentRules";
import { normalizeDocument } from "@/lib/letterTemplates";
import { docToText } from "@/lib/richText";
import { columnField } from "@/lib/letterRegister";

// ANNOUNCEMENT PENDING — contacts whose RfA review is "Correct" and who have not yet been announced in a FINAL letter.
// Read live from the RfA reviews (never copied). A Draft letter changes nothing here; marking a letter Final records the
// people it announces in announcement_pending_done, which removes exactly them from the list (Zone-wise, by RfA review).
// Additive only: one new table, nothing is dropped or rewritten.
let ready;
export function ensureAnnouncementPendingTable() {
  if (!ready) {
    ready = (async () => {
      await ensureRfaSchema();
      await query(`CREATE TABLE IF NOT EXISTS announcement_pending_done (
        rfa_review_id INT PRIMARY KEY,
        contact_id INT NULL,
        doc_id INT NULL,
        done_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_ann_pending_doc (doc_id)
      ) DEFAULT CHARSET=utf8mb4`);
      // state: 'announced' (a Final letter or the Announced button), 'pending' (put back with the Pending button),
      // 'deleted' (removed with Delete — kept, never erased, only left out of the page).
      const have = new Set((await query(`SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'announcement_pending_done'`)).map((r) => r.c));
      for (const [n, ddl] of [["state", "VARCHAR(16) NOT NULL DEFAULT 'announced'"], ["ref_no", "VARCHAR(120) NULL"], ["updated_by", "INT NULL"], ["updated_at", "DATETIME NULL"]]) {
        if (!have.has(n)) { try { await query(`ALTER TABLE announcement_pending_done ADD COLUMN ${n} ${ddl}`); } catch (e) { if (!/duplicate column/i.test(e?.message || "")) throw e; } }
      }
      await ensureContactAnnouncementColumns();
      await ensureRfaWorkflowHistoryTable();
      // People announced by Final letters BEFORE the contact columns existed: copy that onto their contact once
      // (only contacts with no Announcement Status yet — nothing set later is overwritten).
      await query(
        `UPDATE contacts c JOIN announcement_pending_done d ON d.contact_id = c.id AND d.state = 'announced'
            SET c.announcement_status = 'Announced', c.announced_on = d.done_at, c.announcement_doc_id = d.doc_id,
                c.announcement_ref = COALESCE(d.ref_no, (SELECT MAX(lr.ref_no) FROM letter_register lr WHERE lr.doc_id = d.doc_id))
          WHERE c.announcement_status IS NULL`
      ).catch((e) => console.error("[announcement-pending] backfill contacts:", e?.message || e));
      return true;
    })().catch((e) => { ready = undefined; throw e; });
  }
  return ready;
}

// The contact's own announcement record, shown in the Contact List: Announcement Status (Announced / Pending), Announced On
// (the date the letter was marked Final, or the Announced button was used) and the Announcement Letter (doc id + ref no).
let contactCols;
export function ensureContactAnnouncementColumns() {
  if (!contactCols) {
    contactCols = (async () => {
      const have = new Set((await query(`SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contacts'
          AND COLUMN_NAME IN ('announcement_status','announced_on','announcement_doc_id','announcement_ref','rfa_review_id')`)).map((r) => r.c));
      // rfa_review_id — the RfA record this contact's announcement came from ("Convert to Contact" on the RfA Review List,
      // or a Final letter / the Announced button of Announcement Pending). Additive, nullable.
      for (const [n, ddl] of [["announcement_status", "VARCHAR(16) NULL"], ["announced_on", "DATETIME NULL"], ["announcement_doc_id", "INT NULL"], ["announcement_ref", "VARCHAR(120) NULL"], ["rfa_review_id", "INT NULL"]]) {
        if (!have.has(n)) { try { await query(`ALTER TABLE contacts ADD COLUMN ${n} ${ddl}`); } catch (e) { if (!/duplicate column/i.test(e?.message || "")) throw e; } }
      }
      return true;
    })().catch((e) => { contactCols = undefined; throw e; });
  }
  return contactCols;
}

// Is it safe to read the contact announcement columns (without creating them)? Used by the Contact List.
export async function hasContactAnnouncementColumns() {
  try { await ensureContactAnnouncementColumns(); return true; } catch { return false; }
}

const DESIGNATION_SQL = `COALESCE(
  (SELECT GROUP_CONCAT(DISTINCT dz.name ORDER BY dz.name SEPARATOR ', ') FROM contact_designations cdz JOIN designations dz ON dz.id = cdz.designation_id WHERE cdz.contact_id = c.id),
  (SELECT dy.name FROM designations dy WHERE dy.id = c.designation_id))`;

// The list: one row per Correct (still active) RfA review, with the Zone it belongs to and its announcement state.
//   view "pending"   → not announced (no record, or put back with Pending)   [default]
//   view "announced" → announced (Final letter or the Announced button)
//   view "all"       → both. Deleted rows are never listed.
export async function pendingList(view = "pending") {
  await ensureAnnouncementPendingTable();
  const hasCd = (await query("SHOW TABLES LIKE 'contact_designations'")).length > 0;
  const stateWhere = view === "announced" ? "d.state = 'announced'"
    : view === "all" ? "(d.rfa_review_id IS NULL OR d.state IN ('announced','pending'))"
    : "(d.rfa_review_id IS NULL OR d.state = 'pending')";
  const rows = await query(
    `SELECT r.id AS rfa_id, c.id AS contact_id, c.person_name AS name,
            ${hasCd ? DESIGNATION_SQL : "(SELECT dy.name FROM designations dy WHERE dy.id = c.designation_id)"} AS designation,
            ld.name AS district, la.name AS vidhan_sabha, lw.name AS block,
            z.id AS zone_id, z.name AS zone_name, r.reviewed_at,
            CASE WHEN d.state = 'announced' THEN 'announced' ELSE 'pending' END AS state,
            CASE WHEN d.state = 'announced' THEN COALESCE(c.announced_on, d.done_at) END AS announced_on,
            CASE WHEN d.state = 'announced' THEN d.doc_id END AS doc_id,
            CASE WHEN d.state = 'announced' THEN d.ref_no END AS ref_no
       FROM contact_rfa_reviews r
       JOIN contacts c ON c.id = r.contact_id
       LEFT JOIN announcement_pending_done d ON d.rfa_review_id = r.id
       LEFT JOIN locations la ON la.id = c.assembly_id
       LEFT JOIN locations ld ON ld.id = c.district_id
       LEFT JOIN locations lw ON lw.id = c.ward_id
       LEFT JOIN locations z ON z.id = ${effectiveZoneSql("c")}
      WHERE r.status = 'Correct' AND r.active_contact_id IS NOT NULL AND r.removed_at IS NULL AND ${stateWhere}
      ORDER BY (z.name IS NULL), z.name, c.person_name, r.id
      LIMIT 5000`
  );
  // Only a successfully Correct RfA that is NOT "Already Entered" (same person already in the Contact List) is transferred.
  const dup = await alreadyEnteredMap(rows.map((x) => x.contact_id)).catch(() => new Map());
  return rows.filter((x) => x.state === "announced" || !dup.has(Number(x.contact_id))).map((x) => ({ ...x, name: x.name || "", designation: x.designation || "", district: x.district || "", vidhan_sabha: x.vidhan_sabha || "", block: x.block || "" }));
}

// Record announcement state for RfA reviews and mirror it on each contact.
//   announced → state announced at `when`, letter docId / refNo (null for the Announced button);
//   pending   → state pending, the contact's Announcement Status back to Pending (date / letter cleared);
//   deleted   → left out of the page (the record is kept; the contact is not touched).
// The ACTUAL announcement date written in the letter's "Dated" field (e.g. 17-12-2026, 17/12/2026, 2026-12-17,
// 17 Dec 2026, Devanagari digits) → "YYYY-MM-DD", or null when it cannot be read. Never falls back to today's date or the
// letter's creation date.
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  "जनवरी": 1, "फरवरी": 2, "मार्च": 3, "अप्रैल": 4, "मई": 5, "जून": 6, "जुलाई": 7, "अगस्त": 8, "सितंबर": 9, "सितम्बर": 9, "अक्टूबर": 10, "नवंबर": 11, "नवम्बर": 11, "दिसंबर": 12, "दिसम्बर": 12 };
export function parseLetterDate(raw) {
  let s = String(raw ?? "").replace(/[०-९]/g, (d) => String("०१२३४५६७८९".indexOf(d))).trim().toLowerCase();
  if (!s) return null;
  const ok = (y, m, d) => {
    y = Number(y); m = Number(m); d = Number(d);
    if (y < 100) y += 2000;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (!(y >= 2000 && y <= 2100) || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  };
  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return ok(m[1], m[2], m[3]);
  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) return ok(m[3], m[2], m[1]);
  m = s.match(/(\d{1,2})(?:st|nd|rd|th)?[\s,-]+([a-z\u0900-\u097f]+)[\s,.-]+(\d{4})/);
  if (m) { const mo = MONTHS[m[2]] || MONTHS[m[2].slice(0, 3)]; return mo ? ok(m[3], mo, m[1]) : null; }
  m = s.match(/([a-z]+)[\s.-]+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/);
  if (m) { const mo = MONTHS[m[1]] || MONTHS[m[1].slice(0, 3)]; return mo ? ok(m[3], mo, m[2]) : null; }
  return null;
}

// Mirror an announcement state onto the contact (the Contact List's Announcement Status / Announced On / Letter).
//   announced → Announced, the date (`announcedOn`; undefined = now), the letter, and the RfA record it came from;
//   pending   → Pending, date / letter cleared. `onlyFromRfaId` = only when the contact's announcement came from that RfA
//               record (the RfA workflow never resets an announcement that came from somewhere else).
async function mirrorContact(contactId, state, { rfaId = null, docId = null, refNo = null, announcedOn, onlyFromRfaId = null } = {}) {
  if (!contactId) return 0;
  if (state === "announced") {
    // A Final letter → the date written in the letter (announcedOn; null when unreadable). The Announced button (no
    // letter) → the day it was pressed.
    const res = await query(`UPDATE contacts SET announcement_status = 'Announced', announced_on = ${announcedOn === undefined ? "NOW()" : "?"}, announcement_doc_id = ?, announcement_ref = ?,
        rfa_review_id = COALESCE(?, rfa_review_id) WHERE id = ?`,
      [...(announcedOn === undefined ? [] : [announcedOn]), docId, refNo, rfaId, contactId]);
    return res.affectedRows || 0;
  }
  if (state === "pending") {
    const res = await query(`UPDATE contacts SET announcement_status = 'Pending', announced_on = NULL, announcement_doc_id = NULL, announcement_ref = NULL
        WHERE id = ?${onlyFromRfaId ? " AND rfa_review_id = ? AND announcement_status = 'Announced'" : ""}`, onlyFromRfaId ? [contactId, onlyFromRfaId] : [contactId]);
    return res.affectedRows || 0;
  }
  return 0;
}

async function setState(items, state, { docId = null, refNo = null, userId = null, userName = null, announcedOn, action = null } = {}) {
  let n = 0;
  for (const it of items) {
    const [prev] = await query("SELECT state FROM announcement_pending_done WHERE rfa_review_id = ?", [it.rfa_id]);
    await query(
      `INSERT INTO announcement_pending_done (rfa_review_id, contact_id, doc_id, done_at, state, ref_no, updated_by, updated_at)
       VALUES (?, ?, ?, NOW(), ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE contact_id = VALUES(contact_id), state = VALUES(state), updated_by = VALUES(updated_by), updated_at = NOW(),
         doc_id = IF(VALUES(state) = 'announced', VALUES(doc_id), doc_id), ref_no = IF(VALUES(state) = 'announced', VALUES(ref_no), ref_no),
         done_at = IF(VALUES(state) = 'announced', NOW(), done_at)`,
      [it.rfa_id, it.contact_id || null, docId, state, refNo, userId]
    );
    await mirrorContact(it.contact_id, state, { rfaId: it.rfa_id, docId, refNo, announcedOn });
    await recordRfaHistory({ rfaReviewId: it.rfa_id, contactId: it.contact_id, action: action || state, fromState: prev?.state || "review", toState: state,
      userId, userName: userName || (docId ? `Final letter #${docId}` : null), note: refNo ? `Ref ${refNo}` : null });
    n++;
  }
  return n;
}

// Announced / Pending / Delete buttons on the page. `ids` = RfA review ids; only Correct, active reviews are touched.
export async function applyAction(action, ids, userId, userName = null) {
  await ensureAnnouncementPendingTable();
  const list = [...new Set((ids || []).map(Number).filter((x) => Number.isInteger(x) && x > 0))];
  if (!list.length) return 0;
  const rows = await query(
    `SELECT r.id AS rfa_id, r.contact_id FROM contact_rfa_reviews r
      WHERE r.status = 'Correct' AND r.active_contact_id IS NOT NULL AND r.removed_at IS NULL AND r.id IN (${list.map(() => "?").join(",")})`, list);
  const state = action === "announced" ? "announced" : action === "pending" ? "pending" : action === "delete" ? "deleted" : null;
  if (!state) throw new Error("Unknown action");
  return setState(rows, state, { userId, userName, action: `ann_page_${action}` });
}

// Is this person's name still in the table? Exact, or still recognisably the same after a spelling correction in the
// letter (e.g. the Hindi name edited by hand: "मधु यादव" → "मधु यादव जी" / "मधू यादव"). A row deleted from the table
// matches nothing, so that person stays Pending.
function editDistance(a, b) {
  const m = a.length, n = b.length;
  if (!m || !n) return m + n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function nameInTable(name, tableNames) {
  const n = norm(name);
  if (!n) return false;
  if (tableNames.has(n)) return true;
  for (const t of tableNames) {
    if (n.length >= 3 && t.length >= 3 && (t.includes(n) || n.includes(t))) return true;
    if (editDistance(n, t) <= Math.max(2, Math.floor(Math.max(n.length, t.length) * 0.3))) return true;
  }
  return false;
}

const norm = (v) => docToText(v).replace(/\s+/g, " ").trim().toLowerCase();

// A letter was marked FINAL → remove from Pending exactly the people it announces.
//   1. Rows pasted from the Pending page carry their RfA review ids (table.pending_refs). Each such person is removed
//      when their name is still in that table of the final letter (a row deleted before finalising stays pending).
//   2. Any other name in the letter's tables removes a pending person with that same name — only when it is
//      unambiguous (one pending match), or when the row's Vidhan Sabha / District also matches.
// Returns the number of people removed.
export async function markAnnouncedFromLetter(docId, rawDoc) {
  await ensureAnnouncementPendingTable();
  const doc = normalizeDocument(rawDoc);
  const pending = await pendingList();
  if (!pending.length) return 0;
  const byId = new Map(pending.map((p) => [Number(p.rfa_id), p]));
  const done = new Set();
  for (const page of doc.pages) {
    for (const b of page.flow || []) {
      if (b.type !== "table") continue;
      const fields = b.columns.map((c) => columnField(c.label));
      const nameCol = fields.indexOf("name");
      const tableNames = new Set(nameCol >= 0 ? b.rows.map((r) => norm(r[nameCol])).filter(Boolean) : b.rows.flatMap((r) => r.map(norm)).filter(Boolean));
      // 1. by RfA review id (verified by the name still being in the table — as copied, or as converted to Hindi)
      for (const ref of Array.isArray(b.pending_refs) ? b.pending_refs : []) {
        const p = byId.get(Number(ref?.id));
        if (p && [p.name, ref?.name, ref?.name_hi].some((n) => nameInTable(n, tableNames))) done.add(p.rfa_id);
      }
      // 2. by name
      if (nameCol < 0) continue;
      const col = (f) => fields.indexOf(f);
      for (const r of b.rows) {
        const nm = norm(r[nameCol]);
        if (!nm) continue;
        let cands = pending.filter((p) => !done.has(p.rfa_id) && norm(p.name) === nm);
        if (cands.length > 1) {
          const vs = col("vidhan_sabha") >= 0 ? norm(r[col("vidhan_sabha")]) : "";
          const ds = col("district") >= 0 ? norm(r[col("district")]) : "";
          cands = cands.filter((p) => (vs && norm(p.vidhan_sabha) === vs) || (ds && norm(p.district) === ds));
        }
        if (cands.length === 1) done.add(cands[0].rfa_id);
      }
    }
  }
  const refNo = String(doc.ref_no || rawDoc?.ref_no || "").trim().slice(0, 120) || null;
  const announcedOn = parseLetterDate(doc.dated ?? rawDoc?.dated);
  await setState([...done].map((id) => byId.get(Number(id))).filter(Boolean), "announced", { docId: docId || null, refNo, announcedOn, action: "letter_final" });
  // A Final letter corrected and saved again (e.g. its date fixed): the people it ALREADY announced follow its latest date / ref.
  if (docId) {
    await query("UPDATE contacts SET announced_on = ?, announcement_ref = COALESCE(?, announcement_ref) WHERE announcement_doc_id = ? AND announcement_status = 'Announced'",
      [announcedOn, refNo, docId]).catch((e) => console.error("[announcement-pending] resync date:", e?.message || e));
  }
  return done.size;
}

// ─── RfA WORKFLOW (RfA Review List → Announced → Contact / Pending) ───────────────────────────────────────────────────
// The same records as Announcement Pending (announcement_pending_done, one row per RfA review) — nothing is duplicated:
//   review   (no row yet)  a Correct, still-active RfA review in the RfA Review List
//   announced              the Announced section ("Announced" on a Correct review, or "Convert to Announcement" from Pending)
//   pending                the Pending section ("Pending" from Announced)
//   deleted                removed on the Announcement Pending page — kept, no workflow action
// "Convert to Contact" (Announced only) updates the SAME linked Contact List record (announcement_status = Announced,
// announced_on, announcement_doc_id / announcement_ref, rfa_review_id = this review) — a second contact is never created.
// Every change is written to rfa_workflow_history (never deleted).
let histReady;
export function ensureRfaWorkflowHistoryTable() {
  if (!histReady) {
    histReady = query(`CREATE TABLE IF NOT EXISTS rfa_workflow_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        rfa_review_id INT NOT NULL,
        contact_id INT NULL,
        action VARCHAR(40) NOT NULL,
        from_state VARCHAR(20) NULL,
        to_state VARCHAR(20) NULL,
        user_id INT NULL,
        user_name VARCHAR(150) NULL,
        note VARCHAR(255) NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        KEY idx_rfa_wf_review (rfa_review_id),
        KEY idx_rfa_wf_contact (contact_id)
      ) DEFAULT CHARSET=utf8mb4`).then(() => true).catch((e) => { histReady = undefined; throw e; });
  }
  return histReady;
}

export async function recordRfaHistory({ rfaReviewId, contactId = null, action, fromState = null, toState = null, userId = null, userName = null, note = null }) {
  try {
    await ensureRfaWorkflowHistoryTable();
    await query(
      `INSERT INTO rfa_workflow_history (rfa_review_id, contact_id, action, from_state, to_state, user_id, user_name, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [rfaReviewId, contactId || null, String(action).slice(0, 40), fromState, toState, userId || null, userName ? String(userName).slice(0, 150) : null, note ? String(note).slice(0, 255) : null]
    );
  } catch (e) { console.error("[rfa-workflow] history:", e?.sqlMessage || e?.message || e); }
}

export async function rfaWorkflowHistory(rfaReviewId) {
  await ensureRfaWorkflowHistoryTable();
  return query(`SELECT id, rfa_review_id, contact_id, action, from_state, to_state, user_id, user_name, note, created_at
      FROM rfa_workflow_history WHERE rfa_review_id = ? ORDER BY id DESC LIMIT 200`, [rfaReviewId]);
}

export const RFA_WORKFLOW_ACTIONS = {
  announced: { from: "review", to: "announced", label: "Announced" },
  convert_contact: { from: "announced", to: "announced", label: "Convert to Contact" },
  pending: { from: "announced", to: "pending", label: "Pending" },
  convert_announcement: { from: "pending", to: "announced", label: "Convert to Announcement" },
};
const STATE_LABEL = { review: "the RfA Review List", announced: "Announced", pending: "Pending", deleted: "deleted on Announcement Pending" };

// Run ONE workflow action on RfA review `rid`. The caller has already checked who may act (RfA access + Zone scope).
// Returns { status, body }: 200 done (or "already converted" — nothing changed), 404 not found, 409 not allowed from the
// record's current state (each transition is checked here, and again in the conditional UPDATE, so a double click or two
// users at once cannot apply it twice).
export async function rfaWorkflowAction(action, rid, { userId = null, userName = null } = {}) {
  const def = RFA_WORKFLOW_ACTIONS[action];
  if (!def) return { status: 400, body: { message: "Unknown action." } };
  await ensureAnnouncementPendingTable();
  const [r] = await query(
    `SELECT r.id, r.contact_id, r.status, r.active_contact_id, r.removed_at, d.state, d.done_at, d.doc_id, d.ref_no,
            c.id AS cid, c.announcement_status, c.rfa_review_id AS c_rfa
       FROM contact_rfa_reviews r
       LEFT JOIN announcement_pending_done d ON d.rfa_review_id = r.id
       LEFT JOIN contacts c ON c.id = r.contact_id
      WHERE r.id = ?`, [rid]);
  if (!r) return { status: 404, body: { message: "RfA record not found." } };
  // Eligible = review status Correct, still active (not released / removed) and the contact still exists.
  if (r.status !== "Correct" || !r.active_contact_id || r.removed_at || !r.cid) {
    return { status: 409, body: { message: `Only a Correct, active RfA record can be announced (this one is ${r.removed_at ? "removed" : !r.cid ? "linked to a contact that no longer exists" : r.status}).` } };
  }
  const cur = r.state || "review";
  const conflict = () => ({ status: 409, body: { message: `“${def.label}” is not allowed here: this record is in ${STATE_LABEL[cur] || cur}.`, state: cur } });
  if (cur !== def.from) return conflict();
  const who = { userId, userName };
  const hist = (fromState, toState, note = null) => recordRfaHistory({ rfaReviewId: rid, contactId: r.contact_id, action, fromState, toState, ...who, note });

  if (action === "announced") {
    // Same rule as Announcement Pending: an "Already Entered" record (the person is already another Contact List record)
    // is not transferred — remove it from the RfA list instead.
    if ((await alreadyEnteredMap([r.contact_id]).catch(() => new Map())).has(Number(r.contact_id))) {
      return { status: 409, body: { message: "This person is Already Entered in the Contact List — remove the RfA entry instead of announcing it." } };
    }
    try {
      await query(`INSERT INTO announcement_pending_done (rfa_review_id, contact_id, doc_id, done_at, state, ref_no, updated_by, updated_at)
          VALUES (?, ?, NULL, NOW(), 'announced', NULL, ?, NOW())`, [rid, r.contact_id, userId]);
    } catch (e) {
      if (e?.code === "ER_DUP_ENTRY") return { status: 409, body: { message: "This record was already moved (refresh the list)." } };
      throw e;
    }
    await hist("review", "announced");
    return { status: 200, body: { ok: true, state: "announced", message: "Moved to Announced." } };
  }
  if (action === "pending" || action === "convert_announcement") {
    const res = await query(
      `UPDATE announcement_pending_done SET state = ?, updated_by = ?, updated_at = NOW()${def.to === "announced" ? ", done_at = NOW()" : ""}
        WHERE rfa_review_id = ? AND state = ?`, [def.to, userId, rid, def.from]);
    if (!res.affectedRows) return conflict();
    // Back to Pending: a contact whose announcement came from THIS record ("Convert to Contact") goes back to Pending too,
    // like the Pending button of Announcement Pending. Any other announcement on the contact is left as it is.
    if (def.to === "pending") await mirrorContact(r.contact_id, "pending", { onlyFromRfaId: rid });
    await hist(def.from, def.to);
    return { status: 200, body: { ok: true, state: def.to, message: def.to === "pending" ? "Moved to Pending." : "Moved back to Announced." } };
  }
  // convert_contact — update the linked contact once; repeating it changes nothing.
  if (r.announcement_status === "Announced" && Number(r.c_rfa) === rid) {
    return { status: 200, body: { ok: true, already: true, state: "announced", message: "Already converted — the Contact List record already shows this announcement." } };
  }
  const res = await query(
    `UPDATE contacts SET announcement_status = 'Announced', announced_on = COALESCE(?, NOW()), announcement_doc_id = ?,
            announcement_ref = COALESCE(?, ?), rfa_review_id = ?
      WHERE id = ? AND NOT (announcement_status <=> 'Announced' AND rfa_review_id <=> ?)`,
    [r.done_at || null, r.doc_id || null, r.ref_no || null, `RfA #${rid}`, rid, r.contact_id, rid]);
  if (!res.affectedRows) return { status: 200, body: { ok: true, already: true, state: "announced", message: "Already converted — the Contact List record already shows this announcement." } };
  await hist("announced", "announced", `Contact #${r.contact_id} updated`);
  return { status: 200, body: { ok: true, converted: true, state: "announced", contact_id: r.contact_id, message: "Converted — the Contact List record now shows Announced." } };
}
