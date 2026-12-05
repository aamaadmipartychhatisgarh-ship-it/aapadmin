import { NextResponse } from "next/server";
import { letterSession } from "@/lib/letters";
import { extractEmbeddedDoc } from "@/lib/pdf/letterPdf";

export const dynamic = "force-dynamic";
const MAX_PDF = 20 * 1024 * 1024;

// POST /api/letters/import (multipart "file") — a PDF exported from the Announcement page → its editable document.
export async function POST(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file.arrayBuffer !== "function") return NextResponse.json({ message: "Choose a PDF file." }, { status: 400 });
  if (file.size > MAX_PDF) return NextResponse.json({ message: "The PDF is too large (max 20 MB)." }, { status: 413 });
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") return NextResponse.json({ message: "This is not a PDF file." }, { status: 400 });
  const doc = extractEmbeddedDoc(buf);
  if (!doc) {
    return NextResponse.json({
      message: "This PDF cannot be edited — only PDFs exported from this Announcement page (from this version on) can be opened for editing. "
        + "A PDF that was printed / re-saved in another app, scanned, or made elsewhere does not carry the editable data.",
    }, { status: 422 });
  }
  return NextResponse.json({ doc, message: "PDF opened for editing." });
}
