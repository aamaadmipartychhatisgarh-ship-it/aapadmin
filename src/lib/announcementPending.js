import { query } from "@/lib/db";
import { ensureRfaSchema } from "@/lib/rfa";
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
      return true;
    })().catch((e) => { ready = undefined; throw e; });
  }
  return ready;
}

const DESIGNATION_SQL = `COALESCE(
  (SELECT GROUP_CONCAT(DISTINCT dz.name ORDER BY dz.name SEPARATOR ', ') FROM contact_designations cdz JOIN designations dz ON dz.id = cdz.designation_id WHERE cdz.contact_id = c.id),
  (SELECT dy.name FROM designations dy WHERE dy.id = c.designation_id))`;

// The pending list: one row per Correct (still active) RfA review not yet announced, with the Zone it belongs to.
export async function pendingList() {
  await ensureAnnouncementPendingTable();
  const hasCd = (await query("SHOW TABLES LIKE 'contact_designations'")).length > 0;
  const rows = await query(
    `SELECT r.id AS rfa_id, c.id AS contact_id, c.person_name AS name,
            ${hasCd ? DESIGNATION_SQL : "(SELECT dy.name FROM designations dy WHERE dy.id = c.designation_id)"} AS designation,
            COALESCE(cls.name, lls.name) AS lok_sabha, ld.name AS district, la.name AS vidhan_sabha, lw.name AS block,
            z.id AS zone_id, z.name AS zone_name, r.reviewed_at
       FROM contact_rfa_reviews r
       JOIN contacts c ON c.id = r.contact_id
       LEFT JOIN locations la ON la.id = c.assembly_id
       LEFT JOIN locations ld ON ld.id = c.district_id
       LEFT JOIN locations lls ON lls.id = ld.parent_id
       LEFT JOIN locations cls ON cls.id = c.lok_sabha_id
       LEFT JOIN locations lw ON lw.id = c.ward_id
       LEFT JOIN locations z ON z.id = ${effectiveZoneSql("c")}
      WHERE r.status = 'Correct' AND r.active_contact_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM announcement_pending_done d WHERE d.rfa_review_id = r.id)
      ORDER BY (z.name IS NULL), z.name, c.person_name, r.id
      LIMIT 5000`
  );
  return rows.map((x) => ({ ...x, name: x.name || "", designation: x.designation || "", lok_sabha: x.lok_sabha || "", district: x.district || "", vidhan_sabha: x.vidhan_sabha || "", block: x.block || "" }));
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
      // 1. by RfA review id (verified by the name still being in the table)
      for (const ref of Array.isArray(b.pending_refs) ? b.pending_refs : []) {
        const p = byId.get(Number(ref?.id));
        if (p && tableNames.has(norm(p.name))) done.add(p.rfa_id);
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
  for (const id of done) {
    const p = byId.get(Number(id));
    await query("INSERT IGNORE INTO announcement_pending_done (rfa_review_id, contact_id, doc_id) VALUES (?, ?, ?)", [id, p?.contact_id || null, docId || null]);
  }
  return done.size;
}
