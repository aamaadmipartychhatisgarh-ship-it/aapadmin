import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { ensureLetterTables, letterSession, docTitle, readLetterBody } from "@/lib/letters";
import { normalizeDocument } from "@/lib/letterTemplates";

export const dynamic = "force-dynamic";

export async function GET(_req, { params }) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  await ensureLetterTables();
  const [row] = await query("SELECT id, title, template, data, updated_at FROM letter_docs WHERE id = ?", [id]);
  if (!row) return NextResponse.json({ message: "Not found" }, { status: 404 });
  let doc = {}; try { doc = JSON.parse(row.data); } catch { /* keep empty */ }
  return NextResponse.json({ id: row.id, title: row.title, doc: normalizeDocument(doc), updated_at: row.updated_at }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req, { params }) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const { body, error, status } = await readLetterBody(req);
  if (error) return NextResponse.json({ message: error }, { status });
  const doc = normalizeDocument(body?.doc);
  await ensureLetterTables();
  const r = await query("UPDATE letter_docs SET title = ?, template = ?, data = ?, updated_by_user_id = ? WHERE id = ?",
    [docTitle(doc), String(doc.template || "custom").slice(0, 40), JSON.stringify(doc), session.user.id, id]);
  if (!r.affectedRows) return NextResponse.json({ message: "Not found" }, { status: 404 });
  return NextResponse.json({ id: Number(id), message: "Saved." });
}

export async function DELETE(_req, { params }) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  await ensureLetterTables();
  await query("DELETE FROM letter_docs WHERE id = ?", [id]);
  return NextResponse.json({ message: "Deleted." });
}
