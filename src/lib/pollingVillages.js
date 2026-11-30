import { query } from "@/lib/db";

// POLLING STATION MASTER → VILLAGES. Each row of the Polling Station Master is one Vidhan Sabha (la_assemblies, keyed by its id —
// never by name); it can hold MANY villages. Stored in their own table so a village can be added, renamed or deleted on its own,
// and a village name is kept once per Vidhan Sabha (case / spacing-insensitive). Nothing else in the master is changed.

let ensured = false;
export async function ensurePollingVillages() {
  if (ensured) return;
  await query(`CREATE TABLE IF NOT EXISTS la_polling_villages (
    id INT AUTO_INCREMENT PRIMARY KEY,
    assembly_id INT NOT NULL,
    name VARCHAR(160) NOT NULL,
    name_key VARCHAR(160) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_lpv_asm_name (assembly_id, name_key),
    KEY idx_lpv_asm (assembly_id),
    CONSTRAINT fk_lpv_asm FOREIGN KEY (assembly_id) REFERENCES la_assemblies (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  ensured = true;
}

export const villageKey = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const clean = (s) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, 160);

// "Village A, Village B\nVillage C; Village D" → unique, trimmed names (one per line or comma / semicolon separated).
export function parseVillageList(text) {
  const out = [];
  const seen = new Set();
  for (const part of String(text ?? "").split(/[\n,;]+/)) {
    const n = clean(part);
    if (!n || seen.has(villageKey(n))) continue;
    seen.add(villageKey(n));
    out.push(n);
  }
  return out;
}

// assembly id → [{ id, name }] (alphabetical), for the given assemblies (all when ids is null).
export async function villagesByAssembly(ids = null) {
  await ensurePollingVillages();
  const rows = ids && ids.length
    ? await query(`SELECT id, assembly_id, name FROM la_polling_villages WHERE assembly_id IN (${ids.map(() => "?").join(",")}) ORDER BY name`, ids)
    : ids ? [] : await query("SELECT id, assembly_id, name FROM la_polling_villages ORDER BY name");
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.assembly_id)) m.set(r.assembly_id, []);
    m.get(r.assembly_id).push({ id: r.id, name: r.name });
  }
  return m;
}

// Add several villages to one Vidhan Sabha at once. Names it already has are skipped (reported), never duplicated.
export async function addVillages(assemblyId, text) {
  await ensurePollingVillages();
  const names = parseVillageList(text);
  const added = [], skipped = [];
  for (const n of names) {
    // eslint-disable-next-line no-await-in-loop
    const r = await query("INSERT IGNORE INTO la_polling_villages (assembly_id, name, name_key) VALUES (?, ?, ?)", [assemblyId, n, villageKey(n)]);
    (r.affectedRows ? added : skipped).push(n);
  }
  return { added, skipped };
}

export async function renameVillage(id, name) {
  await ensurePollingVillages();
  const n = clean(name);
  if (!n) return { error: "Enter the village name." };
  const [v] = await query("SELECT id, assembly_id FROM la_polling_villages WHERE id = ?", [id]);
  if (!v) return { error: "Village not found.", status: 404 };
  const [dup] = await query("SELECT id FROM la_polling_villages WHERE assembly_id = ? AND name_key = ? AND id <> ? LIMIT 1", [v.assembly_id, villageKey(n), id]);
  if (dup) return { error: `"${n}" is already listed for this Vidhan Sabha.`, status: 409 };
  await query("UPDATE la_polling_villages SET name = ?, name_key = ? WHERE id = ?", [n, villageKey(n), id]);
  return { ok: true, assembly_id: v.assembly_id };
}

export async function deleteVillage(id) {
  await ensurePollingVillages();
  const [v] = await query("SELECT id, assembly_id, name FROM la_polling_villages WHERE id = ?", [id]);
  if (!v) return { error: "Village not found.", status: 404 };
  await query("DELETE FROM la_polling_villages WHERE id = ?", [id]);
  return { ok: true, assembly_id: v.assembly_id, name: v.name };
}
