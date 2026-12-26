import { NextResponse as Response } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { ensureLocationSortOrder, locationOrderSql } from "@/lib/locationOrder";
import { ensureAssemblyCategoryColumn } from "@/lib/assemblyCategory";
import { ensureBlockColumns } from "@/lib/politicalLocation";
import { ensureHierarchySchema, ensureBundledHierarchy, districtsOfZone, liveSql, duplicateLocation, liveStates, PARENT_OF, TYPE_LABEL } from "@/lib/politicalHierarchy";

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
    // State → Zone: ?type=zone&state_id=<State> is the same as ?type=zone&parent_id=<State> (that State's Zones only).
    // Without either, ?type=zone still returns every live Zone (older callers).
    const parentId = searchParams.get("parent_id") || (type === "zone" ? searchParams.get("state_id") : null);
    await ensureHierarchySchema();
    // First request after deploy switches Master Data to the Excel hierarchy (once; see lib/politicalHierarchy).
    await ensureBundledHierarchy();
    // The States (normally exactly one: CHHATTISGARH). ?type=state&include_legacy=1 / &all=1 fall through to the list below.
    if (type === "state" && !parentId && !searchParams.get("include_legacy") && !searchParams.get("all")) {
      return Response.json({ locations: await liveStates() }, { status: 200 });
    }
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

    // Default behavior for legacy callers: if no type, no parent_id, and not asked for all → return roots (the State;
    // plus any Zone not yet placed under it, so nothing disappears before the State level is applied).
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

    const body = await req.json();
    const { type, name: rawName } = body;
    let parent_id = body.parent_id || null;
    const name = String(rawName || "").replace(/\s+/g, " ").trim();

    if (!type || !name) {
      return Response.json({ message: "Type and name are required" }, { status: 400 });
    }
    await ensureHierarchySchema();
    await ensureBundledHierarchy(); // the State level exists before a Zone is added under it
    // The State is fixed (one State: CHHATTISGARH — rename it in the tree if needed); Lok Sabha is not a location.
    if (type === "state") return Response.json({ message: "The State is fixed and cannot be added here." }, { status: 400 });
    // Only the political levels (and polling stations under a Block) can be added.
    if (!["zone", "district", "assembly", "ward", "booth"].includes(type)) return Response.json({ message: "Only Zone, District, Assembly or Block can be added." }, { status: 400 });
    // A Zone sent without a parent goes under the only live State (older callers never sent one).
    if (type === "zone" && !parent_id) {
      const states = await liveStates();
      if (states.length !== 1) return Response.json({ message: "Choose the State for this Zone." }, { status: 400 });
      parent_id = states[0].id;
    }
    // Parent must be the level directly above: Zone → State, District → Zone, Assembly → District, Block → Assembly.
    const parentType = PARENT_OF[type];
    const [p] = parent_id ? await query("SELECT id, type, COALESCE(status,'active') AS status FROM locations WHERE id = ?", [parent_id]) : [];
    if (parentType) {
      if (!p || p.type !== parentType) return Response.json({ message: `A ${TYPE_LABEL[type]} must be added under a ${TYPE_LABEL[parentType]}.` }, { status: 400 });
      if (["removed", "legacy"].includes(p.status)) return Response.json({ message: `That ${TYPE_LABEL[parentType]} is no longer in use.` }, { status: 400 });
    } else if (p?.type === "state") {
      return Response.json({ message: "Only a Zone can be added under a State." }, { status: 400 });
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
