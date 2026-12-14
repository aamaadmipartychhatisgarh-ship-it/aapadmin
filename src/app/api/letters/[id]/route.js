import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { ensureLetterTables, letterSession, docTitle, readLetterBody, letterStatus } from "@/lib/letters";
import { normalizeDocument } from "@/lib/letterTemplates";
import { markAnnouncedFromLetter } from "@/lib/announcementPending";
import { saveLetterWithRegister, markLetterDeleted } from "@/lib/letterRegister";

export const dynamic = "force-dynamic";

export async function GET(_req, { params }) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  await ensureLetterTables();
  const [row] = await query("SELECT id, title, template, data, status, updated_at FROM letter_docs WHERE id = ?", [id]);
  if (!row) return NextResponse.json({ message: "Not found" }, { status: 404 });
  let doc = {}; try { doc = JSON.parse(row.data); } catch { /* keep empty */ }
  return NextResponse.json({ id: row.id, title: row.title, doc: normalizeDocument(doc), status: letterStatus(row.status), updated_at: row.updated_at }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req, { params }) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const { body, error, status } = await readLetterBody(req);
  if (error) return NextResponse.json({ message: error }, { status });
  const doc = normalizeDocument(body?.doc);
  // status: "final" (Mark as Final) | "draft" | omitted (keeps the letter's own status).
  const r = await saveLetterWithRegister({ docId: Number(id), doc, title: docTitle, template: String(doc.template || "custom").slice(0, 40), userId: session.user.id, status: body?.status || null });
  if (r.error) return NextResponse.json({ message: r.error }, { status: r.status });
  // FINAL only: the people this letter announces leave Announcement Pending (a Draft never removes anyone).
  let announced = 0;
  if (r.status === "final") {
    try { announced = await markAnnouncedFromLetter(r.id, { ...doc, ref_no: r.ref_no }); }
    catch (e) { console.error("[announcement-pending] final:", e?.message || e); }
  }
  return NextResponse.json({ id: r.id, ref_no: r.ref_no, renumbered: r.renumbered, status: r.status, announced, message: "Saved." });
}

export async function DELETE(_req, { params }) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  await ensureLetterTables();
  await query("DELETE FROM letter_docs WHERE id = ?", [id]);
  await markLetterDeleted(Number(id));   // its register lines are kept (marked deleted)
  return NextResponse.json({ message: "Deleted." });
}
