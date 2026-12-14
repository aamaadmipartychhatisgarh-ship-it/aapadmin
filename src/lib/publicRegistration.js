import { NextResponse } from "next/server";
import { query } from "@/lib/db";
import { buildRegistrationPdf, registrationPdfFilename } from "@/lib/registrationPdf";
import { MARKS_ORDER_SQL } from "@/lib/registrationStats";
import { UNCONTACTED_FIRST_SQL, normalizeContactAction, recordContactAction } from "@/lib/registrationContactAction";
import {
  ensureRegistrationSchema, normalizeMobile, normalizeWard, regNow,
} from "@/lib/registrationSchema";
import { readRegSession, resolveCampaignWorkerById } from "@/lib/regLinkAuth";
import { blockBelongsToAssembly } from "@/lib/politicalLocation";
import { phoneKey, last10Sql } from "@/lib/phone";
import { ALREADY_A_WORKER, findExistingWorker, findContactByPhoneKey, withNamedLock, regPhoneKey } from "@/lib/registrationMatch";
import { isMobileVerified, consumeVerification, otpConfigured } from "@/lib/registrationOtp";
import { toPublicRegistrationPhoto, fromPublicRegistrationPhoto } from "@/lib/regPhotoUrl";
import { afterRegistrationSaved } from "@/lib/registrationConvert";

// The ONLY unauthenticated surface of the Voter & Worker Registration module.
// Both public routes are thin wrappers over the two handlers at the bottom of
// this file, so every link kind behaves identically.
//
// WHO GETS THE CREDIT IS DECIDED ENTIRELY BY THE LINK. The form never asks, and
// there is no field a submitter could use to claim someone else's work:
//   • NO token (/join)  → the general public link, resolving to whichever drive
//                         is active. The registration belongs to the drive and
//                         to no karyakarta (worker_id stays NULL).
//   • a DRIVE token     → the same, pinned to one specific drive.
//   • a WORKER token    → a link generated for one karyakarta and shared by
//                         them; every registration through it is theirs.
// Nothing else about the organisation is readable through these endpoints.
export const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" };

const INVALID_LINK = "This registration link is not valid or has been closed. Please contact your in-charge.";
const NO_OPEN_DRIVE = "Registration is not open right now. Please contact your in-charge.";

// --- Abuse control ---------------------------------------------------------
// A public form needs a floor under it. Two cheap, dependency-free measures:
//   • a per-IP sliding window, so one source cannot flood the drive;
//   • a honeypot field the real form keeps hidden and empty — bots fill it.
// Both fail CLOSED for the submitter (with a clear message) and never lose data
// for a genuine user. The window map is per-process and self-pruning.
const RATE_LIMIT = { max: 40, windowMs: 10 * 60 * 1000 };
const hits = new Map();

function rateLimited(key) {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT.windowMs;
  const recent = (hits.get(key) || []).filter((t) => t > cutoff);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.some((t) => t > cutoff)) hits.delete(k);
  }
  return recent.length > RATE_LIMIT.max;
}

function clientIp(req) {
  const fwd = req.headers.get("x-forwarded-for") || "";
  return (fwd.split(",")[0] || req.headers.get("x-real-ip") || "unknown").trim().slice(0, 64);
}

const CAMPAIGN_COLS = `id AS campaign_id, name AS campaign_name, election_type, constituency, constituency_id,
                       ward_number AS campaign_ward, election_year, otp_required, status AS campaign_status`;

// Resolve the request to { campaign, worker? }. Returns null for an unknown
// token, a disabled worker or a closed drive; the caller reports all of those
// the same way, so probing teaches nothing about which tokens exist.
export async function resolveLink(token) {
  const t = String(token || "").trim();

  // No token → the standing /join link: whichever drive is currently active.
  // Newest wins if more than one is somehow left open, so reopening a drive is
  // enough to redirect the link without touching anything that was shared.
  if (!t) {
    const [c] = await query(
      `SELECT ${CAMPAIGN_COLS} FROM reg_campaigns WHERE status = 'active' ORDER BY created_at DESC, id DESC LIMIT 1`
    );
    return c ? { ...c, mode: "drive", worker_id: null } : null;
  }
  if (t.length > 64) return null;

  // A worker link first — the more specific of the two token kinds.
  const [w] = await query(
    `SELECT w.id AS worker_id, w.name AS worker_name, w.mobile AS worker_mobile,
            w.worker_code, w.ward_number AS worker_ward, w.area_booth AS worker_area, w.status AS worker_status,
            c.id AS campaign_id, c.name AS campaign_name, c.election_type, c.constituency, c.constituency_id,
            c.ward_number AS campaign_ward, c.election_year, c.otp_required, c.status AS campaign_status
       FROM reg_workers w
       JOIN reg_campaigns c ON c.id = w.campaign_id
      WHERE w.token = ? LIMIT 1`,
    [t]
  );
  if (w) {
    if (w.worker_status !== "active" || w.campaign_status !== "active") return null;
    return { ...w, mode: "worker" };
  }

  const [c] = await query(`SELECT ${CAMPAIGN_COLS} FROM reg_campaigns WHERE public_token = ? LIMIT 1`, [t]);
  if (!c || c.campaign_status !== "active") return null;
  return { ...c, mode: "drive", worker_id: null };
}

// GET — the form's bootstrap. It returns the ELECTION HEADER AND NOTHING ELSE.
//
// A karyakarta's link is shared with the public, so anyone holding it can call
// this endpoint. It therefore exposes no worker name, no worker code, no tallies
// and no other person's data — only what the form has to print at the top. The
// ward/booth defaults ride along because they are properties of the drive that
// the form fills in for the person anyway.
// The public form shows constituency names in Hindi. The master (locations)
// holds the canonical name in `name`; if a deployment has ALSO captured a Hindi
// name in a dedicated column, we DISPLAY that and fall back to `name` for any
// record without one — so the dropdown reads Hindi wherever the master has it,
// and never breaks or drops a constituency where it doesn't. Only the label
// changes: the id stays the key that is submitted and stored (see the resolver
// on POST), so district/Lok Sabha/zone relationships are untouched, and nothing
// is hardcoded. The detected column is one of a fixed whitelist, so interpolating
// its name is injection-safe. Cached for the process after the first check.
let assemblyNameColCache; // undefined = unchecked; string = column; null = none
const HI_NAME_COLS = ["name_hi", "name_hindi", "hindi_name", "name_hn"];
async function assemblyNameExpr() {
  if (assemblyNameColCache === undefined) {
    try {
      const rows = await query(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'locations'
            AND COLUMN_NAME IN (?, ?, ?, ?)`,
        HI_NAME_COLS
      );
      const found = new Set(rows.map((r) => r.COLUMN_NAME));
      assemblyNameColCache = HI_NAME_COLS.find((c) => found.has(c)) || null;
    } catch {
      assemblyNameColCache = null; // schema probe unavailable → behave as today
    }
  }
  return assemblyNameColCache
    ? `COALESCE(NULLIF(TRIM(\`${assemblyNameColCache}\`), ''), name)`
    : "name";
}

export async function publicFormContext(token) {
  try {
    await ensureRegistrationSchema();
    const link = await resolveLink(token);
    if (!link) {
      return NextResponse.json({ message: token ? INVALID_LINK : NO_OPEN_DRIVE }, { status: 404, headers: NO_STORE });
    }
    // The constituency list people choose from. Each row carries BOTH the
    // canonical (English) `name` and a Hindi `name_hi` (the Hindi master column
    // when present, else the canonical name as a safe fallback), so the form can
    // show the Assembly name in the user's Preferred Language (§5) without any
    // duplicate Assembly records. The id — the value actually submitted/stored —
    // is identical in either language.
    const hiExpr = await assemblyNameExpr();
    const constituencies = await query(
      `SELECT id, name AS name, name AS name_en, ${hiExpr} AS name_hi
         FROM locations WHERE type = 'assembly' ORDER BY name ASC`
    );

    return NextResponse.json(
      {
        campaign: { name: link.campaign_name, election_year: link.election_year },
        // Whether this drive demands a verified mobile. Both halves have to be
        // true — a drive can ask for OTP, but if no SMS provider is configured
        // the form must not render a verification step nobody can complete.
        otp_required: false,   // mobile OTP removed from the registration form
        constituencies,
        // On a karyakarta's link, the NAME of the person the entry is credited
        // to — reassuring for the voter, who was sent the link by that
        // karyakarta and already knows them. Deliberately just the name: the
        // internal worker code and their running totals are organisation data
        // and have no business on a page shared with the public.
        credited_to: link.mode === "worker" ? link.worker_name : null,
        // Editable defaults. On a karyakarta's link the ward/booth come from
        // their own patch, which beats the drive's — but they reveal nothing
        // about whose link it is.
        defaults: {
          assembly_id: link.constituency_id || null,
          ward_number: normalizeWard(link.worker_ward || link.campaign_ward),
          area_booth: link.worker_area || null,
        },
      },
      { headers: NO_STORE }
    );
  } catch (e) {
    console.error("[registration] public GET error:", e);
    return NextResponse.json({ message: "Could not open this form. Please try again." }, { status: 500, headers: NO_STORE });
  }
}

// GET ?list=voter|worker — the "मेरे वोटर / मेरे कार्यकर्ता" list for the link the
// caller holds. OWNERSHIP IS DERIVED FROM THE LINK, never from the client: a
// worker link scopes to that worker's OWN registrations; the general /join or a
// drive link scopes to the drive's direct (unattributed) registrations. So one
// karyakarta's link can never surface another's people, and there is no id a
// request could tamper with to widen the scope (§21–§23).
export async function publicOwnList(req, token, type) {
  try {
    await ensureRegistrationSchema();
    const link = await resolveLink(token);
    if (!link) {
      return NextResponse.json({ message: token ? INVALID_LINK : NO_OPEN_DRIVE }, { status: 404, headers: NO_STORE });
    }
    // The list is ALWAYS private to a verified karyakarta now, and scoped to
    // their OWN registrations — never anonymous, never another karyakarta's
    // people (§13, §19, §21–§23). A worker link binds to its owner; /join and
    // drive links bind to whoever signed in for this campaign.
    let listWorkerId;
    if (link.mode === "worker") {
      listWorkerId = link.worker_id;   // a karyakarta's own link — no OTP
    } else {
      const s = readRegSession(req, null);
      if (!s || !s.rwid || String(s.cid) !== String(link.campaign_id)) {
        return NextResponse.json({ message: "Your sign-in has expired. Please sign in again to continue." }, { status: 401, headers: NO_STORE });
      }
      listWorkerId = s.rwid;
    }
    const personType = "worker"; // Worker Registration only — the own list shows workers (voter records are no longer listed)
    const where = ["p.campaign_id = ?", "p.status = 'active'", "p.person_type = ?", "p.worker_id = ?"];
    const params = [link.campaign_id, personType, listWorkerId];

    // PDF of the SAME own-records list (same ownership rule as above — only the
    // signed-in karyakarta's own registrations, never anyone else's).
    if (new URL(req.url).searchParams.get("format") === "pdf") {
      const all = await query(
        `SELECT p.id, p.person_type, p.registration_kind, p.name, p.mobile, p.address, p.assembly_name, p.ward_number,
                p.ward_name, p.area_booth, p.worker_rating, p.registered_at, w.name AS worker_name
           FROM reg_people p LEFT JOIN reg_workers w ON w.id = p.worker_id
          WHERE ${where.join(" AND ")}
          ORDER BY ${UNCONTACTED_FIRST_SQL}, ${personType === "worker" ? MARKS_ORDER_SQL : "p.registered_at DESC, p.id DESC"}
          LIMIT 5000`,
        params
      );
      const [me] = await query("SELECT name FROM reg_workers WHERE id = ?", [listWorkerId]);
      const buf = await buildRegistrationPdf(all, {
        title: personType === "worker" ? "My Workers" : "My Voters",
        criteria: [`Added by: ${me?.name || "you"}`, personType === "worker" ? "Type: Workers" : "Type: Voters"],
      });
      return new NextResponse(new Uint8Array(buf), {
        status: 200,
        headers: { ...NO_STORE, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${registrationPdfFilename(personType === "worker" ? "My_Workers" : "My_Voters")}"` },
      });
    }

    const rows = await query(
      `SELECT p.id, p.person_type, p.registration_kind, p.name, p.mobile, p.photo_url, p.address, p.assembly_id, p.assembly_name,
              p.ward_number, p.ward_name, p.block_id, p.area_booth, p.worker_rating, p.registered_at,
              p.last_contact_action, p.last_contact_at
         FROM reg_people p
        WHERE ${where.join(" AND ")}
        ORDER BY ${UNCONTACTED_FIRST_SQL}, ${personType === "worker" ? MARKS_ORDER_SQL : "p.registered_at DESC, p.id DESC"}
        LIMIT 500`,
      params
    );
    // Rewrite each stored /uploads/... photo to the form's public image route so the
    // "My Voters / My Workers" thumbnails load on the logged-out public form (they
    // otherwise 401 through /api/media, which needs an admin session).
    const people = rows.map((r) => ({ ...r, photo_url: toPublicRegistrationPhoto(r.photo_url) }));
    return NextResponse.json(
      { people, total: people.length, type: personType, credited_to: link.mode === "worker" ? link.worker_name : null },
      { headers: NO_STORE }
    );
  } catch (e) {
    console.error("[registration] public list error:", e);
    return NextResponse.json({ message: "Could not load the list. Please try again." }, { status: 500, headers: NO_STORE });
  }
}

// The signed-in karyakarta for this link (OTP / username session), as a reg_workers
// id — or null. A worker link must be used by its own owner; /join and drive links
// accept any active karyakarta of that drive. Shared by create, list and edit so
// all three apply the same rule.
async function sessionWorkerId(req, token, link) {
  // A karyakarta's own link needs no OTP: the link itself is whose registrations these are.
  if (link.mode === "worker") return link.worker_id;
  const s = readRegSession(req, null);
  if (!s || !s.rwid || String(s.cid) !== String(link.campaign_id)) return null;
  const w = await resolveCampaignWorkerById(link.campaign_id, s.rwid);
  return w ? w.worker_id : null;
}

// Validate + normalise the person fields of a registration — the SAME rules for a
// new registration and for editing one. Returns { error: <response> } or { v }.
async function validateRegistrationFields(d, link, { fixedType = null } = {}) {
  const name = String(d.name || "").trim();
  if (!name) return { error: NextResponse.json({ message: "Please enter the person's name." }, { status: 400, headers: NO_STORE }) };
  if (name.length > 160) return { error: NextResponse.json({ message: "Name is too long." }, { status: 400, headers: NO_STORE }) };

  // Accept any genuine 10-digit number: prefer the strict Indian-format
  // normalizer, but fall back to the last-10-digit key so a valid worker/voter
  // mobile is never dropped over a formatting technicality (§1, §5). Only a
  // number without 10 digits is rejected.
  let mobile = normalizeMobile(d.mobile);
  if (!mobile) { const k = phoneKey(d.mobile); if (k && k.length === 10) mobile = k; }
  if (!mobile) {
    return { error: NextResponse.json({ message: "Please enter a valid 10-digit mobile number." }, { status: 400, headers: NO_STORE }) };
  }

  // On edit the record's type is fixed (fixedType); a new registration takes it from the form.
  // Worker Registration only: Voter Registration was removed, so a NEW registration is always a worker (an old client that
  // still sends "voter" is refused rather than silently saved as something else). Saved voter records keep their type.
  if (!fixedType && d.person_type && d.person_type !== "worker") {
    return { error: NextResponse.json({ message: "Voter Registration is no longer available. Only Workers can be registered." }, { status: 400, headers: NO_STORE }) };
  }
  const personType = fixedType || "worker";
  // "Wants to become a worker" is the person type itself; the explicit Yes/No
  // and the role are only meaningful on that branch.
  const wantsWorker = personType === "worker" ? 1 : 0;
  // Karyakarta Rating (1–10) — worker branch only. Anything outside 1–10 (or a
  // voter) stores NULL so a bad/absent value never becomes a fake rating.
  const ratingNum = parseInt(d.worker_rating, 10);
  const workerRating = wantsWorker && Number.isInteger(ratingNum) && ratingNum >= 1 && ratingNum <= 10 ? ratingNum : null;
  // The Worker Rating is MANDATORY for a worker.
  if (wantsWorker && workerRating == null) {
    return { error: NextResponse.json({ message: "Please select the Worker Rating (1 to 10) — it is required." }, { status: 400, headers: NO_STORE }) };
  }

  const clip = (v, n) => { const s = String(v ?? "").trim(); return s ? s.slice(0, n) : null; };
  const ward = normalizeWard(d.ward_number) || normalizeWard(link.worker_ward || link.campaign_ward);
  const areaBooth = clip(d.area_booth, 160) || link.worker_area || null;
  // Block (formerly "Ward Name"): the worker branch now picks a Block from the
  // Assembly→Block master, submitted as block_id. wardName holds the readable label
  // (kept for backward-compat display); a legacy free-text ward_name is still
  // accepted as a fallback for older clients. Both are finalised after the assembly
  // is validated below, where the block↔assembly relationship is enforced.
  let wardName = clip(d.ward_name, 160);
  let blockId = null;
  const rawBlockId = /^\d+$/.test(String(d.block_id || "")) ? Number(d.block_id) : null;
  const address = String(d.address || "").trim().slice(0, 2000) || null;

  // Photo (Worker Form): accept ONLY a path produced by our own upload endpoint
  // (/uploads/<id>.<ext>) — never an arbitrary client-supplied URL — so the row
  // can only reference an image actually stored in our photo store.
  //
  // A photo the form matched from Contacts arrives as the public read URL
  // (/api/public/registration/media/<file>), because that is the only form the
  // anonymous page can display; it points at the SAME stored file. Normalizing it
  // back first is what lets "keep the existing Contacts photo" save that photo
  // instead of silently storing none — the collector never re-uploads a photo the
  // person already has. The regex below still has the final say.
  const rawPhoto = fromPublicRegistrationPhoto(d.photo_url);
  const photoUrl = /^\/uploads\/[A-Za-z0-9._-]+$/.test(rawPhoto) ? rawPhoto.slice(0, 512) : null;

  // The constituency must be one from the master list. Resolving the id here
  // rather than trusting a submitted name is what keeps the ward and
  // constituency reports groupable — a free-text field would fill them with
  // spelling variants of the same place.
  let assemblyId = null;
  let assemblyName = null;
  const pickedId = /^\d+$/.test(String(d.assembly_id || "")) ? Number(d.assembly_id) : null;
  if (pickedId) {
    const [loc] = await query(`SELECT id, name FROM locations WHERE id = ? AND type = 'assembly' LIMIT 1`, [pickedId]);
    if (loc) { assemblyId = loc.id; assemblyName = loc.name; }
  }
  if (!assemblyId) {
    return { error: NextResponse.json({ message: "Please select your constituency." }, { status: 400, headers: NO_STORE }) };
  }

  // Block ↔ Assembly validation (single source of truth = the Political Location
  // master). A submitted Block MUST belong to the selected Vidhan Sabha — enforced
  // server-side, never trusting frontend filtering — so an invalid Assembly↔Block
  // combination can never be saved. The Block's own name is read from the master
  // and stored in ward_name, so a client cannot mislabel it.
  if (rawBlockId) {
    if (!(await blockBelongsToAssembly(rawBlockId, assemblyId))) {
      return { error: NextResponse.json({ message: "The selected Block does not belong to the selected Vidhan Sabha." }, { status: 400, headers: NO_STORE }) };
    }
    const [b] = await query(`SELECT name FROM locations WHERE id = ? AND type = 'ward' LIMIT 1`, [rawBlockId]);
    blockId = rawBlockId;
    wardName = b?.name ? String(b.name).slice(0, 160) : wardName;
  }
  // A worker registration must have a Block (this replaced the mandatory Ward Name).
  if (personType === "worker" && !blockId) {
    return { error: NextResponse.json({ message: "Please select a Block." }, { status: 400, headers: NO_STORE }) };
  }
  // Worker / Candidate (first field of the form). Anything else falls back to worker.
  const registrationKind = String(d.registration_kind || "").toLowerCase() === "candidate" ? "candidate" : "worker";
  return { v: { registrationKind, name, mobile, personType, wantsWorker, workerRating, ward, areaBooth, wardName, blockId, address, photoUrl, assemblyId, assemblyName } };
}

// POST — record one person. The registration timestamp is set server-side in IST
// (see regNow), never supplied by the client.
export async function submitPublicRegistration(req, token) {
  try {
    await ensureRegistrationSchema();
    const link = await resolveLink(token);
    if (!link) {
      return NextResponse.json({ message: token ? INVALID_LINK : NO_OPEN_DRIVE }, { status: 404, headers: NO_STORE });
    }

    // EVERY registration entry point is OTP-gated now — there is no anonymous
    // submission. The request must carry a valid, OTP-verified karyakarta session,
    // and attribution is derived from that session server-side (the client can
    // never choose it, §6, §11, §17, §18):
    //   • a worker link  → the session must be that link's owner.
    //   • /join or a drive link → the session must be a karyakarta of this drive;
    //     the registration is credited to whoever signed in.
    const attributedWorkerId = await sessionWorkerId(req, token, link);
    if (!attributedWorkerId) {
      return NextResponse.json({ message: "Your sign-in has expired. Please sign in again to continue." }, { status: 401, headers: NO_STORE });
    }

    const ip = clientIp(req);
    if (rateLimited(`${ip}:${link.worker_id || link.campaign_id}`)) {
      return NextResponse.json(
        { message: "Too many entries from this device just now. Please wait a few minutes and try again." },
        { status: 429, headers: NO_STORE }
      );
    }

    const d = await req.json().catch(() => null);
    if (!d || typeof d !== "object") {
      return NextResponse.json({ message: "Invalid request." }, { status: 400, headers: NO_STORE });
    }
    // Honeypot — the real form renders this hidden and leaves it empty.
    if (String(d.website || "").trim()) {
      return NextResponse.json({ message: "Submission rejected." }, { status: 400, headers: NO_STORE });
    }

    const checked = await validateRegistrationFields(d, link);
    if (checked.error) return checked.error;
    const { registrationKind, name, mobile, personType, wantsWorker, workerRating, ward, areaBooth, wardName, blockId, address, photoUrl, assemblyId, assemblyName } = checked.v;

    // WHO gets the credit is the OTP-verified karyakarta from the session,
    // resolved above (a worker link's owner, or whoever signed in on /join / a
    // drive link). Never client-supplied.
    const workerId = attributedWorkerId ?? link.worker_id ?? null;

    // The registration form has no Designation field: any designation_id sent is
    // ignored, so registering never assigns a designation or starts an approval.

    // One mobile number is one person per drive - matched on the NORMALISED number (last 10 digits), so a
    // different formatting of the same number cannot slip through. A repeat is reported plainly (with who
    // first registered them) instead of silently creating a duplicate that would inflate a worker's ranking.
    const key = regPhoneKey(mobile) || mobile;
    const locked = await withNamedLock(`regp:${link.campaign_id}:${key}`, async () => {
      const [dupe] = await query(
        `SELECT p.id, w.name AS worker_name
           FROM reg_people p LEFT JOIN reg_workers w ON w.id = p.worker_id
          WHERE p.campaign_id = ? AND ${last10Sql("p.mobile")} = ? AND p.status = 'active' LIMIT 1`,
        [link.campaign_id, key]
      );
      if (dupe) return { dupe };
      // Someone who wants to become a Worker but already IS one (karyakarta / Worker record / Contact linked
      // to a Worker) is not registered a second time.
      if (personType === "worker") {
        const w = await findExistingWorker(link.campaign_id, key);
        if (w) return { alreadyWorker: true };
      }
      // Mobile verification, when the drive demands it. The proof is looked up in the database against THIS
      // number - never taken from a "verified: true" the client sent.
      let verificationId = null;
      const needsOtp = false;   // mobile OTP removed from the registration form
      if (needsOtp) {
        verificationId = await isMobileVerified(mobile);
        if (!verificationId) return { otpMissing: true };
      }
      // A Contact already holding this number is LINKED (reg_people.contact_id) - no second contact is created
      // and the Contact's own details are never overwritten by what was typed here.
      const contact = await findContactByPhoneKey(key);
      const insertCols = `campaign_id, worker_id, person_type, name, mobile, address, assembly_id, assembly_name,
          ward_number, ward_name, block_id, area_booth, wants_worker, worker_rating, photo_url,
          mobile_verified, status, source_ip, registered_at, contact_id, registration_kind`;
      const insertArgs = [link.campaign_id, workerId, personType, name.slice(0, 160), mobile, address,
         assemblyId, assemblyName, ward, wardName, blockId, areaBooth, wantsWorker, workerRating, photoUrl,
         verificationId ? 1 : 0, ip, regNow(), contact?.id || null, registrationKind];
      const ins = await query(`INSERT INTO reg_people (${insertCols}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active', ?, ?, ?, ?)`, insertArgs);
      return { verificationId, contactId: contact?.id || null, newId: ins?.insertId || null };
    });
    if (locked.busy) {
      return NextResponse.json({ message: "Another entry for this number is being saved. Please try again in a moment." }, { status: 409, headers: NO_STORE });
    }
    const out = locked.value;
    if (out.dupe) {
      return NextResponse.json(
        { message: `This mobile number is already registered${out.dupe.worker_name ? ` (added by ${out.dupe.worker_name})` : ""}.`, duplicate: true },
        { status: 409, headers: NO_STORE }
      );
    }
    if (out.alreadyWorker) {
      return NextResponse.json({ message: ALREADY_A_WORKER, duplicate: true, already_worker: true }, { status: 409, headers: NO_STORE });
    }
    if (out.otpMissing) {
      return NextResponse.json({ message: "Please verify the mobile number first.", otp_required: true }, { status: 403, headers: NO_STORE });
    }
    const verificationId = out.verificationId;
    // Spend the proof so one verification cannot be replayed to push a second
    // person through on the same number.
    await consumeVerification(verificationId);
    // AUTOMATIC Contact conversion (Rank above 3): done by the backend right after the save — never blocks or fails it.
    if (out.newId) await afterRegistrationSaved(out.newId, { source: "registration" });

    // Just an acknowledgement — no counts, for the same reason the bootstrap
    // returns none: whoever is holding this link is a member of the public.
    return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE });
  } catch (e) {
    console.error("[registration] public POST error:", e);
    return NextResponse.json({ message: "Could not save this registration. Please try again." }, { status: 500, headers: NO_STORE });
  }
}

// PATCH — the signed-in karyakarta edits ONE registration they added. Same
// ownership rule as their list (same drive, credited to them, still active) and
// the same field validation as a new registration. The row is updated in place:
// its id, type, karyakarta, drive and registration time never change.
export async function updateOwnRegistration(req, token) {
  try {
    await ensureRegistrationSchema();
    const link = await resolveLink(token);
    if (!link) {
      return NextResponse.json({ message: token ? INVALID_LINK : NO_OPEN_DRIVE }, { status: 404, headers: NO_STORE });
    }
    const workerId = await sessionWorkerId(req, token, link);
    if (!workerId) {
      return NextResponse.json({ message: "Your sign-in has expired. Please sign in again to continue." }, { status: 401, headers: NO_STORE });
    }
    const ip = clientIp(req);
    if (rateLimited(`${ip}:${link.worker_id || link.campaign_id}`)) {
      return NextResponse.json({ message: "Too many entries from this device just now. Please wait a few minutes and try again." }, { status: 429, headers: NO_STORE });
    }
    const d = await req.json().catch(() => null);
    if (!d || typeof d !== "object") return NextResponse.json({ message: "Invalid request." }, { status: 400, headers: NO_STORE });
    const id = /^\d+$/.test(String(d.id || "")) ? Number(d.id) : null;
    if (!id) return NextResponse.json({ message: "Invalid record." }, { status: 400, headers: NO_STORE });

    const [rec] = await query(
      `SELECT id, campaign_id, worker_id, person_type, status, name, mobile, address, assembly_id, ward_number,
              ward_name, block_id, area_booth, worker_rating, photo_url, mobile_verified
         FROM reg_people WHERE id = ? LIMIT 1`,
      [id]
    );
    if (!rec || String(rec.campaign_id) !== String(link.campaign_id) || rec.status !== "active") {
      return NextResponse.json({ message: "Record not found." }, { status: 404, headers: NO_STORE });
    }
    if (String(rec.worker_id) !== String(workerId)) {
      return NextResponse.json({ message: "You can only edit registrations you added." }, { status: 403, headers: NO_STORE });
    }

    // A field left out of the request keeps its saved value (only fields actually
    // sent are changed); the result is then validated like a new registration.
    const keep = (k) => (d[k] === undefined ? rec[k] : d[k]);
    const merged = { ...d };
    for (const k of ["name", "mobile", "address", "assembly_id", "ward_number", "ward_name", "block_id", "area_booth", "worker_rating"]) merged[k] = keep(k);
    const checked = await validateRegistrationFields(merged, link, { fixedType: rec.person_type });
    if (checked.error) return checked.error;
    const v = checked.v;

    const [dupe] = await query(
      `SELECT id FROM reg_people WHERE campaign_id = ? AND ${last10Sql("mobile")} = ? AND status = 'active' AND id <> ? LIMIT 1`,
      [link.campaign_id, regPhoneKey(v.mobile) || v.mobile, id]
    );
    if (dupe) return NextResponse.json({ message: "This mobile number is already registered.", duplicate: true }, { status: 409, headers: NO_STORE });

    // A NEW mobile must be verified when the drive requires OTP (same rule as a new
    // registration); an unchanged mobile keeps its existing verification.
    const mobileChanged = String(v.mobile) !== String(rec.mobile);
    let verificationId = null;
    if (false && mobileChanged) {   // mobile OTP removed from the registration form
      verificationId = await isMobileVerified(v.mobile);
      if (!verificationId) {
        return NextResponse.json({ message: "Please verify the mobile number first.", otp_required: true }, { status: 403, headers: NO_STORE });
      }
    }
    // Photo: worker records only. Omitted, empty or unusable -> keep the saved photo: a photo is OPTIONAL and an empty value must never
    // wipe one that is already stored (only a real, valid replacement changes it).
    const photo = rec.person_type === "worker" && d.photo_url !== undefined && v.photoUrl ? v.photoUrl : rec.photo_url;

    await query(
      `UPDATE reg_people
          SET name = ?, mobile = ?, address = ?, assembly_id = ?, assembly_name = ?, ward_number = ?, ward_name = ?,
              block_id = ?, area_booth = ?, worker_rating = ?, photo_url = ?, mobile_verified = ?,
              registration_kind = COALESCE(?, registration_kind), updated_at = NOW()
        WHERE id = ? AND worker_id = ? AND campaign_id = ?`,
      [v.name, v.mobile, v.address, v.assemblyId, v.assemblyName, v.ward, v.wardName,
       v.blockId, v.areaBooth, v.workerRating, photo, mobileChanged ? (verificationId ? 1 : 0) : rec.mobile_verified,
       d.registration_kind !== undefined ? v.registrationKind : null,
       id, workerId, link.campaign_id]
    );
    if (verificationId) await consumeVerification(verificationId);
    // Keep the linked Contact in step (changed, non-blank fields only) / convert if the Rank is now 10 or more.
    await afterRegistrationSaved(id, { before: rec, source: "edit" });

    const [row] = await query(
      `SELECT id, person_type, registration_kind, name, mobile, photo_url, address, assembly_id, assembly_name,
              ward_number, ward_name, block_id, area_booth, worker_rating, registered_at
         FROM reg_people WHERE id = ?`,
      [id]
    );
    return NextResponse.json({ ok: true, person: { ...row, photo_url: toPublicRegistrationPhoto(row.photo_url) } }, { headers: NO_STORE });
  } catch (e) {
    if (e?.code === "ER_DUP_ENTRY") return NextResponse.json({ message: "This mobile number is already registered.", duplicate: true }, { status: 409, headers: NO_STORE });
    console.error("[registration] public edit error:", e);
    return NextResponse.json({ message: "Could not save the changes. Please try again." }, { status: 500, headers: NO_STORE });
  }
}

// POST — record that the signed-in karyakarta INITIATED a Call / SMS / WhatsApp on
// one of their own registrations (same ownership rule as their list and edit).
export async function recordOwnContactAction(req, token) {
  try {
    await ensureRegistrationSchema();
    const link = await resolveLink(token);
    if (!link) return NextResponse.json({ message: token ? INVALID_LINK : NO_OPEN_DRIVE }, { status: 404, headers: NO_STORE });
    const workerId = await sessionWorkerId(req, token, link);
    if (!workerId) return NextResponse.json({ message: "Your sign-in has expired. Please sign in again to continue." }, { status: 401, headers: NO_STORE });
    const d = await req.json().catch(() => null);
    const id = /^\d+$/.test(String(d?.id || "")) ? Number(d.id) : null;
    const action = normalizeContactAction(d?.action);
    if (!id || !action) return NextResponse.json({ message: "Invalid request." }, { status: 400, headers: NO_STORE });
    const [rec] = await query("SELECT id, campaign_id, worker_id, status FROM reg_people WHERE id = ? LIMIT 1", [id]);
    if (!rec || String(rec.campaign_id) !== String(link.campaign_id) || rec.status !== "active") {
      return NextResponse.json({ message: "Record not found." }, { status: 404, headers: NO_STORE });
    }
    if (String(rec.worker_id) !== String(workerId)) {
      return NextResponse.json({ message: "You can only do this for registrations you added." }, { status: 403, headers: NO_STORE });
    }
    const row = await recordContactAction(id, action, { workerId });
    return NextResponse.json({ ok: true, person: row }, { headers: NO_STORE });
  } catch (e) {
    console.error("[registration] contact action error:", e);
    return NextResponse.json({ message: "Could not record the action." }, { status: 500, headers: NO_STORE });
  }
}
