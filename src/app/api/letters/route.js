import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { ensureLetterTables, letterSession, docTitle, readLetterBody, letterStatus } from "@/lib/letters";
import { saveLetterWithRegister } from "@/lib/letterRegister";
import { normalizeDocument } from "@/lib/letterTemplates";
import { markAnnouncedFromLetter } from "@/lib/announcementPending";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/letters — saved documents (newest first, no body), each with its status: "draft" | "final".
export async function GET() {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  await ensureLetterTables();
  const docs = await query(
    `SELECT d.id, d.title, d.template, d.status, d.created_at, d.updated_at, u.username AS updated_by
       FROM letter_docs d LEFT JOIN users u ON u.id = COALESCE(d.updated_by_user_id, d.created_by_user_id)
      ORDER BY d.updated_at DESC, d.id DESC LIMIT 500`);
  return NextResponse.json({ docs: docs.map((d) => ({ ...d, status: letterStatus(d.status) })) }, { headers: NO_STORE });
}

// POST /api/letters { doc, status? } — save a new document. status "draft" (default) | "final"; only a Final letter is added
// to the Announcement Register, and its reference number is checked: never the same as another announcement's.
export async function POST(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { body, error, status } = await readLetterBody(req);
  if (error) return NextResponse.json({ message: error }, { status });
  const doc = normalizeDocument(body?.doc);
  const r = await saveLetterWithRegister({ doc, title: docTitle, template: String(doc.template || "custom").slice(0, 40), userId: session.user.id, status: body?.status || "draft" });
  if (r.error) return NextResponse.json({ message: r.error }, { status: r.status });
  // FINAL only: the people this letter announces leave Announcement Pending (a Draft never removes anyone).
  let announced = 0;
  if (r.status === "final") {
    try { announced = await markAnnouncedFromLetter(r.id, { ...doc, ref_no: r.ref_no }); }
    catch (e) { console.error("[announcement-pending] final:", e?.message || e); }
  }
  return NextResponse.json({ id: r.id, ref_no: r.ref_no, renumbered: r.renumbered, status: r.status, announced, message: "Saved." }, { status: 201 });
}
