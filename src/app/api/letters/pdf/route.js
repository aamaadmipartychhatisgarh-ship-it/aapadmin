import { NextResponse } from "next/server";
import { letterSession, readLetterBody } from "@/lib/letters";
import { buildLetterPdf } from "@/lib/pdf/letterPdf";

export const dynamic = "force-dynamic";

// POST /api/letters/pdf { doc, filename? } → the document drawn on the letterhead, as a PDF download.
export async function POST(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const { body, error, status } = await readLetterBody(req);
  if (error) return NextResponse.json({ message: error }, { status });
  try {
    const buf = await buildLetterPdf(body?.doc);
    // ASCII file name (Hindi titles are dropped from it) — always starts with the document type so it is never just a number.
    const kind = String(body?.doc?.template || "announcement").replace(/[^a-z]/gi, "") || "announcement";
    let stem = String(body?.filename || "").replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 90);
    if (!/[a-z]{3}/i.test(stem.replace(/AAP|CG/gi, ""))) stem = stem ? `${kind}-${stem}` : kind;
    const name = `${stem}.pdf`;
    return new NextResponse(buf, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}"`, "Content-Length": String(buf.length), "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[letters pdf]", e?.stack || e?.message || e);
    // The reason is shown to the (admin) user so a failure on the live server can be identified.
    return NextResponse.json({ message: `Could not create the PDF — ${String(e?.message || e).slice(0, 300)}` }, { status: 500 });
  }
}
