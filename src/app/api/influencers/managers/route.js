import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { userHoldsPageKey } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { listInfluencerManagers, saveInfluencerManager, removeInfluencerManager, ensureInfluencerManagers } from "@/lib/influencerManagers";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

// INFLUENCER MANAGERS (Influencer Dashboard → "Create Influencer Manager"). An existing user is made an Influencer Manager and
// given whole Vidhan Sabhas; every influencer in those assemblies belongs to them. Managed by Admins who hold the Influencers
// page (server-checked here — the button is hidden for everyone else).
async function guard() {
  const session = await getServerSession(authOptions);
  if (!session) return { error: NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE }) };
  if (!isAdmin(session) || !(await userHoldsPageKey(session, "influencers"))) {
    return { error: NextResponse.json({ message: "Only an Admin can manage Influencer Managers." }, { status: 403, headers: NO_STORE }) };
  }
  await ensureInfluencerManagers();
  return { session };
}

// GET → { managers, users (active, pickable), assemblies (every master assembly + its current manager) }
export async function GET() {
  const { error } = await guard();
  if (error) return error;
  try {
    const managers = await listInfluencerManagers();
    // Pickable users + the name / mobile of their linked Contact (when any), so the picker can be searched by person name too.
    const users = await query(
      `SELECT u.id, u.username, u.role, u.photo_url, c.person_name, c.phone_number
         FROM users u LEFT JOIN contacts c ON c.id = u.contact_id
        WHERE (u.is_active IS NULL OR u.is_active = 1)
        ORDER BY u.username`
    ).catch(() => query(`SELECT id, username, role FROM users WHERE (is_active IS NULL OR is_active = 1) ORDER BY username`));
    const assemblies = await query(
      `SELECT a.id, a.name, d.name AS district, ima.user_id AS manager_id, u.username AS manager,
              (SELECT COUNT(*) FROM influencers i WHERE i.assembly_id = a.id) AS influencers
         FROM locations a
         LEFT JOIN locations d ON d.id = a.parent_id AND d.type = 'district'
         LEFT JOIN influencer_manager_assemblies ima ON ima.assembly_id = a.id
         LEFT JOIN users u ON u.id = ima.user_id
        WHERE a.type = 'assembly'
        ORDER BY a.name`
    );
    return NextResponse.json({
      managers,
      users: users.map((u) => ({ id: Number(u.id), username: u.username, role: u.role, photo_url: u.photo_url || null, name: u.person_name || null, phone: u.phone_number || null })),
      assemblies: assemblies.map((a) => ({ id: Number(a.id), name: a.name, district: a.district || null, manager_id: a.manager_id != null ? Number(a.manager_id) : null, manager: a.manager || null, influencers: Number(a.influencers) || 0 })),
    }, { headers: NO_STORE });
  } catch (e) {
    console.error("[influencer managers] GET:", e?.message || e);
    return NextResponse.json({ message: "Could not load Influencer Managers." }, { status: 500, headers: NO_STORE });
  }
}

// POST { user_id, assembly_ids: [] } → create the manager or replace their allocated assemblies.
export async function POST(req) {
  const { session, error } = await guard();
  if (error) return error;
  try {
    const body = await req.json().catch(() => ({}));
    const userId = Number(body?.user_id);
    if (!Number.isInteger(userId) || userId <= 0) return NextResponse.json({ message: "Choose the user to make Influencer Manager." }, { status: 400, headers: NO_STORE });
    const ids = Array.isArray(body?.assembly_ids) ? body.assembly_ids : [];
    const r = await saveInfluencerManager(userId, ids, session.user.id);
    if (r.error) return NextResponse.json({ message: r.error }, { status: r.status || 400, headers: NO_STORE });
    await logAudit(session, { action: "influencer_manager.save", entityType: "users", entityId: userId, details: { assemblies: r.assemblies, moved: r.moved } }).catch(() => {});
    const n = r.assemblies.length;
    let message = `${r.username} is an Influencer Manager for ${n} Vidhan Sabha${n === 1 ? "" : "s"}.`;
    if (r.moved.length) message += ` ${r.moved.length} moved from another manager.`;
    return NextResponse.json({ message, managers: await listInfluencerManagers() }, { headers: NO_STORE });
  } catch (e) {
    console.error("[influencer managers] POST:", e?.message || e);
    return NextResponse.json({ message: "Could not save the Influencer Manager." }, { status: 500, headers: NO_STORE });
  }
}

// DELETE ?user_id= → remove the manager; their assemblies become unallocated (influencers untouched).
export async function DELETE(req) {
  const { session, error } = await guard();
  if (error) return error;
  try {
    const userId = Number(new URL(req.url).searchParams.get("user_id"));
    if (!Number.isInteger(userId) || userId <= 0) return NextResponse.json({ message: "Invalid user." }, { status: 400, headers: NO_STORE });
    const r = await removeInfluencerManager(userId);
    if (r.error) return NextResponse.json({ message: r.error }, { status: r.status || 400, headers: NO_STORE });
    await logAudit(session, { action: "influencer_manager.remove", entityType: "users", entityId: userId, details: { released: r.released } }).catch(() => {});
    return NextResponse.json({ message: "Influencer Manager removed. Their Vidhan Sabhas are now unallocated.", managers: await listInfluencerManagers() }, { headers: NO_STORE });
  } catch (e) {
    console.error("[influencer managers] DELETE:", e?.message || e);
    return NextResponse.json({ message: "Could not remove the Influencer Manager." }, { status: 500, headers: NO_STORE });
  }
}
