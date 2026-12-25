import { createHash, timingSafeEqual } from "crypto";

// Read-only monitoring access for the Personal App's Overview page — server to server, by one shared key.
//
// The key is OVERVIEW_API_KEY (set in the hosting panel, never in the repo). It is sent in the
// "Authorization: Bearer <key>" header (or "x-overview-key"), never in the address, so it does not land in
// access logs. It is compared in constant time (both sides hashed first, so their lengths never leak).
// With no key configured (or one shorter than 32 characters) the integration stays OFF: every call is
// refused with 503 and nothing is read. The key opens only the /api/integration/* routes, which only read.
const MIN_KEY_LENGTH = 32;

const digest = (s) => createHash("sha256").update(String(s), "utf8").digest();

/** { ok: true } when the request carries the configured key; otherwise { ok: false, status, message }. */
export function checkIntegrationKey(req) {
  const expected = String(process.env.OVERVIEW_API_KEY || "");
  if (expected.length < MIN_KEY_LENGTH) {
    return { ok: false, status: 503, message: "The Overview integration is not enabled on this server." };
  }
  const auth = req.headers.get("authorization") || "";
  const given = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : String(req.headers.get("x-overview-key") || "").trim();
  if (!given || !timingSafeEqual(digest(given), digest(expected))) {
    return { ok: false, status: 401, message: "Unauthorized" };
  }
  return { ok: true };
}
