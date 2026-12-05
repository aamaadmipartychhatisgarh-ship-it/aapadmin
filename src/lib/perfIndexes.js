import { query } from "@/lib/db";

// PERFORMANCE INDEXES — additive, idempotent indexes on the columns the busiest pages filter / join / sort on (Contacts list
// and counts, Dashboard, Assembly-wise breakdowns, Incomplete Designation, Calls history). Each index is created only when its
// table + columns exist and no index already STARTS with the same column(s); nothing else in the schema or data changes.
// Runs once per server process (first request that calls it); failures are logged and ignored, never break a request.
const WANTED = [
  ["contacts", "idx_perf_contacts_assembly", ["assembly_id"]],
  ["contacts", "idx_perf_contacts_lok_sabha", ["lok_sabha_id"]],
  ["contacts", "idx_perf_contacts_zone", ["zone_id"]],
  ["contacts", "idx_perf_contacts_worker", ["worker_id"]],
  ["contacts", "idx_perf_contacts_designation", ["designation_id"]],
  ["contacts", "idx_perf_contacts_created", ["created_at"]],
  ["contacts", "idx_perf_contacts_person_name", ["person_name"]],
  ["calls", "idx_perf_calls_contact_time", ["contact_id", "called_at"]],
  ["calls", "idx_perf_calls_called_at", ["called_at"]],
  ["locations", "idx_perf_locations_type_parent", ["type", "parent_id"]],
  ["workers", "idx_perf_workers_phone", ["phone"]],
  ["users", "idx_perf_users_contact", ["contact_id"]],
  ["designation_assignments", "idx_perf_da_status_assembly", ["status", "assembly_id"]],
];

let started = null;
export function ensurePerformanceIndexes() {
  if (!started) started = run().catch((e) => console.error("[perf indexes]", e?.message || e));
  return started;
}

async function run() {
  const tables = [...new Set(WANTED.map(([t]) => t))];
  const cols = await query(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${tables.map(() => "?").join(",")})`, tables);
  const has = new Set(cols.map((r) => `${r.t}.${r.c}`));
  const idx = await query(
    `SELECT TABLE_NAME AS t, INDEX_NAME AS i, SEQ_IN_INDEX AS s, COLUMN_NAME AS c FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${tables.map(() => "?").join(",")}) ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX`, tables);
  const existing = new Map(); // "table.index" → [cols]
  for (const r of idx) { const k = `${r.t}.${r.i}`; if (!existing.has(k)) existing.set(k, []); existing.get(k).push(r.c); }
  const covered = (table, wanted) => [...existing.entries()].some(([k, c]) => k.startsWith(`${table}.`) && wanted.every((w, n) => c[n] === w));
  for (const [table, name, columns] of WANTED) {
    if (!columns.every((c) => has.has(`${table}.${c}`))) continue;   // table / column not on this database
    if (covered(table, columns)) continue;                            // an index already leads with these columns
    try {
      // eslint-disable-next-line no-await-in-loop
      await query(`ALTER TABLE \`${table}\` ADD INDEX \`${name}\` (${columns.map((c) => `\`${c}\``).join(", ")})`);
      console.log(`[perf indexes] added ${table}.${name}`);
    } catch (e) {
      if (!/Duplicate key name/i.test(e?.message || "")) console.error(`[perf indexes] ${table}.${name}:`, e?.message || e);
    }
  }
}
