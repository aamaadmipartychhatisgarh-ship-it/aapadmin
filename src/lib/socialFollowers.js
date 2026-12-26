import { query } from "@/lib/db";
import { normalizeRole, ROLES, zoneIdsOf } from "@/lib/permissions";
import { ensureSocialPageSchema } from "@/lib/socialPageSchema";
import { todayIST } from "@/lib/socialDates";
import { districtZoneSql, districtLokSabhaSql, validateLocationChain, ensureHierarchySchema } from "@/lib/politicalHierarchy";

// FOLLOWERS HISTORY. social_pages.followers is ONE current number the team keeps up to date by hand; it never carried history. Each time
// it is set (page created, followers edited) - and, as a safety net, whenever a read finds the current number differs from the last
// recorded one - the value is stored as a dated snapshot (one per page per day, the last value of that day wins). A date's follower
// count is then the NEAREST SNAPSHOT ON OR BEFORE that date (the number stays what it was until the next update). Nothing is estimated:
// a date earlier than a page's first snapshot has NO count, and is reported as unavailable - never as zero.
export async function recordFollowerSnapshot(pageId, followers, source = "update", userId = null) {
  await ensureSocialPageSchema();
  await query(
    `INSERT INTO social_page_follower_snapshots (page_id, snapshot_date, followers, source, recorded_by)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE followers = VALUES(followers), source = VALUES(source), recorded_by = VALUES(recorded_by)`,
    [pageId, todayIST(), Math.max(0, Math.floor(Number(followers) || 0)), source, userId]
  );
}

// A page's AREA (optional): social_pages.zone_id / district_id, added here additively (nullable, never dropped). NULL zone and
// district = a state-wide page. Lok Sabha is no longer a political location: the older social_pages.lok_sabha_id /
// lok_sabha_name stay in the DB untouched (and keep UNIQUE(lok_sabha_id, platform, handle) happy - new rows carry NULL) but are
// neither shown nor written; they are read ONLY as the scope fallback below for an older page that has no area set yet.
let areaReady = false;
export async function ensureSocialPageArea() {
  if (areaReady) return;
  await ensureSocialPageSchema();
  await ensureHierarchySchema();   // locations.lok_sabha_parent_id (read by the legacy scope fallback)
  for (const col of ["zone_id", "district_id"]) {
    try {
      const [r] = await query(
        `SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'social_pages' AND COLUMN_NAME = ?`, [col]);
      if (Number(r?.n || 0) === 0) await query(`ALTER TABLE social_pages ADD COLUMN ${col} INT NULL`);
    } catch (e) { console.error(`[social] ensure social_pages.${col}:`, e?.message || e); }
  }
  areaReady = true;
}

// SELECT fragment: the page's Zone / District names (from Master Data) — `area_name` = District, else Zone, else null (state-wide).
export const pageAreaSelect = (alias = "sp") =>
  `(SELECT zn.name FROM locations zn WHERE zn.id = ${alias}.zone_id) AS zone_name,
   (SELECT dn.name FROM locations dn WHERE dn.id = ${alias}.district_id) AS district_name,
   COALESCE((SELECT dn2.name FROM locations dn2 WHERE dn2.id = ${alias}.district_id), (SELECT zn2.name FROM locations zn2 WHERE zn2.id = ${alias}.zone_id)) AS area_name`;

// Validate an optional page area { zone_id, district_id } from a request body. A District alone takes its Zone from the hierarchy.
// Returns { zone_id, district_id } (numbers or null) or { error }.
export async function resolvePageArea(d) {
  const id = (v) => (v === "" || v == null || v === "all" ? null : Number(v));
  let zone_id = id(d.zone_id), district_id = id(d.district_id);
  if ((zone_id != null && !(zone_id > 0)) || (district_id != null && !(district_id > 0))) return { error: "Invalid Zone / District." };
  if (district_id != null && zone_id == null) {
    const [r] = await query(`SELECT ${districtZoneSql("?")} AS z`, [district_id]);
    zone_id = r?.z ? Number(r.z) : null;
  }
  const err = await validateLocationChain({ zone_id, district_id });
  if (err) return { error: err };
  return { zone_id, district_id };
}

// The page scope of zone / district / assembly admins (the Pages list, the Command Centre aggregates, the dashboard and the
// followers report all use it). Pages are scoped by their Zone / District:
//   zone_admin     → pages of their Zone (any district in it, or the zone as a whole)
//   district_admin → pages of their District, and zone-wide pages of their District's Zone
//   assembly_admin → the same, for the District that owns their Assembly
// An OLDER page with no area yet falls back to its stored Lok Sabha: in scope when that Lok Sabha was the former Lok Sabha of a
// district of the admin's Zone / of the admin's District (districtLokSabhaSql - the only way to read the legacy mapping).
// State-wide pages (no area, no Lok Sabha) stay with the state-level roles, as before.
export function socialPageScope(session, alias = "sp") {
  const role = normalizeRole(session.user.role), u = session.user;
  const a = alias;
  const noArea = `${a}.zone_id IS NULL AND ${a}.district_id IS NULL AND ${a}.lok_sabha_id IS NOT NULL`;
  if (role === ROLES.ZONE_ADMIN && u.scope_zone_id) {
    return {
      where: `AND (${a}.zone_id IN (${zoneIdsOf(u).map(() => "?").join(",")}) OR (${noArea} AND ${a}.lok_sabha_id IN (SELECT ${districtLokSabhaSql("fd.id")} FROM locations fd WHERE fd.type = 'district' AND ${districtZoneSql("fd.id")} IN (${zoneIdsOf(u).map(() => "?").join(",")}))))`,
      params: [...zoneIdsOf(u), ...zoneIdsOf(u)],
    };
  }
  const districtScope = (dExpr, v) => ({
    where: `AND (${a}.district_id = ${dExpr} OR (${a}.district_id IS NULL AND ${a}.zone_id = ${districtZoneSql(dExpr)}) OR (${noArea} AND ${a}.lok_sabha_id = ${districtLokSabhaSql(dExpr)}))`,
    params: [v, v, v],
  });
  if (role === ROLES.DISTRICT_ADMIN && u.home_district_id) return districtScope("?", u.home_district_id);
  if (role === ROLES.ASSEMBLY_ADMIN && u.scope_assembly_id) return districtScope("(SELECT pa.parent_id FROM locations pa WHERE pa.id = ?)", u.scope_assembly_id);
  return { where: "", params: [] };
}

export const PLATFORM_LABEL = { facebook: "Facebook", instagram: "Instagram", twitter: "Twitter / X" };

// Growth of every page in scope between two dates (both inclusive, start <= end, end <= today - validated by the caller).
export async function followersGrowth(session, { start, end, platform = null, userId = null }) {
  await ensureSocialPageArea();
  const sc = socialPageScope(session);
  const w = ["1 = 1"], params = [];
  if (platform) { w.push("sp.platform = ?"); params.push(platform); }
  const pages = await query(
    `SELECT sp.id, sp.platform, sp.handle, ${pageAreaSelect("sp")}, sp.followers FROM social_pages sp WHERE ${w.join(" AND ")} ${sc.where} ORDER BY sp.platform, sp.handle, sp.id`,
    [...params, ...sc.params]
  );
  // Safety net: a page whose current number is not the last recorded one gets today's snapshot of the current number.
  if (pages.length) {
    const ph = pages.map(() => "?").join(",");
    const last = await query(
      `SELECT s.page_id, s.followers FROM social_page_follower_snapshots s
        WHERE s.page_id IN (${ph}) AND s.snapshot_date = (SELECT MAX(x.snapshot_date) FROM social_page_follower_snapshots x WHERE x.page_id = s.page_id)`,
      pages.map((p) => p.id)
    );
    const lastBy = new Map(last.map((r) => [r.page_id, r.followers]));
    for (const p of pages) {
      if (!lastBy.has(p.id) || Number(lastBy.get(p.id)) !== Number(p.followers ?? 0)) await recordFollowerSnapshot(p.id, p.followers ?? 0, lastBy.has(p.id) ? "sync" : "initial", userId);
    }
  }
  const at = async (pageId, date) => {
    const [r] = await query(
      `SELECT followers, DATE_FORMAT(snapshot_date, '%Y-%m-%d') AS d FROM social_page_follower_snapshots WHERE page_id = ? AND snapshot_date <= ? ORDER BY snapshot_date DESC LIMIT 1`,
      [pageId, date]
    );
    return r ? { followers: Number(r.followers), as_of: r.d } : null;
  };
  const rows = [];
  for (const p of pages) {
    const s = await at(p.id, start), e = await at(p.id, end);
    const [first] = await query(`SELECT DATE_FORMAT(MIN(snapshot_date), '%Y-%m-%d') AS d FROM social_page_follower_snapshots WHERE page_id = ?`, [p.id]);
    const ok = !!(s && e);
    rows.push({
      id: p.id, platform: p.platform, platform_label: PLATFORM_LABEL[p.platform] || p.platform, handle: p.handle, area_name: p.area_name || null,
      start_followers: s ? s.followers : null, start_as_of: s ? s.as_of : null,
      end_followers: e ? e.followers : null, end_as_of: e ? e.as_of : null,
      growth: ok ? e.followers - s.followers : null,
      status: ok ? "ok" : "unavailable",
      note: ok ? null : `No follower record on or before ${!s ? start : end}${first?.d ? ` (first record: ${first.d.slice(8, 10)}/${first.d.slice(5, 7)}/${first.d.slice(0, 4)})` : ""}`,
    });
  }
  const good = rows.filter((r) => r.status === "ok");
  const totals = {
    pages: rows.length, compared: good.length, unavailable: rows.length - good.length,
    start_followers: good.reduce((a, r) => a + r.start_followers, 0), end_followers: good.reduce((a, r) => a + r.end_followers, 0),
    growth: good.reduce((a, r) => a + r.growth, 0),
  };
  return { start, end, platform, rows, totals };
}
