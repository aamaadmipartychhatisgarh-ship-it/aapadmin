import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { ensureLetterTables, letterSession } from "@/lib/letters";
import { DEFAULT_LETTERHEAD } from "@/lib/letterTemplates";

export const dynamic = "force-dynamic";

// The default letterhead new documents start from (party name, address, contact line, footer, symbol).
export async function GET() {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  await ensureLetterTables();
  const [row] = await query("SELECT data FROM letter_settings WHERE id = 1");
  let lh = {}; try { lh = row ? JSON.parse(row.data) : {}; } catch { lh = {}; }
  return NextResponse.json({ letterhead: { ...DEFAULT_LETTERHEAD, ...lh } }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const src = body?.letterhead && typeof body.letterhead === "object" ? body.letterhead : null;
  if (!src) return NextResponse.json({ message: "Invalid request." }, { status: 400 });
  const lh = {};
  for (const k of Object.keys(DEFAULT_LETTERHEAD)) lh[k] = String(src[k] ?? "");
  const json = JSON.stringify(lh);
  if (json.length > 2 * 1024 * 1024) return NextResponse.json({ message: "Symbol image is too large." }, { status: 413 });
  await ensureLetterTables();
  await query("INSERT INTO letter_settings (id, data) VALUES (1, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)", [json]);
  return NextResponse.json({ letterhead: lh, message: "Default letterhead saved." });
}
