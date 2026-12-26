import { locationUsage } from "@/lib/politicalLocation";
import { ensureHierarchySchema, duplicateLocation, PARENT_OF, TYPE_LABEL } from "@/lib/politicalHierarchy";
import { NextResponse as Response } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { ensureAssemblyCategoryColumn, normalizeAssemblyCategory } from "@/lib/assemblyCategory";

// PUT: rename a location and/or move it under a different parent
// (e.g. shift a Lok Sabha to another Zone). Children move along with it.
export async function PUT(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "master_data", session && isAdmin(session)))) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    const d = await req.json();
    await ensureHierarchySchema();
    const [cur] = await query("SELECT id, type, name, parent_id FROM locations WHERE id = ?", [id]);
    if (!cur) return Response.json({ message: "Not found" }, { status: 404 });
    if ("name" in d) d.name = String(d.name || "").replace(/\s+/g, " ").trim();
    // Keep the hierarchy valid: a Zone sits under a State, a District under a Zone, an Assembly under a District, a
    // Block under an Assembly; a State has no parent and nothing but a Zone sits directly under a State.
    const parentType = PARENT_OF[cur.type];
    if ("parent_id" in d && cur.type === "state" && d.parent_id) return Response.json({ message: "A State has no parent." }, { status: 400 });
    if ("parent_id" in d && parentType) {
      const [p] = d.parent_id ? await query("SELECT id, type FROM locations WHERE id = ?", [d.parent_id]) : [];
      if (!p || p.type !== parentType) return Response.json({ message: `A ${TYPE_LABEL[cur.type]} must be under a ${TYPE_LABEL[parentType]}.` }, { status: 400 });
    } else if ("parent_id" in d && d.parent_id) {
      const [p] = await query("SELECT id, type FROM locations WHERE id = ?", [d.parent_id]);
      if (p?.type === "state") return Response.json({ message: "Only a Zone can sit under a State." }, { status: 400 });
    }
    if (("name" in d || "parent_id" in d) && ["state", "zone", "district", "assembly", "ward"].includes(cur.type)) {
      const dup = await duplicateLocation(cur.type, "name" in d ? d.name : cur.name, "parent_id" in d ? d.parent_id : cur.parent_id, cur.id);
      if (dup) return Response.json({ message: `${TYPE_LABEL[cur.type]} "${dup.name}" already exists${["assembly", "zone", "state"].includes(cur.type) ? "" : " there"}.` }, { status: 409 });
    }
    const sets = [], vals = [];
    if ("name" in d) {
      if (!d.name) return Response.json({ message: "Name is required" }, { status: 400 });
      sets.push("name = ?"); vals.push(d.name);
    }
    if ("parent_id" in d) {
      if (String(d.parent_id) === String(id)) {
        return Response.json({ message: "A location cannot be its own parent" }, { status: 400 });
      }
      sets.push("parent_id = ?"); vals.push(d.parent_id || null);
    }
    // Reservation category (General / SC / ST) — assemblies only; blank clears it.
    if ("reservation_category" in d) {
      const [loc] = await query("SELECT type FROM locations WHERE id = ?", [id]);
      if (!loc) return Response.json({ message: "Not found" }, { status: 404 });
      if (loc.type !== "assembly") return Response.json({ message: "Reservation category applies to assemblies only" }, { status: 400 });
      const raw = String(d.reservation_category ?? "").trim();
      const cat = raw ? normalizeAssemblyCategory(raw) : null;
      if (raw && !cat) return Response.json({ message: "Category must be General, SC or ST" }, { status: 400 });
      if (!(await ensureAssemblyCategoryColumn())) return Response.json({ message: "Category column unavailable" }, { status: 500 });
      sets.push("reservation_category = ?"); vals.push(cat);
    }
    if (!sets.length) return Response.json({ message: "No fields to update" }, { status: 400 });
    vals.push(id);
    const res = await query(`UPDATE locations SET ${sets.join(", ")} WHERE id = ?`, vals);
    if (res.affectedRows === 0) return Response.json({ message: "Not found" }, { status: 404 });
    return Response.json({ ok: true });
  } catch (error) {
    console.error("location PUT error:", error);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "master_data", session && isAdmin(session)))) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    const [{ n }] = await query("SELECT COUNT(*) AS n FROM locations WHERE parent_id = ?", [id]);
    if (Number(n) > 0) {
      return Response.json({ message: `This location has ${n} sub-location(s). Move or delete them first.` }, { status: 409 });
    }
    // Records still using it would silently lose that field (ON DELETE SET NULL) - refuse instead.
    const used = await locationUsage(id);
    if (used > 0) return Response.json({ message: `This location is used by ${used} record(s) (contacts / workers / calls). It cannot be deleted - those records would lose it. Mark it inactive instead.` }, { status: 409 });
    const res = await query("DELETE FROM locations WHERE id = ?", [id]);
    if (res.affectedRows === 0) return Response.json({ message: "Not found" }, { status: 404 });
    return Response.json({ ok: true });
  } catch (error) {
    if (error.code === "ER_ROW_IS_REFERENCED_2") {
      return Response.json({ message: "This location is used by existing records (workers/contacts/etc.) and cannot be deleted." }, { status: 409 });
    }
    console.error("location DELETE error:", error);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}
