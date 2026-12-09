import { NextResponse } from "next/server";
import { CALLER_MEMBER_MESSAGE } from "@/lib/contactManagedBy";

const NO_STORE = { "Cache-Control": "no-store" };

// POST /api/zone-contacts/remove-temporary — RETIRED. A Temporary Caller only ever holds Member contacts, and Member contacts
// are assigned and removed by an Admin only (lib/contactManagedBy), so a Permanent Caller can no longer take them back here.
export async function POST() {
  return NextResponse.json({ message: CALLER_MEMBER_MESSAGE }, { status: 403, headers: NO_STORE });
}
