import { query } from "@/lib/db";

// BLOCK POPULATION + VILLAGES (Master Data → Political Location → Assembly-wise Blocks).
//   • block_population  one row per Block (locations.type = 'ward', shown as "Block"): its Population.
//   • block_villages    MANY villages per Block, each with its own population. A village name is kept once per Block
//                       (case / spacing-insensitive). Deleting a Block removes its villages and population with it.
// Additive only — the locations table (and every Block's name / Hindi name) is not changed.

let ensured = false;
export async function ensureBlockVillages() {
  if (ensured) return;
  await query(`CREATE TABLE IF NOT EXISTS block_population (
    block_id INT NOT NULL PRIMARY KEY,
    population INT UNSIGNED NULL,
    updated_by INT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_bp_block FOREIGN KEY (block_id) REFERENCES locations (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await query(`CREATE TABLE IF NOT EXISTS block_villages (
    id INT AUTO_INCREMENT PRIMARY KEY,
    block_id INT NOT NULL,
    name VARCHAR(160) NOT NULL,
    name_key VARCHAR(160) NOT NULL,
    population INT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_bv_block_name (block_id, name_key),
    KEY idx_bv_block (block_id),
    CONSTRAINT fk_bv_block FOREIGN KEY (block_id) REFERENCES locations (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  // POPULATED (★) — a starred Block is a "Populated Block" (counted on the MLA Profile → Populated Block card). Additive.
  const pcols = new Set((await query("SHOW COLUMNS FROM block_population")).map((c) => c.Field));
  if (!pcols.has("populated")) {
    try { await query("ALTER TABLE block_population ADD COLUMN populated TINYINT(1) NOT NULL DEFAULT 0, ADD COLUMN populated_by INT NULL, ADD COLUMN populated_at DATETIME NULL"); }
    catch (e) { if (!/duplicate column/i.test(e?.message || "")) throw e; }
  }
  // TOTAL VILLAGE COUNT of each Assembly (Master Data → Assembly-wise Blocks; only the total is entered).
  await query(`CREATE TABLE IF NOT EXISTS assembly_village_count (
    assembly_id INT NOT NULL PRIMARY KEY,
    total_villages INT UNSIGNED NULL,
    updated_by INT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_avc_assembly FOREIGN KEY (assembly_id) REFERENCES locations (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  ensured = true;
}

// ★ on / off for one Block (the row is created when the Block has none yet; Population / villages are untouched).
export async function setBlockPopulated(blockId, on, by) {
  await ensureBlockVillages();
  const v = on ? 1 : 0;
  await query(
    `INSERT INTO block_population (block_id, population, populated, populated_by, populated_at) VALUES (?, NULL, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE populated = VALUES(populated), populated_by = VALUES(populated_by), populated_at = VALUES(populated_at)`,
    [Number(blockId), v, by ?? null]
  );
  return v;
}

// Number of live (not removed / legacy) Blocks of an Assembly saved with ★ — the Populated Block count.
export async function populatedBlockCount(assemblyId) {
  await ensureBlockVillages();
  const [r] = await query(
    `SELECT COUNT(*) AS n FROM block_population bp JOIN locations w ON w.id = bp.block_id
      WHERE bp.populated = 1 AND w.type = 'ward' AND w.parent_id = ? AND COALESCE(w.status,'active') NOT IN ('removed','legacy')`,
    [Number(assemblyId)]
  );
  return Number(r?.n) || 0;
}

// The Blocks of an Assembly marked ★ (Populated) in Master Data → Assembly-wise Blocks, in Master Data order:
// [{ id, name, name_hi }]. Read live, so starring / unstarring shows on the next read.
export async function populatedBlocks(assemblyId) {
  await ensureBlockVillages();
  const rows = await query(
    `SELECT w.id, w.name, w.name_hi FROM block_population bp JOIN locations w ON w.id = bp.block_id
      WHERE bp.populated = 1 AND w.type = 'ward' AND w.parent_id = ? AND COALESCE(w.status,'active') NOT IN ('removed','legacy')
      ORDER BY COALESCE(w.sort_order, 999999), w.name`,
    [Number(assemblyId)]
  );
  return rows.map((r) => ({ id: r.id, name: r.name, name_hi: r.name_hi || null }));
}

// "" / null → null (cleared); otherwise a whole number 0 … 100000, or an error.
export function parseVillageCount(v) {
  if (v === undefined || v === null || String(v).trim() === "") return { value: null };
  const n = Number(String(v).replace(/[,\s]/g, ""));
  if (!Number.isInteger(n) || n < 0) return { error: "Total Village Count must be a whole number (0 or more)." };
  if (n > 100000) return { error: "Total Village Count is too large." };
  return { value: n };
}
export async function getAssemblyVillageCount(assemblyId) {
  await ensureBlockVillages();
  const [r] = await query("SELECT total_villages FROM assembly_village_count WHERE assembly_id = ?", [Number(assemblyId)]);
  return r?.total_villages != null ? Number(r.total_villages) : null;
}
export async function setAssemblyVillageCount(assemblyId, value, by) {
  await ensureBlockVillages();
  await query(
    `INSERT INTO assembly_village_count (assembly_id, total_villages, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE total_villages = VALUES(total_villages), updated_by = VALUES(updated_by)`,
    [Number(assemblyId), value, by ?? null]
  );
}

const clean = (s) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, 160);
export const villageKey = (s) => clean(s).toLowerCase();

// "" / null → null (not entered); otherwise a whole number ≥ 0, or an error message.
export function parsePopulation(v) {
  if (v === undefined || v === null || String(v).trim() === "") return { value: null };
  const n = Number(String(v).replace(/[,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return { error: "Population must be a whole number (0 or more)." };
  if (n > 4294967295) return { error: "Population is too large." };
  return { value: n };
}

// block id → { population, villages_count, villages_population } for the given Blocks.
export async function blockStats(blockIds) {
  await ensureBlockVillages();
  const ids = (blockIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const out = new Map(ids.map((id) => [id, { population: null, populated: false, villages_count: 0, villages_population: 0 }]));
  if (!ids.length) return out;
  const ph = ids.map(() => "?").join(",");
  for (const r of await query(`SELECT block_id, population, populated FROM block_population WHERE block_id IN (${ph})`, ids)) {
    const o = out.get(Number(r.block_id));
    o.population = r.population != null ? Number(r.population) : null;
    o.populated = Number(r.populated) === 1;
  }
  for (const r of await query(`SELECT block_id, COUNT(*) AS n, COALESCE(SUM(population), 0) AS pop FROM block_villages WHERE block_id IN (${ph}) GROUP BY block_id`, ids)) {
    const o = out.get(Number(r.block_id));
    o.villages_count = Number(r.n) || 0; o.villages_population = Number(r.pop) || 0;
  }
  return out;
}

export async function setBlockPopulation(blockId, population, by) {
  await ensureBlockVillages();
  await query(
    `INSERT INTO block_population (block_id, population, updated_by) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE population = VALUES(population), updated_by = VALUES(updated_by)`,
    [Number(blockId), population, by ?? null]
  );
}

export async function listVillages(blockId) {
  await ensureBlockVillages();
  return (await query("SELECT id, name, population FROM block_villages WHERE block_id = ? ORDER BY name", [Number(blockId)]))
    .map((v) => ({ id: Number(v.id), name: v.name, population: v.population != null ? Number(v.population) : null }));
}

// Add several villages at once: rows [{ name, population }]. Names already in this Block are skipped (reported), never doubled.
export async function addVillages(blockId, rows) {
  await ensureBlockVillages();
  const added = [], skipped = [], errors = [];
  const seen = new Set();
  for (const raw of rows || []) {
    const name = clean(raw?.name);
    if (!name) continue;
    const key = villageKey(name);
    if (seen.has(key)) { skipped.push(name); continue; }
    seen.add(key);
    const p = parsePopulation(raw?.population);
    if (p.error) { errors.push(`${name}: ${p.error}`); continue; }
    // eslint-disable-next-line no-await-in-loop
    const r = await query("INSERT IGNORE INTO block_villages (block_id, name, name_key, population) VALUES (?, ?, ?, ?)", [Number(blockId), name, key, p.value]);
    (r.affectedRows ? added : skipped).push(name);
  }
  return { added, skipped, errors };
}

export async function updateVillage(blockId, villageId, { name, population }) {
  await ensureBlockVillages();
  const [v] = await query("SELECT id FROM block_villages WHERE id = ? AND block_id = ?", [Number(villageId), Number(blockId)]);
  if (!v) return { error: "Village not found.", status: 404 };
  const sets = [], vals = [];
  if (name !== undefined) {
    const n = clean(name);
    if (!n) return { error: "Enter the village name.", status: 400 };
    const [dup] = await query("SELECT id FROM block_villages WHERE block_id = ? AND name_key = ? AND id <> ? LIMIT 1", [Number(blockId), villageKey(n), Number(villageId)]);
    if (dup) return { error: `"${n}" is already listed in this Block.`, status: 409 };
    sets.push("name = ?", "name_key = ?"); vals.push(n, villageKey(n));
  }
  if (population !== undefined) {
    const p = parsePopulation(population);
    if (p.error) return { error: p.error, status: 400 };
    sets.push("population = ?"); vals.push(p.value);
  }
  if (!sets.length) return { error: "Nothing to update.", status: 400 };
  await query(`UPDATE block_villages SET ${sets.join(", ")} WHERE id = ?`, [...vals, Number(villageId)]);
  return { ok: true };
}

export async function deleteVillage(blockId, villageId) {
  await ensureBlockVillages();
  const r = await query("DELETE FROM block_villages WHERE id = ? AND block_id = ?", [Number(villageId), Number(blockId)]);
  if (!r.affectedRows) return { error: "Village not found.", status: 404 };
  return { ok: true };
}
