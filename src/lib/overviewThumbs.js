import path from "path";
import { readFile } from "fs/promises";
import { getSharp } from "@/lib/sharpSafe";
import { query } from "@/lib/db";
import { getMediaFile } from "@/lib/mediaFileStore";

// Small profile thumbnails for the Overview integration: a stored photo URL (/uploads/<uuid>.<ext>, /api/media/…) read
// straight from the same stores, in the same order, as lib/photoDataUri.js (worker_photos, user_photos, the Media
// Center store, then disk) and returned as a 96 px JPEG data URI — a few KB, so a whole team's photos travel in one
// response. Each photo is found by its own id, so it can never land on the wrong person. null when there is none.
const DIM = 96;

async function toThumb(buf) {
  const sharp = getSharp();
  if (!sharp) return null;
  try {
    const out = await sharp(buf).rotate().resize(DIM, DIM, { fit: "cover", position: "attention" }).jpeg({ quality: 72 }).toBuffer();
    return `data:image/jpeg;base64,${out.toString("base64")}`;
  } catch {
    return null;
  }
}

export async function photoThumb(url) {
  try {
    if (!url) return null;
    const s = String(url).trim();
    if (s.startsWith("data:image/")) {
      const b64 = s.split(",")[1];
      return b64 ? toThumb(Buffer.from(b64, "base64")) : null;
    }
    const name = path.basename(s.split("?")[0]);
    if (!name || name.includes("..")) return null;
    const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
    const id = ext ? name.slice(0, name.length - ext.length - 1) : name;
    for (const table of ["worker_photos", "user_photos"]) {
      try {
        const [row] = await query(`SELECT data FROM ${table} WHERE id = ? LIMIT 1`, [id]);
        if (row?.data) return toThumb(Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data));
      } catch { /* table not present in this deployment */ }
    }
    const media = await getMediaFile(id).catch(() => null);
    if (media?.data) return toThumb(Buffer.isBuffer(media.data) ? media.data : Buffer.from(media.data));
    try {
      return await toThumb(await readFile(path.join(process.cwd(), "public", "uploads", name)));
    } catch { /* not on disk */ }
    return null;
  } catch {
    return null;
  }
}

/** Thumbnails for many URLs, de-duplicated, as a Map url → data URI (or null). */
export async function photoThumbs(urls) {
  const unique = [...new Set((urls || []).filter(Boolean).map(String))];
  const out = new Map();
  // A few at a time: the photo store shares the app's small connection pool.
  for (let i = 0; i < unique.length; i += 6) {
    const batch = unique.slice(i, i + 6);
    const thumbs = await Promise.all(batch.map((u) => photoThumb(u)));
    batch.forEach((u, k) => out.set(u, thumbs[k]));
  }
  return out;
}
