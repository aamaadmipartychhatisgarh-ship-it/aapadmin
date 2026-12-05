import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { ensureLetterTables, letterSession, docTitle, MAX_DOC_BYTES } from "@/lib/letters";
import { normalizeDocument } from "@/lib/letterTemplates";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

// GET /api/letters — saved documents (newest first, no body).
export async function GET() {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  await ensureLetterTables();
  const docs = await query(
    `SELECT d.id, d.title, d.template, d.created_at, d.updated_at, u.username AS updated_by
       FROM letter_docs d LEFT JOIN users u ON u.id = COALESCE(d.updated_by_user_id, d.created_by_user_id)
      ORDER BY d.updated_at DESC, d.id DESC LIMIT 500`);
  return NextResponse.json({ docs }, { headers: NO_STORE });
}

// POST /api/letters { doc } — save a new document.
export async function POST(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const raw = await req.text();
  if (raw.length > MAX_DOC_BYTES) return NextResponse.json({ message: "Document is too large (images too big)." }, { status: 413 });
  let body; try { body = JSON.parse(raw); } catch { return NextResponse.json({ message: "Invalid request." }, { status: 400 }); }
  const doc = normalizeDocument(body?.doc);
  await ensureLetterTables();
  const r = await query(
    "INSERT INTO letter_docs (title, template, data, created_by_user_id, updated_by_user_id) VALUES (?, ?, ?, ?, ?)",
    [docTitle(doc), String(doc.template || "custom").slice(0, 40), JSON.stringify(doc), session.user.id, session.user.id]);
  return NextResponse.json({ id: r.insertId, message: "Saved." }, { status: 201 });
}
