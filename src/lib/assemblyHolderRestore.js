import { query } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { checkUploadExists } from "@/lib/mediaFileStore";
import { ensureContactDesignationsSchema } from "@/lib/contactDesignations";
import { HOLDER_ROLES, roleDesignations, ensureHolderSnapshot } from "@/lib/assemblyPrabhari";
import { snapshotContact } from "@/lib/contactHistory";

// Restore the Vidhansabha Prabhari / Sangathan Mantri details (name, photo, mobile, assembly, designation)
// that went missing from contacts, and show WHO changed them.
//
// FILL-BLANKS ONLY: a value is written only where the contact's field is empty today, never over an
// existing value, and only from evidence that belongs to the same person:
//   • the final-approved designation assignment (member name / photo / mobile / assembly),
//   • the linked field-worker record (name / photo / mobile / assembly),
//   • the last call logged on that contact with this designation (name / assembly / designation),
//   • the photo the contact had before it was removed (audit "contact.photo_remove" → previous), only if
//     that image still exists in storage,
//   • the remembered Area Ranking holder (assembly_holder_snapshot).
// A designation is put back only when the contact has NO designation at all (never replaces another post).
// Every restored field is written to audit_logs ("contact.restore") with before / after.

const blank = (v) => v == null || String(v).trim() === "";
const HISTORY_ACTIONS = ["contact.change", "contact.update", "contact.photo_remove", "contact.photo_set", "contact.delete", "contact.restore"];

async function tableExists(name) {
  try { return (await query("SHOW TABLES LIKE ?", [name])).length > 0; } catch { return false; }
}

async function candidates(role) {
  await ensureContactDesignationsSchema();
  await ensureHolderSnapshot();
  const desigs = await roleDesignations(role);
  const ids = desigs.map((d) => Number(d.id));
  const byContact = new Map();
  const add = (cid, ev) => {
    if (!cid) return;
    const k = Number(cid);
    if (!byContact.has(k)) byContact.set(k, []);
    byContact.get(k).push(ev);
  };
  if (ids.length) {
    const ph = ids.map(() => "?").join(",");
    // Contacts holding the designation today.
    for (const r of await query(
      `SELECT c.id, c.designation_id AS did FROM contacts c WHERE c.designation_id IN (${ph})
       UNION SELECT cd.contact_id, cd.designation_id FROM contact_designations cd WHERE cd.designation_id IN (${ph})`, [...ids, ...ids])) {
      add(r.id, { kind: "holds", designation_id: Number(r.did) });
    }
    // The last call logged on each contact with this designation (the caller's snapshot of the person).
    for (const r of await query(
      `SELECT k.contact_id, k.person_name, k.assembly_id, k.designation_id, k.called_at FROM calls k
        JOIN (SELECT contact_id, MAX(id) AS mid FROM calls WHERE designation_id IN (${ph}) AND contact_id IS NOT NULL GROUP BY contact_id) t ON t.mid = k.id`, ids)) {
      add(r.contact_id, { kind: "call", name: r.person_name, assembly_id: r.assembly_id, designation_id: r.designation_id, at: r.called_at });
    }
  }
  if (await tableExists("designation_assignments")) {
    const m = HOLDER_ROLES[role].match;
    for (const r of await query(
      `SELECT member_id, member_name, member_phone, member_photo_url, assembly_id, designation_id, final_approved_at
         FROM designation_assignments WHERE status = 'final_approved' AND member_id IS NOT NULL AND ${m("designation_name")}
        ORDER BY final_approved_at DESC, id DESC`).catch(() => [])) {
      add(r.member_id, { kind: "approval", name: r.member_name, phone: r.member_phone, photo_url: r.member_photo_url, assembly_id: r.assembly_id, designation_id: r.designation_id, at: r.final_approved_at });
    }
  }
  for (const r of await query("SELECT assembly_id, contact_id, name, photo_url, phone FROM assembly_holder_snapshot WHERE role = ? AND contact_id IS NOT NULL", [role]).catch(() => [])) {
    add(r.contact_id, { kind: "snapshot", name: r.name, photo_url: r.photo_url, phone: r.phone, assembly_id: r.assembly_id });
  }
  return { byContact, designationIds: new Set(ids) };
}

async function historyFor(ids) {
  if (!ids.length) return new Map();
  const rows = await query(
    `SELECT entity_id, action, actor_name, actor_user_id, details, created_at FROM audit_logs
      WHERE entity_type = 'contact' AND action IN (${HISTORY_ACTIONS.map(() => "?").join(",")})
        AND entity_id IN (${ids.map(() => "?").join(",")})
      ORDER BY created_at DESC, id DESC`, [...HISTORY_ACTIONS, ...ids.map(String)]).catch(() => []);
  const out = new Map();
  for (const r of rows) {
    const k = Number(r.entity_id);
    if (!out.has(k)) out.set(k, []);
    let details = null; try { details = JSON.parse(r.details || "null"); } catch { details = r.details; }
    out.get(k).push({ action: r.action, by: r.actor_name || (r.actor_user_id ? `User #${r.actor_user_id}` : "system"), at: r.created_at, details });
  }
  return out;
}

// Plan (and with apply=true, perform) the restore for one role. Returns one row per affected contact.
export async function restoreHolders(role, { apply = false, session = null } = {}) {
  if (!HOLDER_ROLES[role]) throw new Error("Unknown role");
  const { byContact, designationIds } = await candidates(role);
  const ids = [...byContact.keys()];
  if (!ids.length) return [];
  const ph = ids.map(() => "?").join(",");
  const contacts = new Map((await query(
    `SELECT c.id, c.person_name, c.phone_number, c.photo_url, c.assembly_id, c.designation_id, c.worker_id,
            w.name AS w_name, w.mobile AS w_mobile, w.photo_url AS w_photo, w.assembly_id AS w_assembly,
            (SELECT COUNT(*) FROM contact_designations cd WHERE cd.contact_id = c.id) AS n_desig,
            a.name AS assembly_name
       FROM contacts c LEFT JOIN workers w ON w.id = c.worker_id LEFT JOIN locations a ON a.id = c.assembly_id
      WHERE c.id IN (${ph})`, ids)).map((r) => [Number(r.id), r]));
  const history = await historyFor(ids);
  const removedPhotos = new Map();
  for (const [id, h] of history) {
    const ev = h.find((e) => e.action === "contact.photo_remove" && e.details?.previous);
    if (ev) removedPhotos.set(id, ev.details.previous);
  }

  const report = [];
  for (const id of ids) {
    const c = contacts.get(id);
    if (!c) continue; // contact deleted — nothing to fill (the history below still names who deleted it)
    const ev = byContact.get(id);
    const first = (pick) => { for (const e of ev) { const v = pick(e); if (!blank(v)) return v; } return null; };
    // A field that a recorded edit deliberately emptied (contact history) is never put back.
    const cleared = new Set();
    for (const h of history.get(id) || []) {
      if (h.action !== "contact.change" || !h.details?.changes) continue;
      for (const [f, ch] of Object.entries(h.details.changes)) if (blank(ch?.to)) cleared.add(f === "designation_ids" ? "designation_id" : f);
    }
    const fix = {};
    if (blank(c.person_name)) {
      const v = first((e) => (e.kind === "approval" || e.kind === "snapshot" || e.kind === "call" ? e.name : null)) || (blank(c.w_name) ? null : c.w_name);
      if (v) fix.person_name = String(v).trim();
    }
    if (blank(c.phone_number)) {
      const v = (blank(c.w_mobile) ? null : c.w_mobile) || first((e) => (e.kind === "approval" || e.kind === "snapshot" ? e.phone : null));
      if (v) fix.phone_number = String(v).trim();
    }
    if (blank(c.photo_url)) {
      const options = [removedPhotos.get(id), first((e) => (e.kind === "approval" ? e.photo_url : null)), c.w_photo, first((e) => (e.kind === "snapshot" ? e.photo_url : null))].filter((v) => !blank(v));
      for (const url of options) {
        // eslint-disable-next-line no-await-in-loop
        const { found } = await checkUploadExists(url);
        if (found) { fix.photo_url = url; break; }
      }
    }
    if (blank(c.assembly_id)) {
      const v = first((e) => (e.kind === "approval" || e.kind === "snapshot" || e.kind === "call" ? e.assembly_id : null)) || c.w_assembly;
      if (v) fix.assembly_id = Number(v);
    }
    const holds = ev.some((e) => e.kind === "holds");
    if (!holds && blank(c.designation_id) && Number(c.n_desig) === 0) {
      const v = first((e) => (e.kind === "approval" || e.kind === "call") && designationIds.has(Number(e.designation_id)) ? e.designation_id : null);
      if (v) fix.designation_id = Number(v);
    }
    for (const f of cleared) delete fix[f];
    const hist = (history.get(id) || []).slice(0, 15);
    if (!Object.keys(fix).length && !hist.length) continue;
    const row = { contact_id: id, name: c.person_name || fix.person_name || null, assembly: c.assembly_name || null, restore: fix, history: hist, applied: false };
    if (apply && Object.keys(fix).length) {
      const before = await snapshotContact(id);
      const cols = Object.keys(fix).filter((f) => f !== "designation_id");
      if (cols.length || fix.designation_id) {
        const sets = [...cols.map((f) => `${f} = IF(${f} IS NULL OR TRIM(${f}) = '', ?, ${f})`)];
        const vals = cols.map((f) => fix[f]);
        if (fix.designation_id) { sets.push("designation_id = IF(designation_id IS NULL, ?, designation_id)"); vals.push(fix.designation_id); }
        try {
          await query(`UPDATE contacts SET ${sets.join(", ")} WHERE id = ?`, [...vals, id]);
          if (fix.designation_id) await query("INSERT IGNORE INTO contact_designations (contact_id, designation_id) VALUES (?, ?)", [id, fix.designation_id]);
          row.applied = true;
        } catch (e) {
          // e.g. the old mobile now belongs to another contact — restore the rest without it.
          if (fix.phone_number && /duplicate/i.test(e?.message || "")) {
            delete fix.phone_number;
            const c2 = Object.keys(fix).filter((f) => f !== "designation_id");
            const s2 = c2.map((f) => `${f} = IF(${f} IS NULL OR TRIM(${f}) = '', ?, ${f})`);
            const v2 = c2.map((f) => fix[f]);
            if (fix.designation_id) { s2.push("designation_id = IF(designation_id IS NULL, ?, designation_id)"); v2.push(fix.designation_id); }
            if (s2.length) {
              await query(`UPDATE contacts SET ${s2.join(", ")} WHERE id = ?`, [...v2, id]);
              if (fix.designation_id) await query("INSERT IGNORE INTO contact_designations (contact_id, designation_id) VALUES (?, ?)", [id, fix.designation_id]);
              row.applied = true;
            }
          } else {
            row.error = e?.message || String(e);
          }
        }
      }
      if (row.applied) {
        await logAudit(session, { action: "contact.restore", entityType: "contact", entityId: String(id), details: { role, before, restored: fix } });
      }
    }
    report.push(row);
  }
  // Contacts needing a restore first, then those with history only.
  report.sort((a, b) => Object.keys(b.restore).length - Object.keys(a.restore).length || a.contact_id - b.contact_id);
  return report;
}

// Forget a remembered holder (an admin confirms the assembly really has no Prabhari / Sangathan Mantri now).
export async function forgetHolder(role, assemblyId, session) {
  if (!HOLDER_ROLES[role]) throw new Error("Unknown role");
  await ensureHolderSnapshot();
  const [prev] = await query("SELECT * FROM assembly_holder_snapshot WHERE role = ? AND assembly_id = ?", [role, assemblyId]);
  if (!prev) return false;
  await query("UPDATE assembly_holder_snapshot SET contact_id = NULL, name = NULL, photo_url = NULL, phone = NULL, source = 'forgotten', updated_at = NOW() WHERE role = ? AND assembly_id = ?", [role, assemblyId]);
  await logAudit(session, { action: "assembly_holder.forget", entityType: "location", entityId: String(assemblyId), details: { role, previous: prev } });
  return true;
}
