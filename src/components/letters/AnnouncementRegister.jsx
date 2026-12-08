"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BookOpenText, Loader2, Search, Download, Printer, RefreshCw } from "lucide-react";
import PageHeader from "@/components/PageHeader";

// ANNOUNCEMENT REGISTER — every FINAL announcement letter (Drafts are not in it), latest Dated first, one line per person announced (from the
// letter's table), with the letter's Reference No., Dated and Subject (its Title + the underlined line under it). Filled in
// automatically whenever a letter is saved / exported / printed; lines of a deleted letter are kept (marked).
const COLS = [
  ["ref_no", "Reference No."], ["dated", "Dated"], ["name", "Name"], ["designation", "Designation"], ["lok_sabha", "Lok Sabha"],
  ["district", "District"], ["vidhan_sabha", "Vidhan Sabha"], ["block", "Block"],
];
const subjectText = (e) => [e.title, e.subtitle].filter(Boolean).join(" — ");

export default function AnnouncementRegister() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/letters/register", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not load the register.");
      setRows(d.entries || []);
    } catch (e) { setErr(e.message); setRows((x) => x || []); } finally { setBusy(false); }
  }
  useEffect(() => { load(); }, []);

  // The server sends the register in order: LATEST Dated first, same date by Reference No. serial (later number first).
  // Letter No. and S.No. count from the oldest letter, so they stay the same while searching and as new letters arrive.
  const all = useMemo(() => {
    const list = rows || [];
    const docs = [...new Set(list.map((e) => e.doc_id))];   // newest first
    const lettNo = new Map(docs.map((d, i) => [d, docs.length - i]));
    const sno = new Map(); let n = 0;
    for (const d of [...docs].reverse()) for (const e of list) if (e.doc_id === d) sno.set(e.id, ++n);
    return list.map((e) => ({ ...e, sno: sno.get(e.id), letter_no: lettNo.get(e.doc_id) }));
  }, [rows]);
  const lineMatch = (e, t) => [...COLS.map(([k]) => e[k]), e.title, e.subtitle].some((v) => String(v || "").toLowerCase().includes(t));
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? all.filter((e) => lineMatch(e, t)) : all;
  }, [all, q]);
  // One card per Announcement Letter (newest first), with its people in order.
  const letters = useMemo(() => {
    const m = new Map();
    for (const e of shown) {
      if (!m.has(e.doc_id)) m.set(e.doc_id, { doc_id: e.doc_id, ref_no: e.ref_no, dated: e.dated, title: e.title, subtitle: e.subtitle, deleted: !!e.doc_deleted, created_at: e.created_at, lines: [] });
      m.get(e.doc_id).lines.push(e);
    }
    return [...m.values()].map((l) => ({ ...l, no: l.lines[0].letter_no }));   // already in register order
  }, [shown, all]);
  const letterCount = useMemo(() => new Set(all.map((e) => e.doc_id)).size, [all]);
  const hasPeople = (l) => l.lines.some((e) => e.name || e.designation || e.lok_sabha || e.district || e.vidhan_sabha || e.block);

  async function exportXlsx() {
    const XLSX = await import("xlsx");
    const data = shown.map((e) => ({
      "S.No.": e.sno, "Reference No.": e.ref_no, Dated: e.dated, Name: e.name, Designation: e.designation, "Lok Sabha": e.lok_sabha,
      District: e.district, "Vidhan Sabha": e.vidhan_sabha, Block: e.block, Subject: subjectText(e),
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [6, 24, 12, 24, 22, 16, 16, 18, 16, 60].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, "Announcement Register");
    XLSX.writeFile(wb, "announcement-register.xlsx");
  }

  return (
    <div className="space-y-4">
      <PageHeader icon={BookOpenText} title="Announcement Register" description="Every announcement letter — filled in automatically from the letters (Reference No., Dated, the people announced and the Subject)."
        breadcrumb={[{ label: "Dashboard", href: "/dashboard" }, { label: "Announcement", href: "/dashboard/admin/announcement" }, { label: "Announcement Register" }]} />
      <style>{`@media print{body *{visibility:hidden}#ann-register,#ann-register *{visibility:visible}#ann-register{position:absolute;left:0;top:0;width:100%}.no-print{display:none!important}.reg-card{break-inside:avoid;page-break-inside:avoid;margin-bottom:14px}}`}</style>
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3 flex flex-wrap items-center gap-2 no-print">
        <div className="flex items-center gap-1.5 border border-gray-200 rounded-lg px-2.5 h-9 flex-1 min-w-[220px] max-w-md">
          <Search size={15} className="text-gray-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Ref. No., name, district, subject…" className="flex-1 outline-none text-sm bg-transparent" data-testid="reg-search" />
        </div>
        <span className="text-xs text-gray-500" data-testid="reg-count">{letterCount} letter{letterCount === 1 ? "" : "s"} · {all.length} entr{all.length === 1 ? "y" : "ies"}{q.trim() ? ` · ${letters.length} letter${letters.length === 1 ? "" : "s"} match` : ""}</span>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={load} disabled={busy} className="h-9 px-3 rounded-lg border border-gray-200 text-sm inline-flex items-center gap-1.5 hover:bg-gray-50 disabled:opacity-50"><RefreshCw size={14} className={busy ? "animate-spin" : ""} /> Refresh</button>
          <button type="button" onClick={exportXlsx} disabled={!shown.length} className="h-9 px-3 rounded-lg border border-gray-200 text-sm inline-flex items-center gap-1.5 hover:bg-gray-50 disabled:opacity-50" data-testid="reg-xlsx"><Download size={14} /> Excel</button>
          <button type="button" onClick={() => window.print()} disabled={!shown.length} className="h-9 px-3 rounded-lg border border-gray-200 text-sm inline-flex items-center gap-1.5 hover:bg-gray-50 disabled:opacity-50"><Printer size={14} /> Print</button>
        </div>
      </div>
      {err && <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{err}</div>}
      <div id="ann-register" className="space-y-4" data-testid="reg-letters">
        {rows === null ? <div className="py-16 flex justify-center bg-white rounded-2xl border border-gray-100"><Loader2 className="animate-spin text-[#164FA3]" /></div>
          : letters.length === 0 ? (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm px-3 py-12 text-center text-gray-400">{all.length ? "No entries match your search." : "No announcements yet — save or export a letter on the Announcement page and it appears here."}</div>
          ) : letters.map((l) => (
            <section key={l.doc_id} data-testid="reg-letter" data-doc={l.doc_id}
              className={`reg-card bg-white rounded-2xl border shadow-sm overflow-hidden ${l.deleted ? "border-gray-200 opacity-80" : "border-gray-200"}`}>
              {/* Letter header: Reference No., Date and Subject stand out. */}
              <header className="flex flex-wrap items-start gap-x-6 gap-y-2 px-4 py-3 bg-gradient-to-r from-[#164FA3]/[0.07] to-transparent border-b border-gray-200 border-l-4 border-l-[#164FA3]">
                <div className="min-w-[180px]">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Letter {l.no} · Reference No.</div>
                  <div className="text-base font-bold text-gray-900 flex items-center gap-2" data-testid="reg-ref">
                    {l.deleted ? <span>{l.ref_no || "—"}</span>
                      : <Link href={`/dashboard/admin/announcement?doc=${l.doc_id}`} className="text-[#164FA3] hover:underline" title="Open this letter">{l.ref_no || "—"}</Link>}
                    {l.deleted && <span className="text-[10px] uppercase font-bold text-red-500 bg-red-50 rounded px-1.5 py-0.5" title="This letter was deleted — its record is kept">deleted</span>}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Dated</div>
                  <div className="text-base font-bold text-gray-900" data-testid="reg-dated">{l.dated || "—"}</div>
                </div>
                <div className="flex-1 min-w-[220px]" data-testid="reg-subject">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Subject</div>
                  {l.title ? <div className="text-base font-bold text-gray-900">{l.title}</div> : null}
                  {l.subtitle ? <div className="text-sm underline underline-offset-2 text-gray-700">{l.subtitle}</div> : null}
                  {!l.title && !l.subtitle && <div className="text-sm text-gray-400">—</div>}
                </div>
                <div className="text-right">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">People</div>
                  <div className="text-base font-bold text-[#164FA3]">{hasPeople(l) ? l.lines.length : 0}</div>
                </div>
              </header>
              {hasPeople(l) ? (
                <div className="overflow-x-auto">
                  <table className="w-full table-fixed text-sm border-collapse min-w-[860px]" data-testid="reg-table">
                    {/* Same column widths in every card, so the letters line up one under another. */}
                    <colgroup>{[6, 18, 22, 13, 13, 15, 13].map((w, i) => <col key={i} style={{ width: `${w}%` }} />)}</colgroup>
                    <thead>
                      <tr className="bg-gray-50 text-gray-600 text-left text-[11px] uppercase tracking-wide">
                        <th className="px-3 py-2 font-semibold w-16">S.No.</th>
                        {COLS.filter(([k]) => k !== "ref_no" && k !== "dated").map(([k, lb]) => <th key={k} className="px-3 py-2 font-semibold whitespace-nowrap">{lb}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {l.lines.map((e) => (
                        <tr key={e.id} data-testid="reg-row" className="border-t border-gray-100 hover:bg-blue-50/40">
                          <td className="px-3 py-2 text-gray-500">{e.sno}</td>
                          <td className="px-3 py-2 font-medium text-gray-900">{e.name}</td>
                          <td className="px-3 py-2 break-words">{e.designation}</td>
                          <td className="px-3 py-2">{e.lok_sabha}</td>
                          <td className="px-3 py-2">{e.district}</td>
                          <td className="px-3 py-2">{e.vidhan_sabha}</td>
                          <td className="px-3 py-2">{e.block}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="px-4 py-3 text-sm text-gray-400" data-testid="reg-row">No people listed in this letter (S.No. {l.lines[0]?.sno}).</div>
              )}
            </section>
          ))}
      </div>
    </div>
  );
}
