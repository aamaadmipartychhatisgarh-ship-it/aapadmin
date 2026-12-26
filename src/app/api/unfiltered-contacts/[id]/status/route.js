import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { logAudit } from "@/lib/audit";
import { query } from "@/lib/db";
import { districtZoneSql } from "@/lib/politicalHierarchy";
import { ensureUnfilteredCallLogSchema, logUnfilteredCall } from "@/lib/unfilteredContacts";

const NO_STORE = { "Cache-Control": "no-store" };
async function allowed(session) {
  return pageAllowed(session, "unfiltered_contacts", session && isAdmin(session));
}

// GET /api/unfiltered-contacts/[id]/status — one Unfiltered record's details + its full call history (Admin / Super Admin,
// any record, assigned or not).
export async function GET(_req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await allowed(session))) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const { id } = await params;
    if (!/^\d+$/.test(String(id))) return NextResponse.json({ message: "Invalid record." }, { status: 400, headers: NO_STORE });
    await ensureUnfilteredCallLogSchema();
    const [rec] = await query(
      `SELECT u.id, u.person_name, u.phone_number, u.phone_key, u.address, u.designation, u.created_at,
              (SELECT lz.name FROM locations lz WHERE lz.id = COALESCE(u.zone_id, ${districtZoneSql("u.district_id")})) AS zone,
              COALESCE(ld.name, u.district_name) AS district, COALESCE(la.name, u.assembly_name) AS assembly,
              b.file_name, au.username AS assigned_to, u.assigned_to_user_id, u.assigned_at, u.completed_at, u.call_status_id, u.call_status_name,
              u.call_sentiment, u.wrong_number_reason, u.follow_up_date, u.follow_up_time, u.call_notes
         FROM unfiltered_contacts u
         LEFT JOIN users au ON au.id = u.assigned_to_user_id
         LEFT JOIN locations ld ON ld.id = u.district_id
         LEFT JOIN locations la ON la.id = u.assembly_id
         LEFT JOIN unfiltered_import_batches b ON b.id = u.import_batch_id
        WHERE u.id = ?`, [Number(id)]);
    if (!rec) return NextResponse.json({ message: "This record no longer exists." }, { status: 404, headers: NO_STORE });
    const history = await query(
      `SELECT l.id, l.status_name, l.sentiment, l.wrong_number_reason, l.follow_up_date, l.follow_up_time, l.remarks, l.created_at,
              us.username AS agent_name, lb.username AS logged_by_name
         FROM unfiltered_call_logs l LEFT JOIN users us ON us.id = l.caller_id LEFT JOIN users lb ON lb.id = l.logged_by
        WHERE l.unfiltered_contact_id = ? ORDER BY l.id DESC LIMIT 100`, [Number(id)]);
    return NextResponse.json({ record: rec, history }, { headers: NO_STORE });
  } catch (err) {
    console.error("unfiltered record GET error:", err);
    return NextResponse.json({ message: "Could not load the record." }, { status: 500, headers: NO_STORE });
  }
}

// PUT /api/unfiltered-contacts/[id]/status { status_id, sentiment?, wrong_number_reason?, remarks?, follow_up_date?, follow_up_time? }
// Change the Call Status of ANY Unfiltered record (assigned or not, pending or completed) — the same statuses, Phone Picked
// options, Wrong Number reasons and follow-up rules as the caller's form. Saved on the record and added to its call history.
export async function PUT(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await allowed(session))) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const { id } = await params;
    if (!/^\d+$/.test(String(id))) return NextResponse.json({ message: "Invalid record." }, { status: 400, headers: NO_STORE });
    const b = await req.json().catch(() => ({}));
    const me = Number(session.user.id);
    const r = await logUnfilteredCall({
      id: Number(id), callerId: me, loggedBy: me, asAdmin: true, statusId: b.status_id, remarks: b.remarks,
      sentiment: b.sentiment, wrongReason: b.wrong_number_reason, followUpDate: b.follow_up_date, followUpTime: b.follow_up_time,
    });
    const { status, ...rest } = r;
    if (status === 200) {
      logAudit(session, { action: "unfiltered.status_changed_by_admin", entityType: "unfiltered_contact", entityId: String(id),
        details: { status_id: b.status_id, sentiment: b.sentiment || null } }).catch(() => {});
    }
    return NextResponse.json(rest, { status, headers: NO_STORE });
  } catch (err) {
    console.error("unfiltered status change error:", err);
    return NextResponse.json({ message: "Could not change the call status. Nothing was changed." }, { status: 500, headers: NO_STORE });
  }
}
