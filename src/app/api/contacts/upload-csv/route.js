import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isOversight } from "@/lib/permissions";
import { query } from "@/lib/db";

// Accepts text/csv (or text/plain) body with header row:
//   person_name,phone_number,address,district_name,ward_name,booth_name
// district/ward/booth names are looked up in locations; unknown values become NULL.
function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { header: [], rows: [] };
  const header = splitRow(lines[0]).map((h) => h.trim().toLowerCase());
  const rows = lines.slice(1).map((l) => {
    const cols = splitRow(l);
    const obj = {};
    header.forEach((h, i) => { obj[h] = (cols[i] || "").trim(); });
    return obj;
  });
  return { header, rows };
}

function splitRow(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; continue; }
    if (ch === '"') { inQuotes = !inQuotes; continue; }
    if (ch === "," && !inQuotes) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

// A Block name can exist under several Assemblies: it is linked only when exactly one matches (within the row's District
// when one is given) — a parent is never guessed. Returns { district_id, assembly_id, ward_id, warning }.
async function resolveRowLocation(districtName, wardName) {
  const districtId = await resolveLocation(districtName, "district");
  const out = { district_id: districtId, assembly_id: null, ward_id: null, warning: null };
  if (!wardName) return out;
  const found = await query(
    `SELECT w.id, w.parent_id AS assembly_id, a.parent_id AS district_id FROM locations w
       JOIN locations a ON a.id = w.parent_id AND a.type = 'assembly'
      WHERE w.type = 'ward' AND w.name = ?${districtId ? " AND a.parent_id = ?" : ""} LIMIT 2`,
    districtId ? [wardName, districtId] : [wardName]);
  if (found.length === 1) return { ...out, district_id: found[0].district_id, assembly_id: found[0].assembly_id, ward_id: found[0].id };
  out.warning = found.length ? `Block "${wardName}" exists in more than one Assembly, so it was not set.` : `Block "${wardName}" was not found${districtName ? ` in ${districtName}` : ""}, so it was not set.`;
  return out;
}

async function resolveLocation(name, type) {
  if (!name) return null;
  const rows = await query("SELECT id FROM locations WHERE name = ? AND type = ? LIMIT 1", [name, type]);
  return rows[0]?.id ?? null;
}

export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    // Available to oversight roles (admins + supervisors) so the shared Contacts
    // toolbar behaves identically across both dashboards.
    if (!session || !isOversight(session)) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const text = await req.text();
    const { header, rows } = parseCsv(text);
    if (!header.includes("person_name") || !header.includes("phone_number")) {
      return NextResponse.json({ message: "CSV must include person_name and phone_number columns" }, { status: 400 });
    }

    let inserted = 0;
    let duplicates = 0;
    const errors = [];
    const warnings = [];

    for (const r of rows) {
      if (!r.person_name || !r.phone_number) continue;
      const loc = await resolveRowLocation(r.district_name, r.ward_name);
      if (loc.warning) warnings.push({ phone_number: r.phone_number, message: loc.warning }); // the row is still imported
      const boothId = await resolveLocation(r.booth_name, "booth");
      try {
        await query(
          `INSERT INTO contacts (person_name, phone_number, address, district_id, assembly_id, ward_id, booth_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [r.person_name, r.phone_number, r.address || null, loc.district_id, loc.assembly_id, loc.ward_id, boothId]
        );
        inserted++;
      } catch (e) {
        if (e.code === "ER_DUP_ENTRY") duplicates++;
        else errors.push({ phone: r.phone_number, error: e.message });
      }
    }

    return NextResponse.json({ inserted, duplicates, errors, warnings, total_rows: rows.length });
  } catch (err) {
    console.error("contacts upload-csv error:", err);
    return NextResponse.json({ message: "Internal server error" }, { status: 500 });
  }
}
