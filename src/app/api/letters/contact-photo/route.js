import { NextResponse } from "next/server";
import { letterSession } from "@/lib/letters";
import { query } from "@/lib/db";
import { normalizeIndianMobile } from "@/lib/phoneLinks";
import { contactPhotoMap } from "@/lib/contactPhotos";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store" };

// CONTACT PHOTO for a person in an Announcement Letter table (v0.1.748). Contact Page is the single source of truth: the
// photo is the contact's registered profile photo (its own photo, else its linked Worker's — the Contact List's rule), found
// by the registered phone number. Nothing is created or copied: the letter saves only the contact id, and the photo is read
// live from the contact every time (editor preview and PDF).
//
// GET  ?phone=9876543210[&name=…] → { contact_id, name, phone, photo_url } — or 404 with a message when no contact has that
//      number, or { contact_id, name, photo_url: null, message } when the contact has no registered photo.
// POST { ids: [contact ids] }      → { photos: { id: photo_url | null } } — the current photo of contacts already linked.
export async function GET(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const sp = new URL(req.url).searchParams;
  const phone = normalizeIndianMobile(sp.get("phone"));
  if (!phone) return NextResponse.json({ message: "Enter a valid 10-digit mobile number." }, { status: 400, headers: noStore });
  const wanted = String(sp.get("name") || "").replace(/\s+/g, " ").trim().toLowerCase();
  // Exact registered number, in the spellings it may be stored with (uses the phone index).
  const rows = await query(
    `SELECT id, person_name, phone_number FROM contacts WHERE phone_number IN (?, ?, ?, ?) ORDER BY id DESC LIMIT 20`,
    [phone, `91${phone}`, `+91${phone}`, `0${phone}`]
  );
  if (!rows.length) {
    return NextResponse.json({ message: `No contact found with the number ${phone} on the Contact page.` }, { status: 404, headers: noStore });
  }
  const photos = await contactPhotoMap(rows.map((r) => r.id));
  const withPhoto = rows.filter((r) => photos.get(Number(r.id)));
  // Several contacts with this number: prefer one with a photo whose name matches the row's name, then any with a photo.
  const nameOf = (r) => String(r.person_name || "").replace(/\s+/g, " ").trim().toLowerCase();
  const pick = withPhoto.find((r) => wanted && nameOf(r) === wanted) || withPhoto[0] || rows.find((r) => wanted && nameOf(r) === wanted) || rows[0];
  const url = photos.get(Number(pick.id)) || null;
  return NextResponse.json({
    contact_id: Number(pick.id), name: pick.person_name, phone, photo_url: url,
    ...(url ? {} : { message: `${pick.person_name} is on the Contact page, but no photo is registered for this contact.` }),
  }, { headers: noStore });
}

export async function POST(req) {
  const session = await letterSession();
  if (!session) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 2000);
  const map = await contactPhotoMap(ids);
  return NextResponse.json({ photos: Object.fromEntries(ids.map((id) => [id, map.get(id) || null])) }, { headers: noStore });
}
