import { query } from "@/lib/db";
import { complaintScope } from "@/lib/complaintAccess";
import { assembliesForPhones } from "@/lib/complaintWorker";
import { phoneKey } from "@/lib/phone";
import { districtZoneSql } from "@/lib/politicalHierarchy";

// The ONE place the complaints list is queried: the same filters, the same
// geographic scope and the same Assembly rule for the on-screen list, its counts and
// the PDF export — so what is exported is exactly what the viewer is allowed to see
// under the filters they chose. `searchParams` is a URLSearchParams.
// Name, Phone Number and Address search (partial, case-insensitive). Used by the list, the counts and the export.
//  - A query made only of digits and phone punctuation ("98765 43210", "+91-98765-43210", "098765", "43210") is a
//    PHONE search: matched on the digits alone against the stored number's digits, with a country code (+91 / 91 / 0)
//    on the search dropped, so every way of writing a number finds it.
//  - Anything else is a TEXT search: each word must appear in the name, the address, the Assembly name or the phone
//    text (words in any order, any field), so "rahul raipur" finds Rahul at a Raipur address.
// Joins are one-to-one with the complaint row, so a complaint can never appear twice.
const PHONE_DIGITS = "REGEXP_REPLACE(IFNULL(c.citizen_phone,''), '[^0-9]', '')";
export function complaintSearchClause(raw) {
  const q = String(raw || "").trim().slice(0, 200);
  if (!q) return { sql: "", params: [] };
  const esc = (t) => t.replace(/[\\%_]/g, "\\$&");
  if (/^[\d\s()+.\-]+$/.test(q)) {
    let d = q.replace(/\D/g, "");
    if (d.length > 10) d = d.slice(-10);                 // +91 98765 43210 / 0 98765 43210 -> the 10-digit number
    if (!d) return { sql: "", params: [] };
    return { sql: `${PHONE_DIGITS} LIKE ?`, params: [`%${d}%`] };
  }
  const words = q.split(/\s+/).filter(Boolean).slice(0, 8);
  const parts = [], params = [];
  for (const w of words) {
    const like = `%${esc(w)}%`;
    parts.push("(c.citizen_name LIKE ? OR c.citizen_address LIKE ? OR la.name LIKE ? OR c.citizen_phone LIKE ?)");
    params.push(like, like, like, like);
  }
  return { sql: `(${parts.join(" AND ")})`, params };
}

export async function loadComplaintRows(session, searchParams) {
  // Caller → ONLY complaints assigned to their own user id (from the session); everyone else → their usual geographic scope.
  const scope = complaintScope(session, "c");
  const statusF = searchParams.get("status");
  const typeF = searchParams.get("type");
  const zoneId = searchParams.get("zone_id");
  const districtId = searchParams.get("district_id");
  const search = searchParams.get("search");
  const where = [], params = [];
  if (statusF) { where.push("c.status = ?"); params.push(statusF); }
  if (typeF) { where.push("c.type = ?"); params.push(typeF); }
  // complaints has no zone_id column: the Zone is the District's Zone. Only ever narrows (AND-ed with the scope below).
  if (zoneId) { where.push(`${districtZoneSql("c.district_id")} = ?`); params.push(zoneId); }
  if (districtId) { where.push("c.district_id = ?"); params.push(districtId); }
  const sc = complaintSearchClause(search);
  if (sc.sql) { where.push(sc.sql); params.push(...sc.params); }
  if (scope.where) { where.push(scope.where.replace(/^AND /, "")); params.push(...scope.params); }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const rows = await query(
    `SELECT c.*, ld.name AS district_name, la.name AS assembly_name, t.name AS team_name, dg.name AS designation_name,
            au.username AS assigned_user_name, cu.username AS created_by_name,
            ${districtZoneSql("c.district_id")} AS zone_id,
            (SELECT lz.name FROM locations lz WHERE lz.id = ${districtZoneSql("c.district_id")}) AS zone_name,
            TIMESTAMPDIFF(HOUR, c.created_at, NOW()) AS age_hours
       FROM complaints c
       LEFT JOIN users au ON au.id = c.assigned_user_id
       LEFT JOIN users cu ON cu.id = c.created_by_user_id
       LEFT JOIN locations ld ON ld.id = c.district_id
       LEFT JOIN locations la ON la.id = c.assembly_id
       LEFT JOIN teams t ON t.id = c.assigned_team_id
       LEFT JOIN designations dg ON dg.id = c.designation_id
       ${whereSql}
       ORDER BY FIELD(c.status,'open','in_progress','resolved','closed'), c.created_at DESC`,
    params
  );
  // Assembly: the complaint's own saved Assembly wins. For older complaints that
  // never recorded one, show the Assembly of the Worker behind the mobile number
  // when it is unambiguous (display only — the record is not modified); otherwise
  // leave it empty rather than show anything uncertain.
  const missing = rows.filter((c) => c.assembly_id == null && c.citizen_phone).map((c) => c.citizen_phone);
  const derived = missing.length ? await assembliesForPhones(missing) : new Map();
  for (const c of rows) {
    if (c.assembly_id != null) { c.assembly_source = "saved"; continue; }
    const d = derived.get(phoneKey(c.citizen_phone));
    if (d) { c.assembly_name = d.name; c.assembly_source = "worker"; }
    else c.assembly_source = null;
  }
  const seen = new Set();
  return { rows: rows.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true))), scope };
}
