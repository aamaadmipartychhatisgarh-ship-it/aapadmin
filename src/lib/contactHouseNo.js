import { query } from "@/lib/db";

// contacts.house_no — the "House No." line of the address (see lib/addressParts). Added once, never dropped.
let ensured = false;
export async function ensureHouseNoColumn() {
  if (ensured) return true;
  try {
    const have = await query("SHOW COLUMNS FROM contacts LIKE 'house_no'");
    if (!have.length) {
      try { await query("ALTER TABLE contacts ADD COLUMN house_no VARCHAR(100) NULL AFTER photo_url"); }
      catch (e) { if (!/duplicate column/i.test(e?.message || "")) throw e; }
    }
    ensured = true;
  } catch (e) {
    console.error("[contacts] ensureHouseNoColumn:", e?.message || e);
  }
  return ensured;
}
