import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { query } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { ensureRfaSchema, rfaAccess, rfaReviewVisible as reviewVisible, alreadyEnteredMap } from "@/lib/rfa";
import { recordRfaHistory } from "@/lib/announcementPending";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

// PATCH /api/rfa/[id] { status: "Correct" | "Incorrect", remark } — the verdict (Super Admin
// or Supervisor-2) on a Pending review. Correct keeps the Contact's active slot (no new
// submission); Incorrect REQUIRES a non-empty remark/reason (400 otherwise, nothing
// saved) and releases the slot so the Contact can be submitted again. The UPDATE
// only matches a still-Pending row, so a repeated verdict changes nothing and never
// creates another record.
export async function PATCH(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const access = await rfaAccess(session);
    if (!access) return NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE });
    await ensureRfaSchema();
    const { id } = await params;
    const rid = parseInt(id, 10);
    // A Zone Caller may review only the contacts of their own Zone (checked here, not just hidden in the UI).
    if (!(await reviewVisible(rid, access))) return NextResponse.json({ message: "This review is not in your Zone." }, { status: 404, headers: NO_STORE });
    const body = await req.json().catch(() => ({}));
    // RE-CORRECT { action: "recorrect" } — an INCORRECT review is changed to CORRECT (the same record; no new submission).
    // It takes the contact's active slot again, so it fails cleanly (409) if the contact already has another Pending /
    // Correct review. The earlier Incorrect reason is kept in the History and the audit log.
    if (body?.action === "recorrect") {
      if (!Number.isInteger(rid) || rid <= 0) return NextResponse.json({ message: "Invalid request." }, { status: 400, headers: NO_STORE });
      const [cur] = await query("SELECT id, contact_id, status, review_remark, removed_at FROM contact_rfa_reviews WHERE id = ?", [rid]);
      if (!cur || cur.removed_at) return NextResponse.json({ message: "Review not found." }, { status: 404, headers: NO_STORE });
      if (cur.status !== "Incorrect") return NextResponse.json({ message: `Only an Incorrect record can be Re-Corrected (this one is ${cur.status}).` }, { status: 409, headers: NO_STORE });
      const who = String(session.user.name || session.user.username || "").slice(0, 150) || null;
      const note = String(body?.remark ?? "").trim().slice(0, 1000) || null;
      let res;
      try {
        res = await query(
          `UPDATE contact_rfa_reviews
              SET status = 'Correct', active_contact_id = contact_id,
                  reviewed_by_user_id = ?, reviewed_by_name = ?, reviewed_at = NOW(), review_remark = ?
            WHERE id = ? AND status = 'Incorrect' AND removed_at IS NULL`,
          [session.user.id, who, note, rid]
        );
      } catch (e) {
        if (e?.code === "ER_DUP_ENTRY") {
          const [other] = await query("SELECT id, status FROM contact_rfa_reviews WHERE active_contact_id = ?", [cur.contact_id]);
          return NextResponse.json({ message: `This contact already has another active RfA record (${other?.status || "active"}${other?.id ? `, #${other.id}` : ""}), so this one cannot be made Correct.` }, { status: 409, headers: NO_STORE });
        }
        throw e;
      }
      if (!res.affectedRows) return NextResponse.json({ message: "This record is no longer Incorrect." }, { status: 409, headers: NO_STORE });
      await recordRfaHistory({ rfaReviewId: rid, contactId: cur.contact_id, action: "recorrect", fromState: "incorrect", toState: "correct",
        userId: session.user.id, userName: who, note: cur.review_remark ? `Earlier Incorrect reason: ${cur.review_remark}` : null });
      logAudit(session, { action: "rfa_recorrect", entityType: "contact", entityId: String(cur.contact_id), details: { review_id: rid, previous_reason: cur.review_remark || null, remark: note } });
      const [row] = await query("SELECT * FROM contact_rfa_reviews WHERE id = ?", [rid]);
      return NextResponse.json({ review: row, message: "Re-Corrected: the record is now Correct." }, { headers: NO_STORE });
    }
    const status = body?.status;
    if (!Number.isInteger(rid) || rid <= 0 || !["Correct", "Incorrect"].includes(status)) return NextResponse.json({ message: "Invalid request." }, { status: 400, headers: NO_STORE });
    const remark = String(body?.remark ?? "").trim().slice(0, 1000) || null;
    if (status === "Incorrect" && !remark) return NextResponse.json({ message: "A reason is required to mark this contact Incorrect." }, { status: 400, headers: NO_STORE });
    const res = await query(
      `UPDATE contact_rfa_reviews
          SET status = ?, active_contact_id = ${status === "Incorrect" ? "NULL" : "active_contact_id"},
              reviewed_by_user_id = ?, reviewed_by_name = ?, reviewed_at = NOW(), review_remark = ?
        WHERE id = ? AND status = 'Pending' AND removed_at IS NULL`,
      [status, session.user.id, String(session.user.name || session.user.username || "").slice(0, 150) || null, remark, rid]
    );
    if (!res.affectedRows) return NextResponse.json({ message: "This review is not pending (already decided or not found)." }, { status: 409, headers: NO_STORE });
    const [row] = await query("SELECT * FROM contact_rfa_reviews WHERE id = ?", [rid]);
    logAudit(session, { action: `rfa_${status.toLowerCase()}`, entityType: "contact", entityId: String(row.contact_id), details: `RfA review #${rid} ${status}` });
    return NextResponse.json({ review: row }, { headers: NO_STORE });
  } catch (err) {
    console.error("[rfa] decide:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

// DELETE /api/rfa/[id] — REMOVE an "Already Entered" entry from the RfA Review / Correct list. Only the review row is marked
// removed (kept, audited); the Contact List record(s) are never deleted, edited or overwritten. Allowed only while the
// contact really matches another Contact List record on all seven fields.
export async function DELETE(_req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const access = await rfaAccess(session);
    if (!access) return NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE });
    await ensureRfaSchema();
    const { id } = await params;
    const rid = parseInt(id, 10);
    if (!(await reviewVisible(rid, access))) return NextResponse.json({ message: "Review not found." }, { status: 404, headers: NO_STORE });
    const [row] = await query("SELECT id, contact_id, status, removed_at FROM contact_rfa_reviews WHERE id = ?", [rid]);
    if (!row || row.removed_at) return NextResponse.json({ message: "This entry was already removed." }, { status: 409, headers: NO_STORE });
    const match = (await alreadyEnteredMap([row.contact_id])).get(Number(row.contact_id));
    if (!match) return NextResponse.json({ message: "Only an entry marked Already Entered can be removed." }, { status: 409, headers: NO_STORE });
    const res = await query(
      `UPDATE contact_rfa_reviews SET removed_at = NOW(), removed_by_user_id = ?, removed_by_name = ?, removed_match_contact_id = ?, active_contact_id = NULL
        WHERE id = ? AND removed_at IS NULL`,
      [session.user.id, String(session.user.name || session.user.username || "").slice(0, 150) || null, match, rid]
    );
    if (!res.affectedRows) return NextResponse.json({ message: "This entry was already removed." }, { status: 409, headers: NO_STORE });
    logAudit(session, { action: "rfa_remove_already_entered", entityType: "contact", entityId: String(row.contact_id), details: { review_id: rid, status: row.status, matches_contact_id: match } });
    return NextResponse.json({ ok: true, removed: rid, matches_contact_id: match }, { headers: NO_STORE });
  } catch (err) {
    console.error("[rfa] remove:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

// POST /api/rfa/[id] { action: "remove_from_list" | "restore_to_list" } — Action → Remove in the RfA Review list.
// Hides the record from the RfA Review list ONLY (list_removed_at). Nothing is deleted: the review row, its status and
// remark, the contact, its RfA / announcement status, Announcement Pending and Announcement Register are unchanged.
// Same access as the list (Super Admin, Supervisor-2, a Zone Caller for their own Zone).
export async function POST(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const access = await rfaAccess(session);
    if (!access) return NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE });
    await ensureRfaSchema();
    const { id } = await params;
    const rid = parseInt(id, 10);
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "");
    if (!Number.isInteger(rid) || rid <= 0 || !["remove_from_list", "restore_to_list"].includes(action)) return NextResponse.json({ message: "Invalid request." }, { status: 400, headers: NO_STORE });
    if (!(await reviewVisible(rid, access))) return NextResponse.json({ message: "Review not found." }, { status: 404, headers: NO_STORE });
    const [row] = await query("SELECT r.id, r.contact_id, r.status, r.list_removed_at, c.person_name FROM contact_rfa_reviews r LEFT JOIN contacts c ON c.id = r.contact_id WHERE r.id = ?", [rid]);
    if (!row) return NextResponse.json({ message: "Review not found." }, { status: 404, headers: NO_STORE });
    const who = String(session.user.name || session.user.username || "").slice(0, 150) || null;
    const remove = action === "remove_from_list";
    const res = remove
      ? await query("UPDATE contact_rfa_reviews SET list_removed_at = NOW(), list_removed_by_user_id = ?, list_removed_by_name = ? WHERE id = ? AND list_removed_at IS NULL", [session.user.id, who, rid])
      : await query("UPDATE contact_rfa_reviews SET list_removed_at = NULL, list_removed_by_user_id = NULL, list_removed_by_name = NULL WHERE id = ? AND list_removed_at IS NOT NULL", [rid]);
    if (!res.affectedRows) return NextResponse.json({ message: remove ? "This record was already removed from the RfA list." : "This record is already on the RfA list." }, { status: 409, headers: NO_STORE });
    logAudit(session, { action: remove ? "rfa_list_remove" : "rfa_list_restore", entityType: "contact", entityId: String(row.contact_id), details: { review_id: rid, status: row.status } });
    const name = row.person_name || "The record";
    return NextResponse.json({ ok: true, id: rid, removed: remove,
      message: remove ? `${name} was removed from the RfA list. The contact and every other list are unchanged.` : `${name} is back on the RfA list.` }, { headers: NO_STORE });
  } catch (err) {
    console.error("[rfa] list remove:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
