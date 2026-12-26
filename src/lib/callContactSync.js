import { query } from "@/lib/db";

// MY CALLS ↔ CONTACTS SYNC — every person in a caller's call history (My Calls) must be a real contact, so they can be
// found in Zone Contacts and the Admin Contact List. A call row keeps a snapshot (name, phone, designation, location) and
// a contact_id. A call can be left WITHOUT a contact:
//   • logged through "Log a Call" (no contact chosen), or
//   • its contact was removed later (the database then empties calls.contact_id).
// syncCallContacts() repairs that, additively and without duplicates (match on the last 10 digits of the number):
//   1. a contact with the same number exists → the calls are linked to it;
//   2. none exists → ONE contact is created from the latest call's snapshot and the calls are linked to it —
//      EXCEPT when the number was removed on purpose (a logged contact delete / Wrong-Number delete) or any of its calls
//      was a Wrong Number: those stay as they are, so deleted contacts are never brought back.
// Nothing is deleted or overwritten; contacts that already exist are not changed.
const last10 = (v) => String(v || "").replace(/\D/g, "").slice(-10);
const PHONE_KEY = (col) => `RIGHT(REGEXP_REPLACE(IFNULL(${col},''), '[^0-9]', ''), 10)`;

let colsCache;
async function contactCols() {
  if (!colsCache) colsCache = new Set((await query("SHOW COLUMNS FROM contacts")).map((r) => r.Field));
  return colsCache;
}

let running = null;
let lastRun = 0;
// Throttled full sync (callers: My Calls / Contacts reads). `force` runs now.
export function syncCallContactsThrottled(force = false) {
  if (running) return running;
  if (!force && Date.now() - lastRun < 10 * 60 * 1000) return Promise.resolve(null);
  lastRun = Date.now();
  running = syncCallContacts().catch((e) => { console.error("[call-contact-sync]", e?.sqlMessage || e?.message || e); return null; })
    .finally(() => { running = null; });
  return running;
}

// `phone` limits the sync to one number (used right after a call is logged without a contact).
export async function syncCallContacts({ phone = null, limit = 5000 } = {}) {
  const onlyKey = phone ? last10(phone) : null;
  if (phone && onlyKey.length !== 10) return { linked: 0, created: 0, skipped: 0 };
  const orphans = await query(
    `SELECT cl.id, cl.person_name, cl.phone_number, cl.address, cl.designation_id, cl.zone_id, cl.district_id,
            cl.assembly_id, cl.ward_id, cl.booth_id, cl.user_id, cl.called_at, cs.name AS status_name, ${PHONE_KEY("cl.phone_number")} AS k
       FROM calls cl
       LEFT JOIN call_statuses cs ON cs.id = cl.status_id
       LEFT JOIN contacts ct ON ct.id = cl.contact_id
      WHERE ct.id IS NULL ${onlyKey ? `AND ${PHONE_KEY("cl.phone_number")} = ?` : ""}
      ORDER BY cl.called_at DESC, cl.id DESC
      LIMIT ${Number(limit) || 5000}`,
    onlyKey ? [onlyKey] : []
  );
  if (!orphans.length) return { linked: 0, created: 0, skipped: 0 };
  const groups = new Map();
  for (const r of orphans) {
    if (String(r.k || "").length !== 10) continue;
    if (!groups.has(r.k)) groups.set(r.k, []);
    groups.get(r.k).push(r);           // newest call first
  }
  if (!groups.size) return { linked: 0, created: 0, skipped: 0 };
  const keys = [...groups.keys()];
  const existing = new Map();
  const deleted = new Set();
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const ph = chunk.map(() => "?").join(",");
    // eslint-disable-next-line no-await-in-loop
    for (const r of await query(`SELECT MIN(id) AS id, ${PHONE_KEY("phone_number")} AS k FROM contacts WHERE ${PHONE_KEY("phone_number")} IN (${ph}) GROUP BY k`, chunk)) existing.set(r.k, r.id);
  }
  // Numbers whose contact was removed on purpose (the audit log keeps the removed contact's number).
  try {
    const rows = await query(
      `SELECT details FROM audit_logs WHERE action IN ('contact.delete','contact.wrong_number_delete') AND details IS NOT NULL ORDER BY id DESC LIMIT 20000`);
    for (const r of rows) { const m = /"phone_number"\s*:\s*"([^"]*)"/.exec(String(r.details || "")); if (m) deleted.add(last10(m[1])); }
  } catch { /* no audit table — nothing known to be deleted */ }

  const cols = await contactCols();
  let linked = 0, created = 0, skipped = 0;
  for (const [k, calls] of groups) {
    let cid = existing.get(k) || null;
    if (!cid) {
      if (deleted.has(k) || calls.some((c) => c.status_name === "Wrong Number")) { skipped += calls.length; continue; }
      const s = calls[0];                                     // latest call = the freshest snapshot
      const pick = (f) => calls.map((c) => c[f]).find((v) => v != null && String(v).trim() !== "") ?? null;
      const data = {
        person_name: String(pick("person_name") || s.phone_number).slice(0, 255),
        phone_number: s.phone_number,
        address: pick("address"),
        designation_id: pick("designation_id"),
        // Lok Sabha is no longer a political location: new contacts get Zone → District → Assembly → Block only (calls keep their stored lok_sabha_id).
        zone_id: pick("zone_id"), district_id: pick("district_id"),
        assembly_id: pick("assembly_id"), ward_id: pick("ward_id"), booth_id: pick("booth_id"),
      };
      if (cols.has("created_by_user_id")) data.created_by_user_id = s.user_id || null;
      if (cols.has("approval_status")) data.approval_status = "approved";
      if (cols.has("source")) data.source = "my_calls";
      const names = Object.keys(data).filter((c) => cols.has(c));
      try {
        // eslint-disable-next-line no-await-in-loop
        const res = await query(`INSERT INTO contacts (${names.join(",")}) VALUES (${names.map(() => "?").join(",")})`, names.map((n) => data[n]));
        cid = res.insertId;
        created++;
        // eslint-disable-next-line no-await-in-loop
        await query("INSERT INTO audit_logs (actor_user_id, actor_name, action, entity_type, entity_id, details) VALUES (NULL, 'system', 'contact.create_from_calls', 'contact', ?, ?)",
          [String(cid), JSON.stringify({ phone_number: data.phone_number, calls: calls.length })]).catch(() => {});
      } catch (e) {
        if (e?.code !== "ER_DUP_ENTRY") throw e;
        // eslint-disable-next-line no-await-in-loop
        const [ex] = await query(`SELECT MIN(id) AS id FROM contacts WHERE ${PHONE_KEY("phone_number")} = ?`, [k]);
        cid = ex?.id || null;
      }
    }
    if (!cid) { skipped += calls.length; continue; }
    // eslint-disable-next-line no-await-in-loop
    const res = await query(`UPDATE calls SET contact_id = ? WHERE id IN (${calls.map(() => "?").join(",")}) AND (contact_id IS NULL OR contact_id NOT IN (SELECT id FROM contacts))`,
      [cid, ...calls.map((c) => c.id)]);
    linked += res.affectedRows || 0;
  }
  if (linked || created) console.log(`[call-contact-sync] linked ${linked} call(s), created ${created} contact(s), skipped ${skipped} (removed on purpose / wrong number).`);
  return { linked, created, skipped };
}
