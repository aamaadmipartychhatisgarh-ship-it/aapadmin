import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { logAudit } from "@/lib/audit";
import { deleteUnfilteredBatch } from "@/lib/unfilteredContacts";

const NO_STORE = { "Cache-Control": "no-store" };

// DELETE /api/unfiltered-contacts/batches/[id] — delete a previously imported file and every Unfiltered record that came
// from it (only that file's records). Same authorization as managing Unfiltered Contacts. All-or-nothing.
export async function DELETE(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "unfiltered_contacts", session && isAdmin(session)))) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    }
    const { id } = await params;
    const r = await deleteUnfilteredBatch({ batchId: id, userId: Number(session.user.id) || null });
    if (r.status === 200) {
      await logAudit(session, { action: "unfiltered_contacts.batch_delete", entityType: "unfiltered_import_batch", entityId: String(id),
        details: { file_name: r.file_name, deleted: r.deleted } }).catch(() => {});
    }
    const { status, ...rest } = r;
    return NextResponse.json(rest, { status, headers: NO_STORE });
  } catch (err) {
    console.error("unfiltered batch delete error:", err);
    return NextResponse.json({ message: "Could not delete the imported file. Nothing was deleted." }, { status: 500, headers: NO_STORE });
  }
}
