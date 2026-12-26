import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { maskPhone } from "@/lib/workerFormAuth";

const NO_STORE = { "Cache-Control": "no-store" };
const CAP = 200;

// GET /api/locations/members?block_id=<Block> — Master Data tree, the MEMBER level (State → Zone → District → Assembly →
// Block → Member): the contacts saved with that Block (contacts.ward_id). Read-only; mobile masked; at most 200 rows
// with the full count. Same guard as the other Master Data reads (review / import).
export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "master_data", session && isAdmin(session)))) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const blockId = Number(new URL(req.url).searchParams.get("block_id"));
    if (!Number.isInteger(blockId) || blockId <= 0) return NextResponse.json({ message: "block_id is required." }, { status: 400, headers: NO_STORE });
    const [block] = await query("SELECT id, name FROM locations WHERE id = ? AND type = 'ward'", [blockId]);
    if (!block) return NextResponse.json({ message: "Block not found." }, { status: 404, headers: NO_STORE });
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM contacts WHERE ward_id = ?", [blockId]);
    const rows = await query(
      `SELECT c.id, c.person_name, c.phone_number, d.name AS designation_name
         FROM contacts c LEFT JOIN designations d ON d.id = c.designation_id
        WHERE c.ward_id = ? ORDER BY c.person_name ASC, c.id ASC LIMIT ${CAP}`, [blockId]);
    const members = rows.map((r) => ({ id: r.id, name: r.person_name || "", phone: r.phone_number ? maskPhone(r.phone_number) : "", designation: r.designation_name || "" }));
    return NextResponse.json({ block: { id: block.id, name: block.name }, total: Number(n) || 0, members, capped: Number(n) > CAP }, { headers: NO_STORE });
  } catch (err) {
    console.error("[locations/members]", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
