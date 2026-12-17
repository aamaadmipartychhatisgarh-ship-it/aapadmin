import { NextResponse as Response } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/permissions";
import { pageAllowed } from "@/lib/pageAccess";
import { query } from "@/lib/db";
import { ensureLocationSortOrder, locationOrderSql, nextLokSabhaSortOrder } from "@/lib/locationOrder";
import { ensureAssemblyCategoryColumn } from "@/lib/assemblyCategory";
import { ensureBlockColumns } from "@/lib/politicalLocation";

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
    // Fetch all assemblies under a Lok Sabha (2 levels: lok_sabha → district → assembly).
    const assembliesOfLokSabha = searchParams.get("assemblies_of_lok_sabha");

    // Every assembly under a Zone (zone → lok_sabha → district → assembly).
    const assembliesOfZone = searchParams.get("assemblies_of_zone");
    if (assembliesOfZone) {
      const rows = await query(
        `SELECT a.id, a.type, a.name, a.parent_id
           FROM locations a
           JOIN locations d ON d.id = a.parent_id AND d.type = 'district'
           JOIN locations ls ON ls.id = d.parent_id AND ls.type = 'lok_sabha'
          WHERE a.type = 'assembly' AND ls.parent_id = ?
          ORDER BY a.name ASC`,
        [assembliesOfZone]
      );
      return Response.json({ locations: rows }, { status: 200 });
    }

    if (assembliesOfLokSabha) {
      const rows = await query(
        `SELECT a.id, a.type, a.name, a.parent_id
           FROM locations a
           JOIN locations d ON d.id = a.parent_id AND d.type = 'district'
          WHERE a.type = 'assembly' AND d.parent_id = ?
          ORDER BY a.name ASC`,
        [assembliesOfLokSabha]
      );
      return Response.json({ locations: rows }, { status: 200 });
    }

    let sql = `SELECT id, type, name, parent_id, sort_order${hasCategory ? ", reservation_category" : ""} FROM locations WHERE 1=1`;
    const params = [];

    if (type) {
      sql += " AND type = ?";
      params.push(type);
    }

    if (parentId) {
      sql += " AND parent_id = ?";
      params.push(parentId);
    }
    // A Block removed in Master Data (status 'removed') is hidden from every dropdown; contacts keep it.
    if (type === "ward" || parentId) {
      await ensureBlockColumns();
      sql += " AND COALESCE(status,'active') <> 'removed'";
    }

    const allRows = searchParams.get("all");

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

    const { type, name, parent_id } = await req.json();

    if (!type || !name) {
      return Response.json({ message: "Type and name are required" }, { status: 400 });
    }

    await ensureLocationSortOrder();
    // A new Lok Sabha joins the END of the master sequence (never re-sorted
    // alphabetically). Other types leave sort_order NULL and keep name ordering.
    const sortOrder = type === "lok_sabha" ? await nextLokSabhaSortOrder() : null;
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
