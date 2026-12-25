import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isSuperAdmin } from "@/lib/permissions";
import { logAudit } from "@/lib/audit";
import { remapContacts } from "@/lib/politicalHierarchy";

const NO_STORE = { "Cache-Control": "no-store" };

// GET  — how many contacts would move to their Assembly's new District / Zone.
// POST — do it (Super Admin, explicit). Previous values are kept in contact_location_backup.
async function guard() {
  const session = await getServerSession(authOptions);
  if (!session) return [null, NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE })];
  if (!isSuperAdmin(session)) return [null, NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE })];
  return [session, null];
}
export async function GET() {
  const [, deny] = await guard(); if (deny) return deny;
  try { return NextResponse.json(await remapContacts(), { headers: NO_STORE }); }
  catch (e) { console.error("[remap-contacts]", e?.message || e); return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE }); }
}
export async function POST() {
  const [session, deny] = await guard(); if (deny) return deny;
  try {
    const r = await remapContacts({ apply: true, userId: session.user.id });
    logAudit(session, { action: "contact_location_remap", entityType: "contact", entityId: "bulk", details: r });
    return NextResponse.json(r, { headers: NO_STORE });
  } catch (e) { console.error("[remap-contacts]", e?.message || e); return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE }); }
}
