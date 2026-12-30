import { ensureHouseNoColumn } from "@/lib/contactHouseNo";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isSuperAdmin } from "@/lib/permissions";
import { query } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { effectiveZoneSql } from "@/lib/assignmentRules";
import { DESIGNATION_NAMES_SQL, ensureContactDesignationsSchema } from "@/lib/contactDesignations";

const NO_STORE = { "Cache-Control": "no-store" };
// "Blank Zone" = no Zone can be found for the contact at all (its own Zone, or one reached through its Lok Sabha /
// District / Assembly / Block). Such a contact is never in a caller's calling list (workspace queue / claim / top-up).
const BLANK = `${effectiveZoneSql("c")} IS NULL`;

// GET /api/contacts/no-zone?q=&page=&page_size= — Super Admin: the contacts that have no Zone.
export async function GET(request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    if (!isSuperAdmin(session)) return NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE });
    await ensureContactDesignationsSchema();
    const sp = new URL(request.url).searchParams;
    const page = Math.max(1, parseInt(sp.get("page") || "1", 10) || 1);
    const pageSize = Math.min(200, Math.max(10, parseInt(sp.get("page_size") || "50", 10) || 50));
    const q = String(sp.get("q") || "").trim().slice(0, 100);
    let where = `WHERE ${BLANK}`;
    const params = [];
    if (q) { where += " AND (c.person_name LIKE ? OR c.phone_number LIKE ?)"; params.push(`%${q}%`, `%${q}%`); }
    const [{ n }] = await query(`SELECT COUNT(*) AS n FROM contacts c ${where}`, params);
    const houseNoSel = (await ensureHouseNoColumn()) ? ", c.house_no" : "";
    const rows = await query(
      `SELECT c.id, c.person_name, c.phone_number, c.address, c.village${houseNoSel}, c.created_at, c.assigned_to_user_id, u.username AS assigned_to_username,
              ${DESIGNATION_NAMES_SQL} AS designation_name
         FROM contacts c LEFT JOIN users u ON u.id = c.assigned_to_user_id
         ${where}
        ORDER BY c.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params
    );
    return NextResponse.json({ contacts: rows, total: Number(n), page, page_size: pageSize }, { headers: NO_STORE });
  } catch (err) {
    console.error("[no-zone] list:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

// POST /api/contacts/no-zone { contact_ids: [...], zone_id } — set the Zone of blank-Zone contacts. Only `zone_id` is
// written, and only on contacts that still have no Zone (so nothing already zoned is overwritten). From then on the
// contact is in that Zone: its callers can see it in Zone Contacts and call it.
export async function POST(request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    if (!isSuperAdmin(session)) return NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE });
    const body = await request.json().catch(() => ({}));
    const ids = [...new Set((Array.isArray(body.contact_ids) ? body.contact_ids : []).map(Number).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 2000);
    const zoneId = Number(body.zone_id);
    if (!ids.length) return NextResponse.json({ message: "Select at least one contact." }, { status: 400, headers: NO_STORE });
    if (!Number.isInteger(zoneId) || zoneId <= 0) return NextResponse.json({ message: "Select a Zone." }, { status: 400, headers: NO_STORE });
    const [z] = await query("SELECT id, name FROM locations WHERE id = ? AND type = 'zone'", [zoneId]);
    if (!z) return NextResponse.json({ message: "Zone not found." }, { status: 400, headers: NO_STORE });
    const res = await query(
      `UPDATE contacts c SET c.zone_id = ? WHERE c.id IN (${ids.map(() => "?").join(",")}) AND ${BLANK}`,
      [zoneId, ...ids]
    );
    const updated = res.affectedRows || 0;
    logAudit(session, { action: "contact_zone_assign", entityType: "contact", entityId: ids.slice(0, 20).join(","), details: { zone_id: zoneId, zone_name: z.name, requested: ids.length, updated } });
    return NextResponse.json({ ok: true, updated, skipped: ids.length - updated, zone: z }, { headers: NO_STORE });
  } catch (err) {
    console.error("[no-zone] assign:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
