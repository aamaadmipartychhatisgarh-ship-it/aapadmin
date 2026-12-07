import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { normalizeRole, ROLES } from "@/lib/permissions";
import { callerZoneAccess } from "@/lib/callerZoneScope";
import { removeTemporaryAssignments } from "@/lib/contactAssign";

const NO_STORE = { "Cache-Control": "no-store" };

// POST /api/zone-contacts/remove-temporary { contact_ids: [..] }
// A PERMANENT Caller takes contacts of their own Zone back from a Temporary Caller: they return to the Zone at once (Enabled again).
// The Zone is re-read from the database; only contacts in it that are held by a Temporary Caller are changed (lib/contactAssign).
export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    if (normalizeRole(session.user.role) !== ROLES.CALLER) return NextResponse.json({ message: "Only a Permanent Caller can do this here (Admins use Contacts)." }, { status: 403, headers: NO_STORE });
    const access = await callerZoneAccess(session);   // null for a Temporary Caller
    if (!access) return NextResponse.json({ message: "You do not have access to Zone Contacts." }, { status: 403, headers: NO_STORE });
    const body = await req.json().catch(() => ({}));
    if (!Array.isArray(body.contact_ids) || body.contact_ids.some((x) => !Number.isInteger(Number(x)) || Number(x) <= 0)) {
      return NextResponse.json({ message: "Invalid selection." }, { status: 400, headers: NO_STORE });
    }
    const { status, ...rest } = await removeTemporaryAssignments(session, access.zoneId, body.contact_ids);
    return NextResponse.json(rest, { status, headers: NO_STORE });
  } catch (err) {
    console.error("zone remove-temporary error:", err);
    return NextResponse.json({ message: "Could not remove the assignment. Nothing was changed." }, { status: 500, headers: NO_STORE });
  }
}
