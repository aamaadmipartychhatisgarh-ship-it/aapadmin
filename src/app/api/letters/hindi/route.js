import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { letterSession } from "@/lib/letters";
import { toHindi, headingToHindi } from "@/lib/hindi";

export const dynamic = "force-dynamic";

// Hindi names from Master Data (locations.name_hi), so a pasted District / Vidhan Sabha / Block uses the exact Hindi spelling
// the party uses; everything else goes through the glossary + transliteration in lib/hindi.
async function masterHindi() {
  try {
    const has = (await query("SHOW COLUMNS FROM locations LIKE 'name_hi'")).length > 0;
    if (!has) return {};
    const rows = await query("SELECT name, name_hi FROM locations WHERE name_hi IS NOT NULL AND TRIM(name_hi) <> ''");
    const m = {};
    for (const r of rows) { const k = String(r.name || "").trim().toLowerCase(); if (k && !m[k]) m[k] = String(r.name_hi).trim(); }
    return m;
  } catch { return {}; }
}

// POST /api/letters/hindi { texts: [...], headings: [...] } → { texts: {english: hindi}, headings: [...] }
// Used when rows copied from Announcement Pending are pasted into a letter table. Nothing is stored.
export async function POST(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  let body;
  try { body = await req.json(); } catch { return NextResponse.json({ message: "The request was not valid." }, { status: 400 }); }
  const texts = [...new Set((Array.isArray(body?.texts) ? body.texts : []).map((t) => String(t ?? "")).filter((t) => t.length <= 500))].slice(0, 20000);
  const headings = (Array.isArray(body?.headings) ? body.headings : []).map((t) => String(t ?? "")).slice(0, 100);
  const extra = await masterHindi();
  const out = {};
  for (const t of texts) out[t] = toHindi(t, extra);
  return NextResponse.json({ texts: out, headings: headings.map((h) => headingToHindi(h, extra)) });
}
