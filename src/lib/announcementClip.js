// Copy / paste between Announcement Pending and the Announcement Letter tables (browser only).
// The copy goes to the system clipboard as tab-separated text (+ an HTML table) so it also pastes into Excel etc., and is
// kept in localStorage with the RfA review ids of the copied people — so a letter table pasted from it knows exactly who
// it announces (marking that letter Final removes them from Pending).

export const ANN_COLUMNS = [
  { key: "name", label: "Name" },
  { key: "designation", label: "Designation" },
  // (No Lok Sabha column: Lok Sabha is no longer a political location of a contact.)
  { key: "district", label: "District" },
  { key: "vidhan_sabha", label: "Vidhan Sabha" },
  { key: "block", label: "Block" },
];
const KEY = "aap_ann_pending_clip";
const cell = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ").trim();
const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function clipToTsv({ columns, rows, heads }) {
  return [...(heads ? [columns] : []), ...rows].map((r) => r.map(cell).join("\t")).join("\n");
}

// Returns true when the system clipboard was written (the localStorage copy is always kept).
export async function writePendingClip({ columns, rows, refs, heads = true }) {
  const tsv = clipToTsv({ columns, rows, heads });
  const clip = { columns, rows, refs, heads, tsv, at: Date.now() };
  try { localStorage.setItem(KEY, JSON.stringify(clip)); } catch { /* storage off */ }
  const html = `<table data-ann-pending="1">${heads ? `<tr>${columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>` : ""}${rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</table>`;
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": new Blob([tsv], { type: "text/plain" }), "text/html": new Blob([html], { type: "text/html" }) })]);
      return true;
    }
  } catch { /* fall through */ }
  try { await navigator.clipboard.writeText(tsv); return true; } catch { /* fall through */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = tsv; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}

export function readStoredClip() {
  try { const c = JSON.parse(localStorage.getItem(KEY) || "null"); return c && Array.isArray(c.columns) && Array.isArray(c.rows) ? c : null; } catch { return null; }
}

// Tab-separated text → { columns, rows } (the first line is the headings). Blank trailing lines are ignored; every row
// has exactly as many cells as there are columns.
export function parseTsv(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return null;
  const grid = lines.map((l) => l.split("\t").map((v) => v.trim()));
  const n = Math.max(...grid.map((r) => r.length));
  const pad = (r) => Array.from({ length: n }, (_, i) => r[i] ?? "");
  return { columns: pad(grid[0]), rows: grid.slice(1).map(pad), refs: [] };
}

// What to paste: the stored copy when it is what the clipboard holds (or the clipboard cannot be read), else the
// clipboard's own text. `clipText` = clipboard text when already known (a paste event), undefined to read it.
export async function resolvePaste(clipText) {
  const stored = readStoredClip();
  let text = clipText;
  if (text === undefined) { try { text = await navigator.clipboard.readText(); } catch { text = null; } }
  const same = (a, b) => String(a || "").replace(/\r\n?/g, "\n").trim() === String(b || "").replace(/\r\n?/g, "\n").trim();
  if (stored && (text == null || same(text, stored.tsv))) return { columns: stored.columns, rows: stored.rows, refs: stored.refs || [] };
  if (text && text.includes("\t")) return parseTsv(text);
  return null;
}
