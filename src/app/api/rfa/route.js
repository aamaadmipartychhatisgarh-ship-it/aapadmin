import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { canReviewRfa, normalizeRole, ROLES } from "@/lib/permissions";
import { query } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { notPendingClause, hasContactRemarksColumn } from "@/lib/contactExtras";
import { supervisorScopeFilter } from "@/lib/supervisorScope";
import { ensureRfaSchema, rfaAccess, rfaScope, rfaListFilters, alreadyEnteredMap } from "@/lib/rfa";
import { ensureProfileExtraColumns } from "@/lib/contactProfileExtras";
import { callerZoneAccess, contactInZone } from "@/lib/callerZoneScope";
import { renderRfaPdfHindi } from "@/lib/rfaPdf";
import { zoneNameSql } from "@/lib/assignmentRules";
import { ensureQualificationColumns } from "@/lib/contactQualification";
import { ensureVehicleColumn } from "@/lib/contactVehicle";
import { ensureContactDesignationsSchema } from "@/lib/contactDesignations";
import { activeDesignationSql } from "@/lib/designationRetired";
import { ensureDesignationLevelColumn } from "@/lib/designationLevels";
import { ensureAnnouncementPendingTable } from "@/lib/announcementPending";
import { qualificationLabel } from "@/lib/qualificationOptions";
import { vehicleLabel } from "@/lib/vehicleOptions";
import ExcelJS from "exceljs";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

// GET /api/rfa — the RfA Review List (Super Admin and Supervisor-2, same data; a Zone Caller: their own Zone(s)), newest first,
// + per-section counts. Read-only.
//   status   Pending | Correct | Incorrect       the review verdict tabs (Correct = not yet moved on in the workflow)
//            Announced | AnnPending             the workflow sections (announcement_pending_done state announced / pending)
//   start_date, end_date, zone_id, district_id, assembly_id, block_id (ward_id), designation_id, q — see rfaListFilters
//            (lib/rfa). They apply to the list, to EVERY count and to the exports alike. A bad value → 400.
//   format   xlsx | pdf → download exactly the filtered rows of the tab.
const RFA_SECTIONS = ["Pending", "Correct", "Incorrect", "Announced", "AnnPending"];
const SECTION_SQL = {
  Pending: "r.status = 'Pending'",
  Incorrect: "r.status = 'Incorrect'",
  Correct: "r.status = 'Correct' AND (d.state IS NULL OR d.state = 'deleted')",
  Announced: "r.status = 'Correct' AND d.state = 'announced'",
  AnnPending: "r.status = 'Correct' AND d.state = 'pending'",
};
export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    // Super Admin / Supervisor-2: every review. A Permanent Caller (Zone Contact): only reviews of contacts in their own Zone(s).
    const access = await rfaAccess(session);
    if (!access) return NextResponse.json({ message: "Forbidden" }, { status: 403, headers: NO_STORE });
    const scope = rfaScope(access, "c");
    await ensureRfaSchema();
    await ensureAnnouncementPendingTable();
    await ensureProfileExtraColumns();
    await ensureContactDesignationsSchema();
    // Qualification / Vehicle are lazily-added Contact columns — make sure they exist.
    await ensureQualificationColumns().catch(() => {});
    await ensureVehicleColumn().catch(() => {});
    await ensureDesignationLevelColumn(query);
    const sp = new URL(req.url).searchParams;
    const status = sp.get("status") || "";
    const f = await rfaListFilters(sp, "c");
    if (f.error) return NextResponse.json({ message: f.error }, { status: 400, headers: NO_STORE });
    const section = SECTION_SQL[status] ? ` AND ${SECTION_SQL[status]}` : "";
    const FROM = `FROM contact_rfa_reviews r
         LEFT JOIN contacts c ON c.id = r.contact_id
         LEFT JOIN announcement_pending_done d ON d.rfa_review_id = r.id`;
    // Removed ("Already Entered") entries, and records removed from this list with Action → Remove, are no longer listed.
    const base = `WHERE r.removed_at IS NULL AND r.list_removed_at IS NULL${scope.where}${f.where}`;
    const baseParams = [...scope.params, ...f.params];
    const rows = await query(
      // Everything about the Contact is read LIVE from the linked contacts row (never
      // copied onto the review), with the same geography derivation as the Contact
      // List (Zone = own Zone, else from its District / Assembly / Block). Remarks = the contact's saved Remarks / Notes (Add Contact).
      `SELECT r.*, c.person_name, c.phone_number, c.address, c.photo_url, c.permanent_caller_remark, c.age, c.occupation, c.private_remark, c.business_remark,
              c.qualification, c.education_level, c.vehicle, ${(await hasContactRemarksColumn()) ? "c.remarks" : "NULL"} AS contact_remarks,
              la.name AS assembly_name, ld.name AS district_name, lw.name AS block_name,
              ${zoneNameSql("c")} AS zone_name,
              -- Same designation as the Contact List (own set, else the legacy single one) — retired (Lok Sabha-level etc.)
              -- designations are left out of the list (the contact keeps them on record).
              COALESCE(${ACTIVE_DESIGNATION_NAMES_SQL}, (SELECT d1.name FROM designations d1 WHERE d1.id = c.designation_id AND ${activeDesignationSql("d1")})) AS designation_name,
              d.state AS ann_state, d.done_at AS ann_done_at, d.doc_id AS ann_doc_id, d.ref_no AS ann_ref_no,
              c.announcement_status, c.announced_on,
              (c.announcement_status = 'Announced' AND c.rfa_review_id = r.id) AS converted
         ${FROM}
         LEFT JOIN locations la ON la.id = c.assembly_id
         LEFT JOIN locations ld ON ld.id = c.district_id
         LEFT JOIN locations lw ON lw.id = c.ward_id
         ${base}${section}
        ORDER BY r.id DESC LIMIT 1000`,
      baseParams
    );
    // Already Entered: the same person is already in the Contact List as another record (all seven fields equal).
    const dup = await alreadyEnteredMap(rows.map((r) => r.contact_id)).catch((e) => { console.error("[rfa] already entered:", e?.message || e); return new Map(); });
    for (const r of rows) {
      const m = dup.get(Number(r.contact_id)); r.already_entered = !!m; r.already_entered_contact_id = m || null; r.converted = !!Number(r.converted);
      r.workflow_state = r.status === "Correct" && r.active_contact_id ? (r.ann_state || "review") : null;
    }
    // ?format=xlsx | pdf — download exactly the rows listed (same tab, same filters), every field shown on the page.
    const format = sp.get("format");
    if (format === "xlsx" || format === "pdf") return exportRfa(rows, format, status, session, f.applied);
    // Counts of every tab, with the same filters (so the numbers always match what the tab lists).
    const [cnt] = await query(
      `SELECT ${RFA_SECTIONS.map((k) => `COALESCE(SUM(CASE WHEN ${SECTION_SQL[k]} THEN 1 ELSE 0 END), 0) AS \`${k}\``).join(", ")} ${FROM} ${base}`, baseParams);
    const counts = Object.fromEntries(RFA_SECTIONS.map((k) => [k, Number(cnt?.[k]) || 0]));
    return NextResponse.json({ reviews: rows, counts, total: rows.length, filters: Object.fromEntries(f.applied),
      scope: access.all ? "all" : "zone", scope_zone_ids: access.all ? null : (access.zoneIds || [access.zoneId]) }, { headers: NO_STORE });
  } catch (err) {
    console.error("[rfa] list:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

// The contact's designations (its own set) without the retired ones.
const ACTIVE_DESIGNATION_NAMES_SQL =
  `(SELECT GROUP_CONCAT(dd.name ORDER BY (dd.sort_order IS NULL), dd.sort_order, dd.name SEPARATOR ', ')
      FROM contact_designations cd JOIN designations dd ON dd.id = cd.designation_id
     WHERE cd.contact_id = c.id AND ${activeDesignationSql("dd")})`;

// POST /api/rfa { contact_id } — a Supervisor-2 submits a Contact for review.
// Backend rules (the UI button is only a convenience):
//   • role must be supervisor (anyone else → 403)
//   • the Contact must be live and inside the supervisor's own territory
//   • at most ONE active (Pending/Correct) review per Contact — enforced by the
//     UNIQUE active_contact_id key, so concurrent / repeated requests create one row
export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    // Supervisor-2 (their territory) or a Permanent Caller from Zone Contact (their Zone) — the same workflow.
    const role = normalizeRole(session.user?.role);
    const callerZone = role === ROLES.CALLER ? await callerZoneAccess(session) : null;
    if (role !== ROLES.SUPERVISOR && !callerZone?.zoneId) return NextResponse.json({ message: "Only a Supervisor-2 or a Zone Caller can submit a contact for RfA." }, { status: 403, headers: NO_STORE });
    const body = await req.json().catch(() => ({}));
    const contactId = parseInt(body?.contact_id, 10);
    if (!Number.isInteger(contactId) || contactId <= 0) return NextResponse.json({ message: "Invalid contact." }, { status: 400, headers: NO_STORE });
    await ensureRfaSchema();
    await ensureProfileExtraColumns();
    if (callerZone && !(await contactInZone(contactId, callerZone.zoneIds?.length ? callerZone.zoneIds : callerZone.zoneId))) return NextResponse.json({ message: "Contact not found in your Zone." }, { status: 404, headers: NO_STORE });

    const scope = callerZone ? { where: "", params: [] } : supervisorScopeFilter(session.user, "c");
    const notPending = await notPendingClause("c");
    const [contact] = await query(
      `SELECT c.id, c.person_name, c.phone_number, c.permanent_caller_remark FROM contacts c WHERE c.id = ? ${notPending} ${scope.where}`,
      [contactId, ...scope.params]
    );
    if (!contact) return NextResponse.json({ message: "Contact not found in your area." }, { status: 404, headers: NO_STORE });
    if (!String(contact.person_name || "").trim() || !String(contact.phone_number || "").trim()) {
      return NextResponse.json({ message: "The contact needs a name and phone number before it can be submitted." }, { status: 400, headers: NO_STORE });
    }
    try {
      const res = await query(
        `INSERT INTO contact_rfa_reviews (contact_id, submitted_by_user_id, submitted_by_name, status, active_contact_id, caller_remark, submitted_by_role)
         VALUES (?, ?, ?, 'Pending', ?, ?, ?)`,
        // The worker's Permanent Caller Remark travels with the submission automatically (no re-entry).
        [contactId, session.user.id, String(session.user.name || session.user.username || "").slice(0, 150) || null, contactId,
         contact.permanent_caller_remark || null, callerZone ? "caller" : "supervisor"]
      );
      logAudit(session, { action: "rfa_submit", entityType: "contact", entityId: String(contactId), details: `RfA review #${res.insertId} submitted for ${contact.person_name}` });
      return NextResponse.json({ review: { id: res.insertId, contact_id: contactId, status: "Pending" } }, { status: 201, headers: NO_STORE });
    } catch (e) {
      if (e?.code === "ER_DUP_ENTRY") {
        const [cur] = await query("SELECT id, status, list_removed_at FROM contact_rfa_reviews WHERE active_contact_id = ?", [contactId]);
        // The contact's active review was only removed from the RfA list — submitting again puts that same record back.
        if (cur?.list_removed_at) {
          await query("UPDATE contact_rfa_reviews SET list_removed_at = NULL, list_removed_by_user_id = NULL, list_removed_by_name = NULL WHERE id = ?", [cur.id]);
          logAudit(session, { action: "rfa_list_restore", entityType: "contact", entityId: String(contactId), details: { review_id: cur.id, status: cur.status, via: "resubmit" } });
          return NextResponse.json({ review: { id: cur.id, contact_id: contactId, status: cur.status }, restored: true,
            message: `This contact's RfA record (${cur.status}) had been removed from the RfA list — it is back on the list.` }, { headers: NO_STORE });
        }
        return NextResponse.json({ message: `This contact already has an RfA review (${cur?.status || "active"}).`, status: cur?.status || null }, { status: 409, headers: NO_STORE });
      }
      throw e;
    }
  } catch (err) {
    console.error("[rfa] submit:", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

const fmtDate = (v) => {
  if (!v) return "";
  const d = new Date(v);
  return isNaN(d.getTime()) ? "" : d.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
};
const EXPORT_COLS = [
  ["S.No", 7, (r, i) => i + 1],
  ["Name", 24, (r) => r.person_name || ""],
  ["Mobile Number", 15, (r) => r.phone_number || ""],
  ["Designation", 26, (r) => r.designation_name || ""],
  ["Zone", 16, (r) => r.zone_name || ""],
  ["District", 16, (r) => r.district_name || ""],
  ["Assembly", 18, (r) => r.assembly_name || ""],
  ["Address", 30, (r) => r.address || ""],
  ["Qualification", 18, (r) => { try { return qualificationLabel(r.qualification, r.education_level) || ""; } catch { return r.qualification || ""; } }],
  ["Vehicle", 13, (r) => vehicleLabel(r.vehicle) || ""],
  ["Remarks", 28, (r) => r.contact_remarks || ""],
  ["Permanent Caller Remark", 32, (r) => r.permanent_caller_remark || r.caller_remark || ""],
  ["Status", 11, (r) => r.status || ""],
  ["Announcement", 16, (r) => WF_LABEL[r.workflow_state] || ""],
  ["Converted to Contact", 12, (r) => (r.converted ? "Yes" : "")],
  ["Reason", 40, (r) => r.review_remark || ""],
  ["Submitted By", 18, (r) => r.submitted_by_name || ""],
  ["Submitted On", 17, (r) => fmtDate(r.submitted_at)],
  ["Reviewed By", 18, (r) => r.reviewed_by_name || ""],
  ["Reviewed On", 17, (r) => fmtDate(r.reviewed_at)],
];

const WF_LABEL = { review: "", announced: "Announced", pending: "Pending", deleted: "Deleted (Announcement Pending)" };

async function exportRfa(rows, format, status, session, applied = []) {
  const stamp = new Date().toISOString().slice(0, 10);
  const label = SECTION_SQL[status] ? status : "All";
  const name = `RfA_Review_${label}_${stamp}.${format}`;
  logAudit(session, { action: "rfa.export", entityType: "rfa", details: { format, status: label, rows: rows.length, filters: Object.fromEntries(applied) } });
  if (format === "xlsx") {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("RfA Review", { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = EXPORT_COLS.map(([header, width]) => ({ header, width }));
    const head = ws.getRow(1);
    head.font = { bold: true, color: { argb: "FFFFFFFF" } };
    head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF164FA3" } };
    rows.forEach((r, i) => {
      const row = ws.addRow(EXPORT_COLS.map(([, , get]) => get(r, i)));
      row.getCell(3).numFmt = "@";
      row.alignment = { vertical: "top", wrapText: true };
    });
    // The filters this export was made with (the rows above are exactly the filtered list).
    const fs = wb.addWorksheet("Filters");
    fs.columns = [{ header: "Filter", width: 18 }, { header: "Value", width: 40 }];
    fs.getRow(1).font = { bold: true };
    fs.addRow(["Tab", label === "AnnPending" ? "Pending (Announcement)" : label]);
    for (const [k, v] of applied) fs.addRow([k, v]);
    fs.addRow(["Rows", rows.length]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    return new NextResponse(buf, { status: 200, headers: { ...NO_STORE,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name}"` } });
  }
  // PDF in Hindi, fixed column widths with wrapping (no overlapping text) — see lib/rfaPdf.
  const buf = await renderRfaPdfHindi({ rows, label, fmtDate, generatedBy: session?.user?.name || session?.user?.username || "", filters: applied });
  return new NextResponse(buf, { status: 200, headers: { ...NO_STORE,
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="${name}"` } });
}
