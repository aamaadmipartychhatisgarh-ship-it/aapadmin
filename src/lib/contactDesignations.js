import { isRetiredDesignationName } from "@/lib/designationRetired";
import { query } from "@/lib/db";
import { ensureDesignationWingsSchema, wingsMapFor } from "@/lib/designationWings";
import { ensureWingSchema } from "@/lib/wingDesignations";
import { wingShortLabel } from "@/lib/wingLabel";

// PROMPT 5 — a contact can hold MANY designations. The relationship lives in
// contact_designations(contact_id, designation_id) with UNIQUE(contact_id,
// designation_id). The legacy contacts.designation_id column is kept as the
// "primary" (first) designation for backward compatibility (older reads, the
// worker-less filter fallback); the full set is the join table.

let ensured = false;
export async function ensureContactDesignationsSchema() {
  if (ensured) return;
  try {
    // designation_wings is read by the wing filter that joins contact_designations.
    await ensureDesignationWingsSchema();
    // The Wing master (wings.is_main) is read by the Designation–Wing pair SQL below.
    await ensureWingSchema().catch(() => {});
    await query(
      `CREATE TABLE IF NOT EXISTS contact_designations (
         id INT AUTO_INCREMENT PRIMARY KEY,
         contact_id INT NOT NULL,
         designation_id INT NOT NULL,
         created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
         UNIQUE KEY uq_contact_designation (contact_id, designation_id),
         KEY idx_contact (contact_id),
         KEY idx_designation (designation_id)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    );
    // One-time backfill: every contact that has a legacy single designation_id
    // but no join rows becomes a single-designation row — so existing contacts
    // keep exactly their one designation and nothing is lost.
    await query(
      `INSERT IGNORE INTO contact_designations (contact_id, designation_id)
       SELECT c.id, c.designation_id
         FROM contacts c
        WHERE c.designation_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM contact_designations cd WHERE cd.contact_id = c.id)`
    );
    // Each designation row may be PAIRED with the Wing it is held under (NULL = not recorded /
    // Main Organisation). Existing rows keep NULL, so nothing saved changes.
    const wcol = await query("SHOW COLUMNS FROM contact_designations LIKE 'wing'");
    if (!wcol.length) {
      try { await query("ALTER TABLE contact_designations ADD COLUMN wing VARCHAR(120) NULL"); }
      catch (e) { if (!/duplicate column/i.test(e?.message || "")) throw e; }
    }
    ensured = true;
  } catch (e) {
    console.error("[contacts] ensureContactDesignationsSchema:", e?.message || e);
  }
}

// Accept an array ([1,2]) or CSV ("1,2") of designation ids → clean, de-duped
// positive integers (order preserved). Returns [] when nothing valid.
export function parseDesignationIds(input) {
  const raw = Array.isArray(input) ? input : String(input ?? "").split(",");
  const out = [];
  for (const v of raw) {
    const n = parseInt(v, 10);
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
}

// Which of these designations belong to the Main wing (no other Wing), and the Main wing's name - from the Wing master.
// Never throws: where the Wing tables are not there yet nothing is treated as Main.
export async function mainWingFor(ids) {
  const none = { name: null, ids: new Set() };
  try {
    if (!ids.length) return none;
    const [main] = await query("SELECT name FROM wings WHERE is_main = 1 ORDER BY id LIMIT 1");
    if (!main) return none;
    const rows = await query(`SELECT id, wing FROM designations WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    const map = await wingsMapFor(rows);
    const ok = new Set();
    for (const r of rows) {
      const ws = (map.get(r.id) || []).map((w) => String(w).trim()).filter(Boolean);
      if (ws.length === 0 || ws.some((w) => w.toLowerCase() === String(main.name).toLowerCase())) ok.add(Number(r.id));
    }
    return { name: main.name, ids: ok };
  } catch { return none; }
}

// Replace a contact's designation set with exactly `ids` (empty clears them).
// Removing one keeps the rest; adding one keeps the rest — it's a full sync of
// the provided set, and UNIQUE prevents duplicates. Returns the final ids.
export async function syncContactDesignations(contactId, ids) {
  await ensureContactDesignationsSchema();
  const wanted = parseDesignationIds(ids);
  // A designation that stays keeps the Wing it is paired with.
  const kept = new Map((await query(`SELECT designation_id, wing FROM contact_designations WHERE contact_id = ?`, [contactId])).map((r) => [Number(r.designation_id), r.wing]));
  // A retired designation (lib/designationRetired) is never newly assigned; one the contact already holds is kept.
  if (wanted.length) {
    const names = await query(`SELECT id, name FROM designations WHERE id IN (${wanted.map(() => "?").join(",")})`, wanted).catch(() => []);
    const retired = new Set(names.filter((d) => isRetiredDesignationName(d.name)).map((d) => Number(d.id)));
    for (let i = wanted.length - 1; i >= 0; i -= 1) if (retired.has(wanted[i]) && !kept.has(wanted[i])) wanted.splice(i, 1);
  }
  await query(`DELETE FROM contact_designations WHERE contact_id = ?`, [contactId]);
  // Main is an ordinary Wing: a designation that belongs to no other Wing is saved on the Main wing (and the contact tagged with it),
  // like any other designation is saved with its Wing - never as a blank placeholder.
  const mainFor = await mainWingFor(wanted.filter((d) => !String(kept.get(d) ?? "").trim()));
  for (const d of wanted) {
    const wing = String(kept.get(d) ?? "").trim() ? kept.get(d) : (mainFor.ids.has(d) ? mainFor.name : null);
    // eslint-disable-next-line no-await-in-loop
    await query(`INSERT IGNORE INTO contact_designations (contact_id, designation_id, wing) VALUES (?, ?, ?)`, [contactId, d, wing]);
  }
  if (mainFor.ids.size) await query(`INSERT IGNORE INTO contact_wings (contact_id, wing) VALUES (?, ?)`, [contactId, mainFor.name]).catch(() => {});
  // Keep the legacy single designation column in step with the set (first = primary). Every save path goes through
  // here, so contacts.designation_id can never keep a designation the contact no longer holds - a stale value made
  // Reports / exports that read the old column list the contact under its former designation.
  await query("UPDATE contacts SET designation_id = ? WHERE id = ?", [wanted[0] || null, contactId]).catch(() => {});
  return wanted;
}

// One-time repair (per process, idempotent): a contact whose legacy designation_id is not one of the designations it
// actually holds (contact_designations) gets its first held designation as the primary. Every change is recorded in
// audit_logs with the old value, so nothing is lost.
let _mirrorRepaired = null;
export function repairPrimaryDesignationMirror() {
  if (!_mirrorRepaired) {
    _mirrorRepaired = (async () => {
      await ensureContactDesignationsSchema();
      const rows = await query(
        `SELECT c.id, c.designation_id AS old_id,
                (SELECT cd.designation_id FROM contact_designations cd WHERE cd.contact_id = c.id ORDER BY cd.id LIMIT 1) AS new_id
           FROM contacts c
          WHERE EXISTS (SELECT 1 FROM contact_designations cd WHERE cd.contact_id = c.id)
            AND (c.designation_id IS NULL
                 OR NOT EXISTS (SELECT 1 FROM contact_designations cd2 WHERE cd2.contact_id = c.id AND cd2.designation_id = c.designation_id))`);
      for (const r of rows) {
        // eslint-disable-next-line no-await-in-loop
        await query("UPDATE contacts SET designation_id = ? WHERE id = ? AND designation_id <=> ?", [r.new_id, r.id, r.old_id]);
      }
      for (let i = 0; i < rows.length; i += 100) {
        // eslint-disable-next-line no-await-in-loop
        await query("INSERT INTO audit_logs (actor_user_id, actor_name, action, entity_type, entity_id, details) VALUES (NULL, 'system', 'contact.designation_mirror_fix', 'contact', NULL, ?)",
          [JSON.stringify(rows.slice(i, i + 100).map((r) => [r.id, r.old_id, r.new_id])).slice(0, 4000)]).catch(() => {});
      }
      if (rows.length) console.info(`[contacts] primary designation re-synced on ${rows.length} contact(s)`);
      return rows.length;
    })().catch((e) => { _mirrorRepaired = null; console.error("[contacts] designation mirror repair:", e?.message || e); return 0; });
  }
  return _mirrorRepaired;
}

// SQL fragments the list/resolve queries reuse (correlated subqueries on c.id):
//   • DESIGNATION_IDS_SQL   → CSV of a contact's designation ids (for edit preload)
//   • DESIGNATION_NAMES_SQL → comma-joined designation names (for display)
export const DESIGNATION_IDS_SQL =
  `(SELECT GROUP_CONCAT(cd.designation_id ORDER BY cd.id) FROM contact_designations cd WHERE cd.contact_id = c.id)`;
// "designationId:Wing" pairs ('|'-separated) for the combined Designation + Wing rows.
export const DESIGNATION_PAIRS_SQL =
  `(SELECT GROUP_CONCAT(CONCAT(cd.designation_id, ':', IFNULL(cd.wing, '')) ORDER BY cd.id SEPARATOR '|') FROM contact_designations cd WHERE cd.contact_id = c.id)`;
export { parseDesignationPairs } from "@/lib/designationRows";
// A person's multiple designations are concatenated in the Designation Master
// order (sort_order, un-ordered last), NOT alphabetically — so the displayed role
// list reads in the configured sequence everywhere it appears.
export const DESIGNATION_NAMES_SQL =
  `(SELECT GROUP_CONCAT(dd.name ORDER BY (dd.sort_order IS NULL), dd.sort_order, dd.name SEPARATOR ', ')
      FROM contact_designations cd JOIN designations dd ON dd.id = cd.designation_id
     WHERE cd.contact_id = c.id)`;

// The Wing ONE designation row (alias `cd`, its designation joined as `d`) is held under — the single rule the
// Contact List, the Wing / Designation filter + search and the exports share. Main is an ordinary Wing here (the
// Wing master's is_main row), resolved exactly like SC, ST, Youth, Mahila … and only from SAVED relationships
// (never from the designation's name):
//   1. the Wing saved on the assignment row itself (contact_designations.wing);
//   2. else a Wing the contact is tagged with (contact_wings) that this designation is mapped to (designation_wings);
//   3. else the Designation master's own mapping (designation_wings, else designations.wing — as the forms read it)
//      when it is unambiguous: mapped to exactly ONE Wing -> that Wing;
//      mapped to NO Wing -> the Main Wing (the rule the app applies when it saves such a designation);
//   4. else (mapped to several Wings, none saved for this contact) -> NULL: shown as "Wing not set", never guessed.
// Tables created at different times (imported vs created by the app) can carry different collations
// (utf8mb4_general_ci / utf8mb4_unicode_ci / utf8mb4_0900_ai_ci); comparing or COALESCE-ing their text
// columns directly then fails with "Illegal mix of collations". Every Wing value is brought to ONE explicit
// collation (available on MySQL and MariaDB) before it is compared or combined.
export const WING_COLLATE = (x) => `(CONVERT(${x} USING utf8mb4) COLLATE utf8mb4_unicode_ci)`;

export function effectiveWingSql(cd = "cd", d = "d") {
  const W = WING_COLLATE;
  // The designation's master Wings exactly as the forms read them (lib/designationWings wingsMapFor): its
  // designation_wings rows, or — only when it has none — designations.wing.
  const dwCount = `(SELECT COUNT(DISTINCT ${W("ewx.wing")}) FROM designation_wings ewx
                      WHERE ewx.designation_id = ${cd}.designation_id AND TRIM(ewx.wing) <> '')`;
  const masterCount = `IF(${dwCount} > 0, ${dwCount}, IF(TRIM(IFNULL(${d}.wing, '')) <> '', 1, 0))`;
  const masterOne = `COALESCE((SELECT ${W("ewz.wing")} FROM designation_wings ewz
                       WHERE ewz.designation_id = ${cd}.designation_id AND TRIM(ewz.wing) <> '' ORDER BY ewz.wing LIMIT 1),
                     ${W(`NULLIF(TRIM(${d}.wing), '')`)})`;
  const mainWing = `COALESCE((SELECT ${W("ewm.name")} FROM wings ewm WHERE ewm.is_main = 1 ORDER BY ewm.id LIMIT 1), ${W("'Main Organisation'")})`;
  return `COALESCE(${W(`NULLIF(TRIM(${cd}.wing), '')`)},
    (SELECT ${W("ewcw.wing")} FROM contact_wings ewcw JOIN designation_wings ewdw ON ${W("ewdw.wing")} = ${W("ewcw.wing")} AND ewdw.designation_id = ${cd}.designation_id
      WHERE ewcw.contact_id = ${cd}.contact_id ORDER BY ewcw.id LIMIT 1),
    CASE ${masterCount} WHEN 1 THEN ${masterOne} WHEN 0 THEN ${mainWing} ELSE NULL END)`;
}

// Free-text search on the Contact List also finds a contact by a Designation it holds or a Wing it holds it under
// (e.g. "Main", "Youth", "Vidhansabha Prabhari"), or a saved Wing tag. Returns an " OR …" fragment + params.
export function designationWingSearchOr(search, alias = "c") {
  const like = `%${search}%`;
  return {
    sql: ` OR EXISTS (SELECT 1 FROM contact_designations cds JOIN designations dds ON dds.id = cds.designation_id
                      WHERE cds.contact_id = ${alias}.id AND (dds.name LIKE ? OR ${effectiveWingSql("cds", "dds")} LIKE ?))
           OR EXISTS (SELECT 1 FROM contact_wings cws WHERE cws.contact_id = ${alias}.id AND cws.wing LIKE ?)`,
    params: [like, like, like],
  };
}

// Every Designation–Wing pair a contact holds, one entry per contact_designations row (so a contact is ONE list
// row however many it holds), in Designation Master order:
//   "designationId<US>Designation<US>Wing<US>isMain<RS>…"
// isMain = the pair's Wing is the Wing master's main wing (is_main = 1). Parsed by parseDesignationWingList.
// Control-character delimiters (never typed into a name), as SQL string literals — SEPARATOR takes a literal only.
const PAIR_US = "'\u001f'";
const PAIR_RS = "'\u001e'";
export const DESIGNATION_WING_PAIRS_SQL =
  `(SELECT GROUP_CONCAT(CONCAT(dp.id, ${PAIR_US}, dp.name, ${PAIR_US}, IFNULL(${effectiveWingSql("cdp", "dp")}, ''), ${PAIR_US},
              IF(IFNULL(${effectiveWingSql("cdp", "dp")}, '') IN (SELECT ${WING_COLLATE("pm.name")} FROM wings pm WHERE pm.is_main = 1) OR LOWER(IFNULL(${effectiveWingSql("cdp", "dp")}, '')) IN ('main', 'main organisation', 'main organisations', 'main organization', 'main organizations'), 1, 0))
            ORDER BY (dp.sort_order IS NULL), dp.sort_order, dp.name SEPARATOR ${PAIR_RS})
      FROM contact_designations cdp JOIN designations dp ON dp.id = cdp.designation_id
     WHERE cdp.contact_id = c.id)`;

// -> [{ designation_id, designation, wing, wing_label, is_main }] — wing is the STORED Wing name, wing_label its
// display form ("Main", "Mahila", "Trade" — wingShortLabel). One entry per distinct (designation id, Wing).
export function parseDesignationWingList(raw) {
  if (raw == null || raw === "") return [];
  const out = [];
  const seen = new Set();
  for (const part of String(raw).split(String.fromCharCode(30))) {
    const [id, designation, wing, main] = part.split(String.fromCharCode(31));
    const d = String(designation || "").trim();
    if (!d) continue;
    const w = String(wing || "").trim();
    // Main is identified by the Wing master (is_main), like any Wing by its name; "" = no Wing saved / resolvable.
    const isMain = !!w && main === "1";
    const key = `${id}\u0000${isMain ? "\u0001main" : w.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ designation_id: Number(id) || null, designation: d, wing: w, wing_label: w ? wingShortLabel(w, isMain) : "", is_main: isMain });
  }
  return out;
}

// Attach `designation_wing_list` to already-loaded contact rows in ONE separate query, so the Designation–Wing
// display can never take the Contact List (or an export) down with it: if this lookup fails for any reason the
// rows are still returned, each falling back to its plain designation names. `key` = the row's contact id field.
export async function attachDesignationWingLists(rows, key = "id") {
  for (const r of rows) r.designation_wing_list = [];
  const ids = [...new Set(rows.map((r) => Number(r[key])).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) return rows;
  try {
    const byId = new Map();
    for (let i = 0; i < ids.length; i += 1000) {
      const chunk = ids.slice(i, i + 1000);
      // eslint-disable-next-line no-await-in-loop
      const res = await query(`SELECT c.id, ${DESIGNATION_WING_PAIRS_SQL} AS p FROM contacts c WHERE c.id IN (${chunk.map(() => "?").join(",")})`, chunk);
      for (const x of res) byId.set(Number(x.id), x.p);
    }
    for (const r of rows) r.designation_wing_list = parseDesignationWingList(byId.get(Number(r[key])));
  } catch (e) {
    console.error("[contacts] designation-wing pairs unavailable:", e?.message || e);
  }
  return rows;
}

// Placeholder for a designation whose Wing is not saved (and not resolvable without guessing).
export const WING_NOT_SET = "Wing not set";

// One "Designation – Wing" line per pair, in Designation order — every Wing (Main included) treated alike:
// "Vidhansabha Prabhari – Main; Lok Sabha President – SC". Saved Wing tags that carry no designation follow as
// "No designation – Youth" so no saved Wing is lost.
export function designationWingLines(list, tags = []) {
  const lines = (list || []).map((p) => `${p.designation} – ${p.wing_label || (p.wing ? wingShortLabel(p.wing, p.is_main) : WING_NOT_SET)}`);
  const used = new Set((list || []).filter((p) => p.wing).map((p) => (p.is_main ? "\u0001main" : String(p.wing).toLowerCase())));
  for (const t of tags || []) {
    const label = wingShortLabel(t);
    const k = label === "Main" ? "\u0001main" : String(t).toLowerCase();
    if (!t || used.has(k)) continue;
    used.add(k);
    lines.push(`No designation – ${label}`);
  }
  return lines;
}
export function designationWingText(list, sep = "; ", tags = []) {
  return designationWingLines(list, tags).join(sep);
}

// A bare `designation_id` (the Caller workspace's single dropdown) must behave
// like the Supervisor/Admin multi-select: it updates the join table, which the
// Contact List reads FIRST. Returns the new full id set when the primary really
// changed (replace-with-one, as the single dropdown shows one), or null when
// nothing changed so other designations a Supervisor added are left untouched.
export async function designationIdsFromSingle(contactId, data) {
  if (!("designation_id" in data) || "designation_ids" in data) return null;
  const next = parseDesignationIds([data.designation_id]);
  const [cur] = await query("SELECT designation_id FROM contacts WHERE id = ?", [contactId]);
  const curId = cur?.designation_id ?? null;
  if (String(curId ?? "") === String(next[0] ?? "")) return null;
  return next;
}

// How a GENERAL contact edit (admin / supervisor / caller) may change a contact's designations.
// Forms are snapshots taken when opened, so a form that was NOT used to change the designation
// (another field was edited) must never write its stale copy over a newer designation, nor clear
// it because it never loaded one; and a designation is only removed when it was deliberately
// emptied by someone allowed to.
//
//   data.designation_ids / designation_id      — what the form sends (set from the multi-select,
//                                                 or the caller workspace's single dropdown)
//   data.designation_ids_prev / designation_id_prev — what the form was OPENED with
//
// Returns:
//   { ids: null }              — nothing to do (field not sent)
//   { skip: true }             — unchanged / stale / not permitted → neither the set nor the
//                                legacy primary column is touched (+ conflict: true when someone
//                                else changed it after the form opened)
//   { ids: [...] }             — the new full set (the primary is its first id)
//   { error }                  — an id that is not in the Designation master
export async function designationsForGeneralEdit(contactId, data, canClear) {
  const hasSet = "designation_ids" in data;
  const hasOne = !hasSet && "designation_id" in data;
  if (!hasSet && !hasOne) return { ids: null };
  await ensureContactDesignationsSchema();
  const rows = await query("SELECT designation_id FROM contact_designations WHERE contact_id = ? ORDER BY id", [contactId]);
  const [c] = await query("SELECT designation_id FROM contacts WHERE id = ?", [contactId]);
  // Current designations as the app shows them: the set, else the legacy single value.
  const curIds = rows.length ? rows.map((r) => r.designation_id) : (c?.designation_id ? [c.designation_id] : []);
  // The single dropdown only ever shows (and sets) the primary.
  const cur = hasSet ? curIds : curIds.slice(0, 1);
  const next = hasSet ? parseDesignationIds(data.designation_ids) : parseDesignationIds([data.designation_id]);
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  // The single dropdown changes only the PRIMARY: the contact's other designations (and their Wings) stay.
  const result = (ids) => (hasSet ? ids : (ids.length ? [...new Set([...ids, ...curIds.slice(1)])] : curIds.slice(1)));
  if (same(next, cur)) return { skip: true };                       // already exactly this
  const prevKey = hasSet ? "designation_ids_prev" : "designation_id_prev";
  if (prevKey in data) {
    const prev = parseDesignationIds(hasSet ? data[prevKey] : [data[prevKey]]);
    if (same(next, prev)) return { skip: true };                    // the user did not change it: stale copy
    // The form's baseline may be the legacy `contacts.designation_id` (what the Caller card carries) while the
    // join table is the authority; either one matching what the form was opened with is NOT a foreign change.
    const legacy = c?.designation_id ? [c.designation_id] : [];
    const baselineOk = same(prev, cur) || (!hasSet && same(prev, legacy));
    if (!baselineOk) return { skip: true, conflict: true };         // changed by someone else since the form opened
    if (!next.length) return canClear ? { ids: result([]) } : { skip: true }; // deliberate clear — managers only
  } else if (!next.length) {
    return { skip: true };                                          // a blank with no baseline never clears
  }
  if (next.length) {
    const found = await query(`SELECT id, name, enabled FROM designations WHERE id IN (${next.map(() => "?").join(",")})`, next);
    if (found.length !== next.length) return { error: "That designation does not exist." };
    // A switched-off (Master Data) designation can't be newly given; one the contact already holds stays as is.
    const off = found.find((d) => d.enabled != null && Number(d.enabled) === 0 && !curIds.includes(d.id));
    if (off) return { error: `"${off.name}" is switched off in Master Data and cannot be assigned.` };
  }
  return { ids: result(next) };
}
