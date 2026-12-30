import { ensureContactRemarksColumn } from "@/lib/contactExtras";
import { NextResponse } from "next/server";
import { ensureBusColumn, normalizeBus, busFilterSql } from "@/lib/contactBus";
import { postContactsAmong, ADMIN_POST_MESSAGE } from "@/lib/contactManagedBy";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isSupervisorRole, normalizeRole, ROLES } from "@/lib/permissions";
import { query, getPool } from "@/lib/db";
import { ensureQualificationColumns, normalizeQualification } from "@/lib/contactQualification";
import { ensureVehicleColumn, normalizeVehicle } from "@/lib/contactVehicle";
import { normalizeProfileExtras, saveProfileExtras } from "@/lib/contactProfileExtras";
import { logAudit } from "@/lib/audit";
import { snapshotContact, logContactChanges } from "@/lib/contactHistory";
import { emitLiveEvent, LIVE_EVENTS } from "@/lib/liveEvents";
import { supervisorScopeFilter, supervisorCallerScopeFilter } from "@/lib/supervisorScope";
import { phoneAlreadyRegistered, duplicatePhoneResponse } from "@/lib/contactDuplicate";
import { resolveContactCard } from "@/lib/contactCard";
import { syncContactDesignations, designationsForGeneralEdit } from "@/lib/contactDesignations";
import { syncContactWings } from "@/lib/contactWings";
import { prepareDesignationRows, applyRowWings } from "@/lib/contactDesignationRows";
import { checkDesignationLocation } from "@/lib/designationLocation";
import { photoForGeneralEdit } from "@/lib/contactPhotoUrl";
import { addressForGeneralEdit } from "@/lib/contactAddress";
import { dropUneditedAddressParts } from "@/lib/addressParts";
import { ensureHouseNoColumn } from "@/lib/contactHouseNo";
import { remarksForGeneralEdit } from "@/lib/contactRemarks";
import { ensurePhotoVerifiedColumn } from "@/lib/contactPhotoRecovery";
import { deleteLocalUpload } from "@/lib/uploadCleanup";

// Supervisor-scoped mirror of PUT /api/contacts/[id] — assign/reassign a
// contact and edit its details, but ONLY within the supervisor's own
// territory. The scope clause is baked directly into the UPDATE's WHERE, so
// an out-of-territory contact id (typed into the URL, replayed from
// DevTools, whatever) is atomically unreachable — not just hidden from the
// list UI. `is_completed` is deliberately NOT editable here: the
// Supervisor's granted capabilities are assign/reassign/remove-assignment
// and edit contact details, not marking calls done (that's a caller/admin
// action elsewhere).
let contactColumnsPromise;
async function getContactColumns() {
  if (!contactColumnsPromise) {
    contactColumnsPromise = query(
      `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contacts'`
    )
      .then((rows) => new Set(rows.map((r) => r.name)))
      .catch((err) => { contactColumnsPromise = undefined; throw err; });
  }
  return contactColumnsPromise;
}

// Deliberately excludes zone_id/district_id/assembly_id/ward_id/booth_id —
// the UPDATE's WHERE scopes on the contact's CURRENT geography, which can't
// stop a supervisor from moving a contact's geography OUT of their territory
// via the SET clause (WHERE is evaluated against the row before the update).
// Rather than add a second scope check against the requested new values,
// geography simply isn't editable here — a supervisor can relocate/reassign
// WHO owns a contact, not WHERE it lives.
const DETAIL_FIELDS = ["person_name", "phone_number", "pincode", "village", "house_no", "designation_id"];

export async function PUT(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSupervisorRole(session)) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    const data = await req.json();
    const historyBefore = await snapshotContact(id); // field-by-field change history (lib/contactHistory)

    // Multi-designation (PROMPT 5): sync the join table below; keep the legacy
    // primary column aligned to the first id.
    // Written only when the user actually changed the designation(s) — see designationsForGeneralEdit.
    // Combined Designation + Wing rows: changed rows are validated against Master Data and mapped onto
    // designation_ids / wings; an unedited (stale) copy or a conflicting change is ignored.
    const hadRows = "designation_rows" in data;
    const rowsRes = await prepareDesignationRows(data, { contactId: id, canClear: true });
    if (rowsRes.error) return NextResponse.json({ message: rowsRes.error }, { status: 400 });
    let designationIds = null, designationConflict = !!rowsRes.conflict;
    {
      const dres = await designationsForGeneralEdit(id, data, true);
      if (dres.error) return NextResponse.json({ message: dres.error }, { status: 400 });
      designationConflict = designationConflict || !!dres.conflict;
      if (dres.skip) { delete data.designation_ids; delete data.designation_id; }
      else if (dres.ids) { designationIds = dres.ids; data.designation_id = dres.ids[0] || null; }
    }
    // A newly given designation needs the location of its level (location itself is not editable here).
    if (designationIds !== null) {
      const [cur] = await query("SELECT zone_id, district_id, assembly_id, ward_id FROM contacts WHERE id = ?", [id]);
      const held = (await query("SELECT designation_id FROM contact_designations WHERE contact_id = ?", [id])).map((r) => r.designation_id);
      const needErr = cur ? await checkDesignationLocation(designationIds, cur, { current: held, previous: cur }) : null;
      if (needErr) return NextResponse.json({ message: `${needErr} Ask an admin to set it first.` }, { status: 400 });
    }

    // Editing may keep the contact's OWN mobile but must not collide with a
    // DIFFERENT contact's number — exceptId excludes this contact.
    if ("phone_number" in data && String(data.phone_number ?? "").trim()
        && await phoneAlreadyRegistered(data.phone_number, id)) {
      return duplicatePhoneResponse();
    }

    // The profile modal always sends the contact's CURRENT assigned_to_user_id,
    // even when the edit only touches another field (e.g. designation). Treat
    // the assignment as changed only when it actually differs — otherwise
    // re-validating an unchanged caller would 403 whenever the contact's existing
    // caller sits outside the supervisor's territory, silently blocking the whole
    // update (designation, name, everything) from saving.
    if ("assigned_to_user_id" in data) {
      const s0 = supervisorScopeFilter(session.user, "c");
      const [cur] = await query(`SELECT assigned_to_user_id FROM contacts c WHERE c.id = ? ${s0.where}`, [id, ...s0.params]);
      const current = cur?.assigned_to_user_id ?? null;
      const incoming = data.assigned_to_user_id || null;
      if (String(current ?? "") === String(incoming ?? "")) delete data.assigned_to_user_id;
    }
    // Supervisors (like Admins) assign / remove MEMBER contacts only — a post contact belongs to its Zone's Permanent Caller.
    if ("assigned_to_user_id" in data && (await postContactsAmong([Number(id)])).length) {
      return NextResponse.json({ message: ADMIN_POST_MESSAGE }, { status: 403 });
    }

    if ("assigned_to_user_id" in data && data.assigned_to_user_id) {
      const callerScope = supervisorCallerScopeFilter(session.user, "u");
      const rows = await query(
        `SELECT id, role FROM users u WHERE u.id = ? ${callerScope.where}`,
        [data.assigned_to_user_id, ...callerScope.params]
      );
      const target = rows[0];
      if (!target || normalizeRole(target.role) !== ROLES.CALLER) {
        return NextResponse.json({ message: "That caller is not in your territory." }, { status: 403 });
      }
    }

    // Qualification (validated + normalised: Illiterate clears the education level).
    const qual = normalizeQualification(data);
    if (qual.error) return NextResponse.json({ message: qual.error }, { status: 400 });
    if (qual.present) { await ensureQualificationColumns(); data.qualification = qual.qualification; data.education_level = qual.education_level; }

    // Vehicle (validated; blank clears it).
    const veh = normalizeVehicle(data);
    if (veh.error) return NextResponse.json({ message: veh.error }, { status: 400 });
    if (veh.present) { await ensureVehicleColumn(); data.vehicle = veh.vehicle; }
    const bus = normalizeBus(data);
    if (bus.present) { await ensureBusColumn(); data.has_bus = bus.has_bus; }
    // Address parts (House No. / Village Name): an unedited part is not rewritten (stale-form guard).
    dropUneditedAddressParts(data);
    const houseNoOk = "house_no" in data ? await ensureHouseNoColumn() : false;
    // Age / Occupation (+ Private / Business Remark) / Permanent Caller Remark — validated here, saved below.
    const extras = normalizeProfileExtras(data);
    if (extras.error) return NextResponse.json({ message: extras.error }, { status: 400 });
    for (const k of Object.keys(extras.values)) delete data[k];

    const fields = [...DETAIL_FIELDS, "qualification", "education_level", "vehicle", "has_bus", "assigned_to_user_id"];
    const existingColumns = await getContactColumns();
    if (bus.present && (await ensureBusColumn())) existingColumns.add("has_bus");   // never skipped by a column list cached before it existed
    if (houseNoOk) existingColumns.add("house_no");
    // The Remarks column may not exist yet on this deployment: create it so a Remark is never silently dropped.
    if (await ensureContactRemarksColumn()) existingColumns.add("remarks");
    else if ("remarks" in data && String(data.remarks ?? "").trim() !== "") return NextResponse.json({ message: "The Remark could not be saved because the Remarks column is unavailable on this database. Nothing was changed." }, { status: 500 });
    const sets = [];
    const vals = [];
    for (const f of fields) {
      if (!(f in data) || !existingColumns.has(f)) continue;
      // Never blank an existing photo on a general edit — see the same guard in
      // /api/contacts/[id]: an unrelated edit submitting an empty photo_url would
      // otherwise wipe a photo whose blob still exists. Clearing goes through the
      // dedicated photo endpoint.
      // A blank Name / Mobile never wipes the saved one (they are required) - a form that was opened
      // without them, or a stale copy, must not erase who this contact is.
      if ((f === "person_name" || f === "phone_number") && String(data[f] ?? "").trim() === "") continue;
      sets.push(`${f} = ?`); vals.push(data[f] === "" ? null : data[f]);
    }
    // Same as the bulk Distribute: a (re)assigned / returned contact leaves the previous caller's queue.
    if ("assigned_to_user_id" in data) {
      if (existingColumns.has("locked_by_user_id")) sets.push("locked_by_user_id = NULL");
      if (existingColumns.has("locked_at")) sets.push("locked_at = NULL");
    }
    if ("assigned_to_user_id" in data && existingColumns.has("assigned_at")) {
      sets.push(data.assigned_to_user_id ? "assigned_at = NOW()" : "assigned_at = NULL");
    }
    if ("assigned_to_user_id" in data && existingColumns.has("assigned_by_user_id")) {
      if (data.assigned_to_user_id) { sets.push("assigned_by_user_id = ?"); vals.push(session.user.id); }
      else { sets.push("assigned_by_user_id = NULL"); }
    }
    // ADDRESS: written only when the user actually edited it (a stale form can't revert a newer
    // address; clearing needs a deliberate edit) — see addressForGeneralEdit.
    let addressConflict = false, addressWanted;
    if ("address" in data && existingColumns.has("address")) {
      const sc0 = supervisorScopeFilter(session.user, "c");
      const [curAddr] = await query(`SELECT c.address FROM contacts c WHERE c.id = ? ${sc0.where}`, [id, ...sc0.params]);
      if (curAddr) {
        const ar = addressForGeneralEdit(data, curAddr.address, true);
        // Compare-and-set: only replaces the address if it still is what was read above (racing edits can't overwrite each other).
        if (ar.value !== undefined) { sets.push("address = IF(c.address <=> ?, ?, c.address)"); vals.push(curAddr.address ?? null, ar.value); addressWanted = ar.value; }
        addressConflict = !!ar.conflict;
      }
    }
    // REMARKS / NOTES: written only when the user actually edited them (see remarksForGeneralEdit) - an omitted field, an
    // unrelated edit or a stale form never clears or reverts a saved Remark; emptying the box and saving removes it.
    let remarksConflict = false, remarksWanted;
    if ("remarks" in data && existingColumns.has("remarks")) {
      const scR = supervisorScopeFilter(session.user, "c");
      const [curRem] = await query(`SELECT c.remarks FROM contacts c WHERE c.id = ? ${scR.where}`, [id, ...scR.params]);
      if (curRem) {
        const rr = remarksForGeneralEdit(data, curRem.remarks);
        if (rr.value !== undefined) { sets.push("c.remarks = IF(c.remarks <=> ?, ?, c.remarks)"); vals.push(curRem.remarks ?? null, rr.value); remarksWanted = rr.value; }
        remarksConflict = !!rr.conflict;
      }
    }
    // PHOTO: a general edit never changes the photo, except to attach one just uploaded in the same
    // form, and never reverting a newer photo from a stale form (see photoForGeneralEdit). The
    // contact is read through the same territory scope as the UPDATE below.
    let photoSet = null, photoIgnored = false, oldPhotoForCleanup = null;
    if ("photo_url" in data && existingColumns.has("photo_url")) {
      const sc = supervisorScopeFilter(session.user, "c");
      const [curPhoto] = await query(`SELECT c.photo_url FROM contacts c WHERE c.id = ? ${sc.where}`, [id, ...sc.params]);
      if (curPhoto) {
        const pd = await photoForGeneralEdit(data, curPhoto.photo_url);
        photoSet = pd.set; photoIgnored = pd.ignored;
        if (photoSet) { sets.push("photo_url = ?"); vals.push(photoSet); oldPhotoForCleanup = curPhoto.photo_url || null; }
      }
    }
    let extrasSaved = false;
    if (Object.keys(extras.values).length) {
      const scx = supervisorScopeFilter(session.user, "c");
      const [inScopeX] = await query(`SELECT c.id FROM contacts c WHERE c.id = ? ${scx.where}`, [id, ...scx.params]);
      if (!inScopeX) return NextResponse.json({ message: "Contact not found or outside your territory." }, { status: 404 });
      await saveProfileExtras(id, extras.values, session.user.id);
      extrasSaved = true;
    }
    if (sets.length === 0 && rowsRes.rows) {
      // Only the Designation / Wing rows changed: save them (inside this supervisor's territory).
      const scr = supervisorScopeFilter(session.user, "c");
      const [inScopeR] = await query(`SELECT c.id FROM contacts c WHERE c.id = ? ${scr.where}`, [id, ...scr.params]);
      if (!inScopeR) return NextResponse.json({ message: "Contact not found or outside your territory." }, { status: 404 });
      if (designationIds !== null) await syncContactDesignations(id, designationIds);
      if ("wings" in data) await syncContactWings(id, data.wings);
      await applyRowWings(id, rowsRes.rows);
      await logContactChanges(session, id, historyBefore, await snapshotContact(id), "supervisor_contact_edit");
      return NextResponse.json({ ok: true, contact: await resolveContactCard(id) });
    }
    if (sets.length === 0) {
      // Only an unchanged / protected Address or Photo was sent — a successful no-op (inside the
      // supervisor's territory), not an error.
      if (extrasSaved || "address" in data || "remarks" in data || "photo_url" in data || designationConflict || hadRows || "designation_ids_prev" in data || "designation_id_prev" in data) {
        const scn = supervisorScopeFilter(session.user, "c");
        const [inScope] = await query(`SELECT c.id FROM contacts c WHERE c.id = ? ${scn.where}`, [id, ...scn.params]);
        if (!inScope) return NextResponse.json({ message: "Contact not found or outside your territory." }, { status: 404 });
        return NextResponse.json({ ok: true, no_change: true, contact: await resolveContactCard(id), ...(photoIgnored ? { photo_ignored: true } : {}), ...(addressConflict ? { address_conflict: true } : {}), ...(remarksConflict ? { remarks_conflict: true } : {}), ...(designationConflict ? { designation_conflict: true } : {}) });
      }
      return NextResponse.json({ message: "No fields to update" }, { status: 400 });
    }
    // Audit stamp (feature-detected) — when this contact was last edited.
    if (existingColumns.has("updated_at")) sets.push("updated_at = NOW()");

    // Territory scope baked into the WHERE itself — an out-of-scope id
    // matches zero rows rather than ever being touched.
    const scope = supervisorScopeFilter(session.user, "c");

    const pool = getPool();
    const conn = await pool.getConnection();
    let updated;
    let affected = 0;
    try {
      await conn.beginTransaction();
      vals.push(id);
      const [result] = await conn.query(
        `UPDATE contacts c SET ${sets.join(", ")} WHERE c.id = ? ${scope.where}`,
        [...vals, ...scope.params]
      );
      affected = result.affectedRows;
      if (affected && addressWanted !== undefined) {
        const norm0 = (v) => String(v ?? "").replace(/\r\n?/g, "\n").trim();
        const [[nowRow]] = await conn.query("SELECT address FROM contacts WHERE id = ?", [id]);
        if (norm0(nowRow?.address) !== norm0(addressWanted)) addressConflict = true;
      }
      if (affected && remarksWanted !== undefined) {
        const [[nowRem]] = await conn.query("SELECT remarks FROM contacts WHERE id = ?", [id]);
        if (String(nowRem?.remarks ?? "").replace(/\r\n?/g, "\n") !== String(remarksWanted ?? "").replace(/\r\n?/g, "\n")) remarksConflict = true;
      }
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }

    if (affected === 0) {
      return NextResponse.json({ message: "Contact not found or outside your territory." }, { status: 404 });
    }

    if ("assigned_to_user_id" in data && data.assigned_to_user_id) {
      emitLiveEvent(LIVE_EVENTS.CONTACT_ASSIGNED, { count: 1, contact_id: id });
    }
    if (photoSet) {
      await ensurePhotoVerifiedColumn();
      await query("UPDATE contacts SET photo_verified = 1 WHERE id = ?", [id]).catch(() => {});
      if (oldPhotoForCleanup && oldPhotoForCleanup !== photoSet) await deleteLocalUpload(oldPhotoForCleanup);
    }
    if (designationIds !== null) await syncContactDesignations(id, designationIds);
    // Wings (Master-Data names): present → full replace, empty clears, absent → untouched.
    // The contact was already confirmed to be inside this supervisor's territory above.
    if ("wings" in data) await syncContactWings(id, data.wings);
    await applyRowWings(id, rowsRes.rows);
    await logAudit(session, { action: "contact.update", entityType: "contact", entityId: id, details: { supervisor: true, fields: Object.keys(data) } });
    // Fully-resolved record (all display names) so the client shows fresh data.
    updated = await resolveContactCard(id);
    await logContactChanges(session, id, historyBefore, await snapshotContact(id), "supervisor_contact_edit");
    return NextResponse.json({ ok: true, contact: updated, ...(photoIgnored ? { photo_ignored: true } : {}), ...(addressConflict ? { address_conflict: true } : {}), ...(remarksConflict ? { remarks_conflict: true } : {}), ...(designationConflict ? { designation_conflict: true } : {}) });
  } catch (err) {
    console.error("supervisor contacts PUT error:", err);
    if (err?.code === "ER_DUP_ENTRY") return duplicatePhoneResponse();
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}

// DELETE /api/supervisor/contacts/[id] — territory-scoped. The scope clause
// is baked into the DELETE's own WHERE (same pattern as PUT above), so an
// out-of-territory id is atomically unreachable rather than just hidden
// from the list UI.
export async function DELETE(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !isSupervisorRole(session)) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    const scope = supervisorScopeFilter(session.user, "c");
    const [existing] = await query(`SELECT person_name, phone_number FROM contacts c WHERE c.id = ? ${scope.where}`, [id, ...scope.params]);
    if (!existing) {
      return NextResponse.json({ message: "Contact not found or outside your territory." }, { status: 404 });
    }
    const res = await query(`DELETE FROM contacts c WHERE c.id = ? ${scope.where}`, [id, ...scope.params]);
    if (res.affectedRows === 0) {
      return NextResponse.json({ message: "Contact not found or outside your territory." }, { status: 404 });
    }
    await logAudit(session, { action: "contact.delete", entityType: "contact", entityId: id, details: { ...existing, supervisor: true } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("supervisor contacts DELETE error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
