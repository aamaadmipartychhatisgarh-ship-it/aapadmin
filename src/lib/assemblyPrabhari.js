import { query } from "@/lib/db";
import { notWrongNumberClause, notPendingClause } from "@/lib/contactExtras";
import { ensureContactDesignationsSchema } from "@/lib/contactDesignations";

// The Vidhansabha (Assembly) Prabhari of every master assembly, resolved from the
// EXISTING designation relationships — never by name text alone, never a random
// contact. Two sources, in priority order:
//
//   1. A FINAL-APPROVED designation assignment (the Designation Approvals chain)
//      whose designation is the Vidhansabha Prabhari and whose assembly is this
//      assembly — the authoritative organisational record. Newest approval wins.
//   2. Otherwise a live Contact located in this assembly that holds the
//      Vidhansabha Prabhari designation (contact_designations, or the legacy
//      single designation_id) — the Designation Master link.
//
// The photo is the person's OWN profile photo from the existing storage: the
// contact's photo_url, else the linked field-worker's, else (source 1 only) the
// photo snapshot taken when the designation was assigned.
//
// NEVER SILENTLY "NOT ASSIGNED" (the Prabhari name / photo disappearing from Area Ranking):
//   • The lookup no longer joins every contact against every designation with an OR (a full scan that,
//     on a large live database, ran past the statement timeout — the error was swallowed and EVERY
//     assembly showed "Not Assigned"). The matching designation ids are read first, then two indexed
//     queries fetch only the contacts that hold them.
//   • Every resolved holder is remembered in assembly_holder_snapshot. If a lookup fails, the last known
//     holders are shown instead of blanks; if the same person's name / photo / mobile went blank, the
//     last known value is shown (lib/assemblyHolderRestore puts it back on the contact).
//   • A holder who vanished without any recorded edit (no deliberate change in the contact history) keeps
//     showing as the last known holder, flagged `last_known`, until an admin restores or reassigns it.

// "Vidhansabha Prabhari" as it appears in the Designation Master, in any of its
// spellings, excluding the deputy ("Seh/Sah Prabhari").
const PRABHARI_MATCH = `(LOWER(%s) REGEXP '(vidhan ?sabha|vidhansbha|vidhansbaha|assembly).*prabhari'
   AND LOWER(%s) NOT REGEXP '(seh|sah|sah-)[ -]?prabhari')`;
const nameMatch = (col) => PRABHARI_MATCH.replace(/%s/g, col);

const PHOTO = "COALESCE(NULLIF(TRIM(c.photo_url), ''), NULLIF(TRIM(w.photo_url), ''))";
const PHONE = "COALESCE(NULLIF(TRIM(c.phone_number), ''), NULLIF(TRIM(w.mobile), ''))";

// "Vidhansabha Sangathan Mantri" (main organisation post, any spelling) — not the Wing posts ("Assembly Sangathan Mantri,
// Mahila Wing" …) and not the Lok Sabha / District / Block ones.
const SANGATHAN_MATCH = `(LOWER(%s) REGEXP '(vidhan ?sabha|vidhansbha|vidhansbaha|assembly).*(sangathan|sanghathan|sangthan|sanghtan|sangatan) ?mantri'
   AND LOWER(%s) NOT LIKE '%%wing%%')`;
const sangathanMatch = (col) => SANGATHAN_MATCH.replace(/%s/g, col).replace(/%%/g, "%");

export const HOLDER_ROLES = {
  prabhari: { label: "Vidhansabha Prabhari", match: nameMatch },
  sangathan_mantri: { label: "Vidhansabha Sangathan Mantri", match: sangathanMatch },
};

// Returns Map<assembly_location_id, { name, photo_url, phone, contact_id, source, last_known? }>.
export async function prabhariByAssembly() {
  return holderByAssembly("prabhari");
}

// The Vidhansabha Sangathan Mantri of every master assembly — same two sources and the same priority as the Prabhari.
export async function sangathanMantriByAssembly() {
  return holderByAssembly("sangathan_mantri");
}

// The Designation Master rows of a role: [{ id, rank }].
export async function roleDesignations(role) {
  const m = HOLDER_ROLES[role].match;
  try {
    return await query(`SELECT id, \`rank\` FROM designations WHERE ${m("name")}`);
  } catch (e) {
    if (!/rank/i.test(e?.message || "")) throw e;
    return query(`SELECT id, NULL AS \`rank\` FROM designations WHERE ${m("name")}`);
  }
}

let _snapReady = null;
export function ensureHolderSnapshot() {
  if (!_snapReady) {
    _snapReady = query(
      `CREATE TABLE IF NOT EXISTS assembly_holder_snapshot (
         role VARCHAR(32) NOT NULL,
         assembly_id INT NOT NULL,
         contact_id INT NULL,
         name VARCHAR(255) NULL,
         photo_url VARCHAR(512) NULL,
         phone VARCHAR(50) NULL,
         source VARCHAR(20) NULL,
         updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
         PRIMARY KEY (role, assembly_id),
         KEY idx_ahs_contact (contact_id)
       ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
    ).then(() => true).catch((e) => { _snapReady = null; console.error("[assembly prabhari] snapshot table:", e?.message || e); return false; });
  }
  return _snapReady;
}

async function readSnapshot(role) {
  if (!(await ensureHolderSnapshot())) return new Map();
  try {
    const rows = await query("SELECT assembly_id, contact_id, name, photo_url, phone, source, updated_at FROM assembly_holder_snapshot WHERE role = ?", [role]);
    return new Map(rows.map((r) => [Number(r.assembly_id), r]));
  } catch { return new Map(); }
}

async function writeSnapshot(role, out) {
  if (!out.size || !(await ensureHolderSnapshot())) return;
  const rows = [...out].filter(([, m]) => !m.last_known);
  if (!rows.length) return;
  // Same person → a blank never overwrites a remembered value; a different person → replaced entirely.
  const same = "contact_id <=> VALUES(contact_id)";
  const keep = (f) => `${f} = IF(${same}, COALESCE(NULLIF(VALUES(${f}), ''), ${f}), VALUES(${f}))`;
  await query(
    `INSERT INTO assembly_holder_snapshot (role, assembly_id, contact_id, name, photo_url, phone, source)
     VALUES ${rows.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}
     ON DUPLICATE KEY UPDATE ${keep("name")}, ${keep("photo_url")}, ${keep("phone")}, source = VALUES(source),
       updated_at = IF(${same}, updated_at, NOW()), contact_id = VALUES(contact_id)`,
    rows.flatMap(([k, m]) => [role, k, m.contact_id || null, m.name || null, m.photo_url || null, m.phone || null, m.source])
  ).catch((e) => console.error("[assembly prabhari] snapshot write:", e?.message || e));
}

// Contacts (of `missing` snapshot rows) whose disappearance as holder was DELIBERATE: the contact was deleted,
// is now a Wrong Number / not live, or an edit recorded in the contact history changed its designation or
// assembly after it became the holder. Anything else vanished without a trace, so the last known holder stands.
const ROLE_FIELDS = ["designation_id", "designation_ids", "assembly_id", "is_wrong_number", "approval_status"];
async function deliberatelyGone(missing, liveContact) {
  const out = new Set();
  const ids = [...new Set(missing.map(([, s]) => Number(s.contact_id)).filter(Boolean))];
  if (!ids.length) return out;
  const ph = ids.map(() => "?").join(",");
  try {
    const live = new Set((await query(`SELECT c.id FROM contacts c WHERE c.id IN (${ph}) ${liveContact}`, ids)).map((r) => Number(r.id)));
    for (const id of ids) if (!live.has(id)) out.add(id);
  } catch { return new Set(ids); }
  try {
    const since = new Map(missing.map(([, s]) => [Number(s.contact_id), s.updated_at]));
    const rows = await query(
      `SELECT entity_id, action, details, created_at FROM audit_logs
        WHERE entity_type = 'contact' AND action IN ('contact.change', 'contact.update', 'contact.delete')
          AND entity_id IN (${ph})`, ids.map(String));
    for (const r of rows) {
      const id = Number(r.entity_id);
      if (since.get(id) && new Date(r.created_at) < new Date(since.get(id))) continue;
      if (r.action !== "contact.change") { out.add(id); continue; }
      let d = null; try { d = JSON.parse(r.details || "null"); } catch { /* unreadable → deliberate */ }
      if (!d?.changes || ROLE_FIELDS.some((f) => f in d.changes)) out.add(id);
    }
  } catch { /* no audit table → only the live check above applies */ }
  return out;
}

const blankName = (v) => v == null || String(v).trim() === "";

async function holderByAssembly(role) {
  const out = new Map();
  let failed = false;
  await ensureContactDesignationsSchema();
  const liveContact = (await notWrongNumberClause("c")) + (await notPendingClause("c"));
  const m = HOLDER_ROLES[role].match;

  // 2 (lower priority — written first so source 1 overrides): Designation Master link.
  try {
    const desigs = await roleDesignations(role);
    if (desigs.length) {
      const rank = new Map(desigs.map((d) => [Number(d.id), d.rank == null ? null : Number(d.rank)]));
      const ids = [...rank.keys()];
      const ph = ids.map(() => "?").join(",");
      const cols = `c.assembly_id, c.id AS contact_id, c.person_name, ${PHOTO} AS photo_url, ${PHONE} AS phone`;
      const rows = await query(
        `SELECT ${cols}, c.designation_id AS did
           FROM contacts c LEFT JOIN workers w ON w.id = c.worker_id
          WHERE c.designation_id IN (${ph}) AND c.assembly_id IS NOT NULL ${liveContact}
         UNION ALL
         SELECT ${cols}, cd.designation_id AS did
           FROM contact_designations cd
           JOIN contacts c ON c.id = cd.contact_id
           LEFT JOIN workers w ON w.id = c.worker_id
          WHERE cd.designation_id IN (${ph}) AND c.assembly_id IS NOT NULL ${liveContact}`,
        [...ids, ...ids]
      );
      const rk = (r) => rank.get(Number(r.did));
      rows.sort((a, b) =>
        Number(a.assembly_id) - Number(b.assembly_id)
        || (rk(a) == null) - (rk(b) == null) || (rk(a) ?? 0) - (rk(b) ?? 0)
        || Number(a.contact_id) - Number(b.contact_id));
      for (const r of rows) {
        const k = Number(r.assembly_id);
        if (!out.has(k)) out.set(k, { name: r.person_name, photo_url: r.photo_url || null, phone: r.phone || null, contact_id: r.contact_id, source: "designation" });
      }
    }
  } catch (e) {
    failed = true;
    console.error(`[assembly prabhari] ${role} designation lookup:`, e?.message || e);
  }

  // 1: final-approved designation assignments (authoritative).
  try {
    const rows = await query(
      `SELECT da.assembly_id, da.member_id, da.member_name,
              COALESCE(${PHOTO}, NULLIF(TRIM(da.member_photo_url), '')) AS photo_url,
              COALESCE(NULLIF(TRIM(c.person_name), ''), da.member_name) AS name,
              COALESCE(${PHONE}, NULLIF(TRIM(da.member_phone), '')) AS phone
         FROM designation_assignments da
         LEFT JOIN contacts c ON c.id = da.member_id
         LEFT JOIN workers w ON w.id = c.worker_id
        WHERE da.status = 'final_approved'
          AND da.assembly_id IS NOT NULL
          AND ${m("da.designation_name")}
        ORDER BY da.assembly_id, da.final_approved_at DESC, da.id DESC`
    );
    const seen = new Set();
    for (const r of rows) {
      const k = Number(r.assembly_id);
      if (seen.has(k)) continue;
      seen.add(k);
      out.set(k, { name: r.name, photo_url: r.photo_url || null, phone: r.phone || null, contact_id: r.member_id || null, source: "approval" });
    }
  } catch (e) {
    // No approvals table on this deployment → the Designation Master link stands.
    if (!/doesn't exist|ER_NO_SUCH_TABLE/i.test(e?.message || e?.code || "")) {
      failed = true;
      console.error(`[assembly prabhari] ${role} approvals lookup:`, e?.message || e);
    }
  }

  // Last known holders: fill a blank detail of the SAME person, and stand in for a holder that vanished.
  const snap = await readSnapshot(role);
  for (const [k, h] of out) {
    const s = snap.get(k);
    if (!s || Number(s.contact_id || 0) !== Number(h.contact_id || 0)) continue;
    if (!String(h.name || "").trim() && s.name) h.name = s.name;
    if (!h.photo_url && s.photo_url) h.photo_url = s.photo_url;
    if (!h.phone && s.phone) h.phone = s.phone;
  }
  const missing = [...snap].filter(([k]) => !out.has(k));
  if (missing.length) {
    // A lookup that failed → every remembered holder stands. Otherwise only those that were not deliberately
    // removed (see deliberatelyGone) — a real reassignment / deletion is respected.
    const changed = failed ? new Set() : await deliberatelyGone(missing, liveContact);
    for (const [k, s] of missing) {
      if (!s.contact_id && blankName(s.name)) continue; // forgotten by an admin
      if (!failed && (!s.contact_id || changed.has(Number(s.contact_id)))) continue;
      out.set(k, { name: s.name, photo_url: s.photo_url || null, phone: s.phone || null, contact_id: s.contact_id || null, source: "snapshot", last_known: true });
    }
  }
  if (!failed) await writeSnapshot(role, out);
  return out;
}
