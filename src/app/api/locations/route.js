import { NextResponse as Response } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { ensureLocationSortOrder, locationOrderSql } from "@/lib/locationOrder";
import { ensureAssemblyCategoryColumn } from "@/lib/assemblyCategory";
import { ensureBlockColumns } from "@/lib/politicalLocation";
import { ensureHierarchySchema, ensureBundledHierarchy, districtsOfZone, liveSql, duplicateLocation, PARENT_OF, TYPE_LABEL } from "@/lib/politicalHierarchy";

export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    // Lok Sabha must display in its Master SEQUENCE (never alphabetically).
    await ensureLocationSortOrder();
    const hasCategory = await ensureAssemblyCategoryColumn();

    const { searchParams } = new URL(req.url);
    const type = searchParams.get("type");
    const parentId = searchParams.get("parent_id");
    await ensureHierarchySchema();
    // First request after deploy switches Master Data to the Excel hierarchy (once; see lib/politicalHierarchy).
    await ensureBundledHierarchy();
    // Every assembly under a Zone — zone → district → assembly.
    const assembliesOfZone = searchParams.get("assemblies_of_zone");
    if (assembliesOfZone) {
      const rows = await query(
        `SELECT a.id, a.type, a.name, a.parent_id, a.sort_order
           FROM locations a
           JOIN locations d ON d.id = a.parent_id AND d.type = 'district'
          WHERE a.type = 'assembly' AND d.parent_id = ? AND ${liveSql("a")}
          ORDER BY ${locationOrderSql("a")}`,
        [assembliesOfZone]
      );
      return Response.json({ locations: rows }, { status: 200 });
    }
    // Districts of a Zone (dependent dropdown): only that Zone's districts.
    const zoneOfDistricts = searchParams.get("zone_id");
    if (type === "district" && zoneOfDistricts) {
      return Response.json({ locations: await districtsOfZone(Number(zoneOfDistricts), { includeLegacy: !!searchParams.get("include_legacy") }) }, { status: 200 });
    }
    // Lok Sabha is no longer a political location: it is never offered.
    if (type === "lok_sabha" && !searchParams.get("include_legacy") && !searchParams.get("all")) return Response.json({ locations: [] }, { status: 200 });

    let sql = `SELECT id, type, name, parent_id, sort_order, region, COALESCE(status,'active') AS status${hasCategory ? ", reservation_category" : ""} FROM locations WHERE 1=1`;
    const params = [];

    if (type) {
      sql += " AND type = ?";
      params.push(type);
    }

    if (parentId) {
      sql += " AND parent_id = ?";
      params.push(parentId);
    }
    const allRows = searchParams.get("all");
    // A Block removed in Master Data (status 'removed') and the older Zone / Lok Sabha / District rows replaced by the
    // Zone → District → Assembly → Block hierarchy (status 'legacy') are hidden from every dropdown; records keep them.
    // ?all=1 (name look-ups, Master Data search) and ?include_legacy=1 still return them, with their status.
    if (!allRows && !searchParams.get("include_legacy")) {
      await ensureBlockColumns();
      sql += ` AND ${liveSql()}`;
    }

    // Default behavior for legacy callers: if no type, no parent_id, and not asked for all → return roots.
    if (!type && !parentId && !allRows) {
      sql += " AND parent_id IS NULL";
    }

    // Sequence-first ordering: Lok Sabha rows follow their stored master order;
    // every other type has NULL sort_order and so still orders by name.
    sql += ` ORDER BY ${locationOrderSql()}`;

    const locations = await query(sql, params);
    return Response.json({ locations }, { status: 200 });
  } catch (error) {
    console.error("Error fetching locations:", error);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!(await pageAllowed(session, "master_data", session && isAdmin(session)))) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { type, name: rawName, parent_id } = await req.json();
    const name = String(rawName || "").replace(/\s+/g, " ").trim();

    if (!type || !name) {
      return Response.json({ message: "Type and name are required" }, { status: 400 });
    }
    await ensureHierarchySchema();
    // Only the four political levels (and polling stations under a Block) can be added — Lok Sabha is not a location.
    if (!["zone", "district", "assembly", "ward", "booth"].includes(type)) return Response.json({ message: "Only Zone, District, Assembly or Block can be added." }, { status: 400 });
    // Parent must be the level directly above: District → Zone, Assembly → District, Block → Assembly.
    const parentType = PARENT_OF[type];
    if (parentType) {
      const [p] = parent_id ? await query("SELECT id, type FROM locations WHERE id = ?", [parent_id]) : [];
      if (!p || p.type !== parentType) return Response.json({ message: `A ${TYPE_LABEL[type]} must be added under a ${TYPE_LABEL[parentType]}.` }, { status: 400 });
    } else if (type === "zone" && parent_id) {
      return Response.json({ message: "A Zone has no parent." }, { status: 400 });
    }
    const dup = await duplicateLocation(type, name, parentType ? parent_id : null);
    if (dup) return Response.json({ message: `${TYPE_LABEL[type] || type} "${dup.name}" already exists${type === "assembly" ? "" : " here"}.`, existing_id: dup.id }, { status: 409 });

    await ensureLocationSortOrder();
    // A new location joins the END of its sequence (Zones / Districts / Assemblies are numbered state-wide as in the
    // Excel; Blocks within their Assembly).
    const [{ n: sortOrder }] = type === "ward" || type === "booth"
      ? await query("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM locations WHERE type = ? AND parent_id <=> ?", [type, parent_id || null])
      : await query("SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM locations WHERE type = ?", [type]);
    const res = await query(
      "INSERT INTO locations (type, name, parent_id, sort_order) VALUES (?, ?, ?, ?)",
      [type, name, parent_id || null, sortOrder]
    );

    return Response.json({ message: "Location added successfully", id: res.insertId }, { status: 201 });
  } catch (error) {
    console.error("Error adding location:", error);
    return Response.json({ message: "Internal server error" }, { status: 500 });
  }
}
