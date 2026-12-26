import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { userHoldsPageKey } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { districtZoneSql } from "@/lib/politicalHierarchy";
import { logAudit } from "@/lib/audit";
import {
  listInfluencerManagers, saveInfluencerManager, removeInfluencerManager, ensureInfluencerManagers,
  searchManagerCandidates, MANAGER_DISPLAY_JOINS, MANAGER_DISPLAY_COLS,
} from "@/lib/influencerManagers";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

// INFLUENCER MANAGERS (Influencer Dashboard → "Create Influencer Manager"). An existing person — a login user or any contact —
// is made an Influencer Manager and given whole Vidhan Sabhas; every influencer in those assemblies belongs to them. Managed by
// Admins who hold the Influencers page (server-checked here — the button is hidden for everyone else).
async function guard() {
  const session = await getServerSession(authOptions);
  if (!session) return { error: NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE }) };
  if (!(await userHoldsPageKey(session, "influencers"))) {
    return { error: NextResponse.json({ message: "Only a user with the Influencers page can manage Influencer Managers." }, { status: 403, headers: NO_STORE }) };
  }
  await ensureInfluencerManagers();
  return { session };
}

// GET            → { managers, assemblies (every master assembly + its current manager) }
// GET ?q=text    → { people } — users, contacts and influencers matching the text (name, mobile, username, role), for the picker
export async function GET(req) {
  const { error } = await guard();
  if (error) return error;
  try {
    const sp = new URL(req.url).searchParams;
    const q = sp.get("q");
    // ?q=text[&assembly_id=] — people (users, contacts, influencers); with only assembly_id, that Vidhan Sabha's influencers.
    if (q != null) return NextResponse.json({ people: await searchManagerCandidates(q, 30, { assemblyId: sp.get("assembly_id") }) }, { headers: NO_STORE });
    const managers = await listInfluencerManagers();
    const assemblies = await query(
      `SELECT a.id, a.name, d.name AS district, (SELECT z.name FROM locations z WHERE z.id = ${districtZoneSql("d.id")}) AS zone, ima.manager_id, ${MANAGER_DISPLAY_COLS},
              (SELECT COUNT(*) FROM influencers i WHERE i.assembly_id = a.id) AS influencers
         FROM locations a
         LEFT JOIN locations d ON d.id = a.parent_id AND d.type = 'district'
         LEFT JOIN influencer_manager_assemblies ima ON ima.assembly_id = a.id
         LEFT JOIN influencer_managers m ON m.id = ima.manager_id
         ${MANAGER_DISPLAY_JOINS}
        WHERE a.type = 'assembly'
        ORDER BY a.name`
    );
    return NextResponse.json({
      managers,
      assemblies: assemblies.map((a) => ({
        id: Number(a.id), name: a.name, zone: a.zone || null, district: a.district || null,
        manager_id: a.manager_id != null ? Number(a.manager_id) : null, manager: a.manager_id != null ? (a.manager_name || "Manager") : null, manager_photo: a.manager_id != null ? (a.manager_photo || null) : null,
        influencers: Number(a.influencers) || 0,
      })),
    }, { headers: NO_STORE });
  } catch (e) {
    console.error("[influencer managers] GET:", e?.message || e);
    return NextResponse.json({ message: "Could not load Influencer Managers." }, { status: 500, headers: NO_STORE });
  }
}

// POST { manager_id } | { user_id } | { contact_id } | { influencer_id }, assembly_ids: [] → create the manager or replace their assemblies.
export async function POST(req) {
  const { session, error } = await guard();
  if (error) return error;
  try {
    const body = await req.json().catch(() => ({}));
    const who = { managerId: Number(body?.manager_id) || null, userId: Number(body?.user_id) || null, contactId: Number(body?.contact_id) || null, influencerId: Number(body?.influencer_id) || null };
    if (!who.managerId && !who.userId && !who.contactId && !who.influencerId) return NextResponse.json({ message: "Choose the person to make Influencer Manager." }, { status: 400, headers: NO_STORE });
    const ids = Array.isArray(body?.assembly_ids) ? body.assembly_ids : [];
    const r = await saveInfluencerManager(who, ids, session.user.id);
    if (r.error) return NextResponse.json({ message: r.error }, { status: r.status || 400, headers: NO_STORE });
    await logAudit(session, { action: "influencer_manager.save", entityType: "influencer_managers", entityId: r.manager_id, details: { ...who, assemblies: r.assemblies, moved: r.moved } }).catch(() => {});
    const n = r.assemblies.length;
    let message = `${r.name} is an Influencer Manager for ${n} Vidhan Sabha${n === 1 ? "" : "s"}.`;
    if (r.moved.length) message += ` ${r.moved.length} moved from another manager.`;
    if (!r.can_login) message += " (No app login found for this person — they are shown as the manager, but can open the app only once a login user is linked to their mobile / contact.)";
    return NextResponse.json({ message, managers: await listInfluencerManagers() }, { headers: NO_STORE });
  } catch (e) {
    console.error("[influencer managers] POST:", e?.message || e);
    return NextResponse.json({ message: "Could not save the Influencer Manager." }, { status: 500, headers: NO_STORE });
  }
}

// DELETE ?id= → remove the manager; their assemblies become unallocated (influencers untouched).
export async function DELETE(req) {
  const { session, error } = await guard();
  if (error) return error;
  try {
    const id = Number(new URL(req.url).searchParams.get("id"));
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ message: "Invalid manager." }, { status: 400, headers: NO_STORE });
    const r = await removeInfluencerManager(id);
    if (r.error) return NextResponse.json({ message: r.error }, { status: r.status || 400, headers: NO_STORE });
    await logAudit(session, { action: "influencer_manager.remove", entityType: "influencer_managers", entityId: id, details: { released: r.released } }).catch(() => {});
    return NextResponse.json({ message: "Influencer Manager removed. Their Vidhan Sabhas are now unallocated.", managers: await listInfluencerManagers() }, { headers: NO_STORE });
  } catch (e) {
    console.error("[influencer managers] DELETE:", e?.message || e);
    return NextResponse.json({ message: "Could not remove the Influencer Manager." }, { status: 500, headers: NO_STORE });
  }
}
