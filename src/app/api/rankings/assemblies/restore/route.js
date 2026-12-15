import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { restoreHolders, forgetHolder } from "@/lib/assemblyHolderRestore";

// Area Ranking → "Restore & history" (Admin only).
//   GET  ?role=prabhari|sangathan_mantri → dry run: what would be refilled on each contact + who changed it.
//   POST { role, action: "apply" }               → fill the blanks (audited "contact.restore").
//   POST { role, action: "forget", assembly_id } → stop showing a remembered (last known) holder.
export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

async function guard() {
  const session = await getServerSession(authOptions);
  if (!session || !isAdmin(session)) return { error: NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE }) };
  return { session };
}
const roleOf = (r) => (r === "sangathan_mantri" ? "sangathan_mantri" : "prabhari");

export async function GET(req) {
  try {
    const { error } = await guard();
    if (error) return error;
    const role = roleOf(new URL(req.url).searchParams.get("role"));
    const rows = await restoreHolders(role, { apply: false });
    return NextResponse.json({ role, rows, to_restore: rows.filter((r) => Object.keys(r.restore).length).length }, { headers: NO_STORE });
  } catch (e) {
    console.error("[assembly holder restore] GET:", e?.message || e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}

export async function POST(req) {
  try {
    const { error, session } = await guard();
    if (error) return error;
    const body = await req.json().catch(() => ({}));
    const role = roleOf(body?.role);
    if (body?.action === "forget") {
      const id = Number(body.assembly_id);
      if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ message: "assembly_id required" }, { status: 400, headers: NO_STORE });
      return NextResponse.json({ ok: await forgetHolder(role, id, session) }, { headers: NO_STORE });
    }
    if (body?.action !== "apply") return NextResponse.json({ message: "Unknown action" }, { status: 400, headers: NO_STORE });
    const rows = await restoreHolders(role, { apply: true, session });
    return NextResponse.json({ ok: true, role, restored: rows.filter((r) => r.applied).length, rows }, { headers: NO_STORE });
  } catch (e) {
    console.error("[assembly holder restore] POST:", e?.message || e);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
