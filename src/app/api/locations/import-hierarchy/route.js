import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import * as XLSX from "xlsx";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { logAudit } from "@/lib/audit";
import { importHierarchy } from "@/lib/politicalHierarchy";

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BYTES = 5 * 1024 * 1024;

// Read the Zone / District / Vidhansabha (Assembly) / Block columns of the first sheet that has them. Zone / District /
// Assembly cells left blank under a merged cell carry the value from the row above.
function readRows(buf) {
  const wb = XLSX.read(buf, { type: "buffer" });
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: "" });
    for (let h = 0; h < Math.min(grid.length, 15); h++) {
      const head = grid[h].map((x) => String(x).toLowerCase().replace(/[^a-z]/g, ""));
      const col = (...names) => head.findIndex((x) => names.includes(x));
      const z = col("zone"), d = col("district"), a = col("vidhansabha", "assembly", "vidhansabhaassembly", "ac"), b = col("block");
      if (z < 0 || d < 0 || a < 0) continue;
      const out = []; let last = { zone: "", district: "", assembly: "" };
      for (const r of grid.slice(h + 1)) {
        const row = { zone: String(r[z] || "").trim() || last.zone, district: String(r[d] || "").trim() || last.district, assembly: String(r[a] || "").trim() || last.assembly, block: b >= 0 ? String(r[b] || "").trim() : "" };
        if (!String(r[z] || "") && !String(r[d] || "") && !String(r[a] || "") && !row.block) continue;
        last = row; out.push(row);
      }
      return out;
    }
  }
  return null;
}

// POST /api/locations/import-hierarchy (multipart: file, apply=1) — Master Data: preview, then apply, the
// Zone → District → Assembly → Block hierarchy from the sheet. Nothing is deleted (see lib/politicalHierarchy).
export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "master_data", session && isAdmin(session)))) return NextResponse.json({ message: "Unauthorized" }, { status: 401, headers: NO_STORE });
    const fd = await req.formData();
    const file = fd.get("file");
    if (!file || typeof file.arrayBuffer !== "function") return NextResponse.json({ message: "Choose the Excel file." }, { status: 400, headers: NO_STORE });
    if (file.size > MAX_BYTES) return NextResponse.json({ message: "The file is too large (max 5 MB)." }, { status: 400, headers: NO_STORE });
    let rows;
    try { rows = readRows(Buffer.from(await file.arrayBuffer())); } catch { return NextResponse.json({ message: "This file could not be read as Excel." }, { status: 400, headers: NO_STORE }); }
    if (!rows) return NextResponse.json({ message: "No sheet with ZONE, DISTRICT and VIDHANSABHA columns was found." }, { status: 400, headers: NO_STORE });
    const apply = String(fd.get("apply") || "") === "1";
    const r = await importHierarchy(rows, { apply, userId: session.user.id });
    if (r.error) return NextResponse.json({ message: r.error }, { status: 400, headers: NO_STORE });
    if (apply) logAudit(session, { action: "location_hierarchy_import", entityType: "location", entityId: "hierarchy", details: { ...r.preview.summary, mapping: r.mapping } });
    return NextResponse.json({ ...r.preview, applied: !!r.applied, mapping: r.mapping || null, rows: rows.length }, { headers: NO_STORE });
  } catch (err) {
    console.error("[import-hierarchy]", err?.sqlMessage || err?.message || err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500, headers: NO_STORE });
  }
}
