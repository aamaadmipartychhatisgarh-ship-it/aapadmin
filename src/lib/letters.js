import { query } from "@/lib/db";
import zlib from "zlib";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import { userCanAccessPageKey } from "@/lib/pageAccess";
import { docHeadline } from "@/lib/letterTemplates";

// Announcement / letterhead documents (page "Announcement", key announcement_letters). Saved documents are kept as JSON so
// any template / custom form can be stored without schema changes; the default letterhead (party name, address, footer,
// symbol) is one shared settings row that new documents start from. Tables are created lazily and only ever added to.
export const LETTER_PAGE_KEY = "announcement_letters";
export const MAX_DOC_BYTES = 12 * 1024 * 1024;  // photos, signature, header images are embedded as data URLs (resized on upload)

let ready;
export function ensureLetterTables() {
  if (!ready) {
    ready = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS letter_docs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        template VARCHAR(40) NOT NULL DEFAULT 'announcement',
        data MEDIUMTEXT NOT NULL,
        created_by_user_id INT NULL,
        updated_by_user_id INT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_letter_docs_updated (updated_at)
      ) DEFAULT CHARSET=utf8mb4`);
      // DRAFT / FINAL (added once, never dropped). NULL = a letter saved before drafts existed → Final (it is in the register).
      const st = await query("SHOW COLUMNS FROM letter_docs LIKE 'status'");
      if (!st.length) await query("ALTER TABLE letter_docs ADD COLUMN status VARCHAR(10) NULL");
      await query(`CREATE TABLE IF NOT EXISTS letter_settings (
        id INT PRIMARY KEY,
        data MEDIUMTEXT NOT NULL,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) DEFAULT CHARSET=utf8mb4`);
      return true;
    })().catch((e) => { ready = undefined; throw e; });
  }
  return ready;
}

// Session that may use the Announcement page, or null.
export async function letterSession() {
  const session = await getServerSession(authOptions);
  if (!session?.user) return null;
  return (await userCanAccessPageKey(session, LETTER_PAGE_KEY)) ? session : null;
}

export function docTitle(doc) {
  const t = docHeadline(doc) || "Untitled";
  const n = doc?.pages?.length || 1;
  const ref = String(doc?.ref_no || "").trim();
  return `${t}${ref ? ` (${ref})` : ""}${n > 1 ? ` · ${n} pages` : ""}`.slice(0, 250);
}

// Request body of a letters API call → parsed JSON, or { error, status }. The editor gzips big documents (photos,
// signatures) before sending — header "X-Body-Encoding: gzip" — so they stay under the hosting proxy's request-size
// limit; plain JSON bodies keep working.
export async function readLetterBody(req) {
  try {
    let raw;
    if ((req.headers.get("x-body-encoding") || "").toLowerCase() === "gzip") {
      const buf = Buffer.from(await req.arrayBuffer());
      raw = zlib.gunzipSync(buf, { maxOutputLength: MAX_DOC_BYTES + 1 }).toString("utf8");
    } else {
      raw = await req.text();
    }
    if (raw.length > MAX_DOC_BYTES) return { error: "Document is too large (photos / images too big).", status: 413 };
    return { body: JSON.parse(raw) };
  } catch (e) {
    if (/maxOutputLength|buffer|too large/i.test(String(e?.message))) return { error: "Document is too large (photos / images too big).", status: 413 };
    return { error: "Invalid request.", status: 400 };
  }
}

// "draft" | "final" for a stored status (NULL / anything else = final: every letter saved before drafts existed).
export const letterStatus = (v) => (String(v || "").toLowerCase() === "draft" ? "draft" : "final");
