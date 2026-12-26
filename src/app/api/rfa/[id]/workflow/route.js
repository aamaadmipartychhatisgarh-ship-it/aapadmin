import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { ensureRfaSchema, rfaAccess, rfaReviewVisible } from "@/lib/rfa";
import { rfaWorkflowAction, rfaWorkflowHistory, RFA_WORKFLOW_ACTIONS } from "@/lib/announcementPending";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

// Who may act: exactly who may review RfA (the PATCH verdict route's guard) — Super Admin / Supervisor-2 on every record,
// a Zone Caller (Zone Contact) only on records of their own Zone(s). Anyone else → 403; a record outside the Zone → 404.
async function guard(params) {
  const session = await getServerSession(authOptions);
  if (!session) return { res: NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE }) };
  const access = await rfaAccess(session);
  if (!access) return { res: NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE }) };
  await ensureRfaSchema();
  const { id } = await params;
  const rid = Number(id);
  if (!Number.isInteger(rid) || rid <= 0) return { res: NextResponse.json({ message: "Invalid RfA record." }, { status: 400, headers: NO_STORE }) };
  if (!(await rfaReviewVisible(rid, access))) return { res: NextResponse.json({ message: "RfA record not found." }, { status: 404, headers: NO_STORE }) };
  return { session, rid };
}

// GET /api/rfa/[id]/workflow — the record's workflow history (newest first).
export async function GET(_req, { params }) {
  try {
    const g = await guard(params);
    if (g.res) return g.res;
    return NextResponse.json({ history: await rfaWorkflowHistory(g.rid) }, { headers: NO_STORE });
  } catch (err) {
    console.error("[rfa-workflow] history:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

// POST /api/rfa/[id]/workflow { action } — one status change:
//   announced             RfA Review List (Correct, active) → Announced
//   convert_contact       Announced: update the linked Contact List record (idempotent — "already converted")
//   pending               Announced → Pending
//   convert_announcement  Pending → Announced
// Any other from → to is refused with 409. Every change is written to rfa_workflow_history and the audit log.
export async function POST(req, { params }) {
  try {
    const g = await guard(params);
    if (g.res) return g.res;
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");
    if (!RFA_WORKFLOW_ACTIONS[action]) return NextResponse.json({ message: "Unknown action." }, { status: 400, headers: NO_STORE });
    const u = g.session.user || {};
    const out = await rfaWorkflowAction(action, g.rid, { userId: u.id || null, userName: u.name || u.username || null });
    if (out.status === 200 && !out.body.already) {
      logAudit(g.session, { action: `rfa_workflow.${action}`, entityType: "rfa_review", entityId: String(g.rid), details: out.body.message });
    }
    return NextResponse.json(out.body, { status: out.status, headers: NO_STORE });
  } catch (err) {
    console.error("[rfa-workflow] action:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
