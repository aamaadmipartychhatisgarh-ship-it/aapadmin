import { query } from "@/lib/db";

// BUS — a yes / no flag on a contact (contacts.has_bus, added once, never dropped; 0 = no, 1 = Bus). Set with the "Bus"
// toggle at the bottom of the contact edit / add forms; shown as a bus icon next to the name in the Contact List and Zone
// Contacts; filtered with the "Bus" checkbox (has_bus=1).
let ensured = false;
export async function ensureBusColumn() {
  if (ensured) return true;
  try {
    const have = await query("SHOW COLUMNS FROM contacts LIKE 'has_bus'");
    if (!have.length) {
      try { await query("ALTER TABLE contacts ADD COLUMN has_bus TINYINT NOT NULL DEFAULT 0"); }
      catch (e) { if (!/duplicate column/i.test(e?.message || "")) throw e; }
    }
    ensured = true;
  } catch (e) {
    console.error("[contacts] ensureBusColumn:", e?.message || e);
  }
  return ensured;
}

// Request body → { present:false } (not sent: leave as is) | { present:true, has_bus: 0|1 }.
export function normalizeBus(data) {
  if (!data || !("has_bus" in data)) return { present: false };
  const v = data.has_bus;
  return { present: true, has_bus: v === true || v === 1 || v === "1" || String(v).toLowerCase() === "true" ? 1 : 0 };
}

// " AND …" for the Bus filter (has_bus "1" = only Bus contacts; anything else = not applied).
export async function busFilterSql(hasBus, alias = "c") {
  if (String(hasBus ?? "") !== "1") return "";
  if (!(await ensureBusColumn())) return " AND 1 = 0";
  return ` AND ${alias}.has_bus = 1`;
}
