// Single source of truth for the Contacts status buckets (Pending / Done /
// Assigned / Pool), so the admin dashboard counts, the contacts list, and
// Distribute can never disagree on what each one means.
//
// `contacts` has no status column — everything is derived from two
// independent fields: `is_completed` (has this person been called) and
// `assigned_to_user_id` (who currently owns it). "Pool" must require BOTH
// unfinished AND unassigned — a Done contact whose caller was removed
// (single-row unassign, or the caller's account being deleted) is not
// "waiting to be worked", it's just done, so it must not count as pool.
// This matches what was already the operational definition everywhere a
// contact actually gets picked up — src/app/api/workspace/claim/route.js,
// src/app/api/workspace/topup/route.js, src/app/api/assignment-rules/route.js
// — only the dashboard counters and Distribute's own filter had drifted to
// the looser `assigned_to_user_id IS NULL` (no completion check).
// One status, or a comma-separated list (any of them — the Zone Contacts checkbox dropdown).
export function statusWhere(status, alias = "c") {
  const list = [...new Set(String(status ?? "").split(",").map((x) => x.trim()).filter(Boolean))];
  if (list.length > 1) {
    const parts = list.map((x) => statusWhereOne(x, alias)).filter(Boolean);
    return parts.length ? `(${parts.map((x) => `(${x})`).join(" OR ")})` : null;
  }
  return statusWhereOne(list[0], alias);
}
function statusWhereOne(status, alias = "c") {
  switch (status) {
    case "pending": return `${alias}.is_completed = 0`;
    case "done": return `${alias}.is_completed = 1`;
    case "assigned": return `${alias}.assigned_to_user_id IS NOT NULL`;
    case "pool": return `${alias}.assigned_to_user_id IS NULL AND ${alias}.is_completed = 0`;
    // Not assigned to anyone, whatever the Worker Status (Done included) — Zone Contacts' assignment filter.
    case "unassigned": return `${alias}.assigned_to_user_id IS NULL`;
    default: return null;
  }
}
