import { query } from "@/lib/db";
import { logAudit } from "@/lib/audit";

// Contact change history. Every edit of a contact's identity / location / designation is written to
// audit_logs (action "contact.change") with the field-by-field BEFORE and AFTER values and who made it,
// so "who removed this Prabhari's name / photo / assembly" can always be answered, and the old value
// restored. Best-effort: a failure here never blocks the edit itself.

const TRACKED = ["person_name", "phone_number", "photo_url", "zone_id", "lok_sabha_id", "district_id", "assembly_id", "ward_id", "booth_id", "designation_id", "is_wrong_number", "approval_status"];

let _cols = null;
async function trackedColumns() {
  if (_cols) return _cols;
  try {
    const rows = await query("SHOW COLUMNS FROM contacts");
    const have = new Set(rows.map((r) => r.Field));
    _cols = TRACKED.filter((c) => have.has(c));
  } catch { return TRACKED.slice(0, 3); }
  return _cols;
}

// The tracked values of one contact (plus its designation set), or null when it does not exist.
export async function snapshotContact(id) {
  try {
    const cols = await trackedColumns();
    const [row] = await query(`SELECT ${cols.join(", ")} FROM contacts WHERE id = ?`, [id]);
    if (!row) return null;
    const ds = await query("SELECT designation_id FROM contact_designations WHERE contact_id = ? ORDER BY designation_id", [id]).catch(() => []);
    return { ...row, designation_ids: ds.map((r) => Number(r.designation_id)).join(",") };
  } catch { return null; }
}

const norm = (v) => (v == null ? null : String(v).trim() === "" ? null : String(v));

// Compare two snapshots and audit every changed field. `via` names the screen / endpoint.
export async function logContactChanges(session, id, before, after, via) {
  try {
    if (!before || !after) return null;
    const changes = {};
    for (const k of Object.keys(after)) {
      if (norm(before[k]) !== norm(after[k])) changes[k] = { from: before[k] ?? null, to: after[k] ?? null };
    }
    if (!Object.keys(changes).length) return null;
    await logAudit(session, { action: "contact.change", entityType: "contact", entityId: String(id), details: { via, changes } });
    return changes;
  } catch { return null; }
}
