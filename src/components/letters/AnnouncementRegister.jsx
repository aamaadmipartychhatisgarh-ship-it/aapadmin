"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BookOpenText, Loader2, Search, Download, Printer, RefreshCw } from "lucide-react";
import PageHeader from "@/components/PageHeader";

// ANNOUNCEMENT REGISTER — every announcement saved on the Announcement page, one line per person announced (from the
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

  // S.No. is the line's place in the whole register (oldest first) — it stays the same while searching.
  const all = useMemo(() => (rows || []).map((e, i) => ({ ...e, sno: i + 1 })), [rows]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return all;
    return all.filter((e) => [...COLS.map(([k]) => e[k]), e.title, e.subtitle].some((v) => String(v || "").toLowerCase().includes(t)));
  }, [all, q]);
  const letters = useMemo(() => new Set(all.map((e) => e.doc_id)).size, [all]);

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
      <style>{`@media print{body *{visibility:hidden}#ann-register,#ann-register *{visibility:visible}#ann-register{position:absolute;left:0;top:0;width:100%}.no-print{display:none!important}}`}</style>
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3 flex flex-wrap items-center gap-2 no-print">
        <div className="flex items-center gap-1.5 border border-gray-200 rounded-lg px-2.5 h-9 flex-1 min-w-[220px] max-w-md">
          <Search size={15} className="text-gray-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Ref. No., name, district, subject…" className="flex-1 outline-none text-sm bg-transparent" data-testid="reg-search" />
        </div>
        <span className="text-xs text-gray-500" data-testid="reg-count">{all.length} entr{all.length === 1 ? "y" : "ies"} · {letters} letter{letters === 1 ? "" : "s"}{q.trim() ? ` · ${shown.length} shown` : ""}</span>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={load} disabled={busy} className="h-9 px-3 rounded-lg border border-gray-200 text-sm inline-flex items-center gap-1.5 hover:bg-gray-50 disabled:opacity-50"><RefreshCw size={14} className={busy ? "animate-spin" : ""} /> Refresh</button>
          <button type="button" onClick={exportXlsx} disabled={!shown.length} className="h-9 px-3 rounded-lg border border-gray-200 text-sm inline-flex items-center gap-1.5 hover:bg-gray-50 disabled:opacity-50" data-testid="reg-xlsx"><Download size={14} /> Excel</button>
          <button type="button" onClick={() => window.print()} disabled={!shown.length} className="h-9 px-3 rounded-lg border border-gray-200 text-sm inline-flex items-center gap-1.5 hover:bg-gray-50 disabled:opacity-50"><Printer size={14} /> Print</button>
        </div>
      </div>
      {err && <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">{err}</div>}
      <div id="ann-register" className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-x-auto">
        {rows === null ? <div className="py-16 flex justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div> : (
          <table className="w-full text-sm border-collapse min-w-[1100px]" data-testid="reg-table">
            <thead>
              <tr className="bg-[#0B3A9A] text-white text-left">
                <th className="px-2.5 py-2 font-semibold w-14">S.No.</th>
                {COLS.map(([k, l]) => <th key={k} className="px-2.5 py-2 font-semibold whitespace-nowrap">{l}</th>)}
                <th className="px-2.5 py-2 font-semibold min-w-[260px]">Subject</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 ? (
                <tr><td colSpan={COLS.length + 2} className="px-3 py-10 text-center text-gray-400">{all.length ? "No entries match your search." : "No announcements yet — save or export a letter on the Announcement page and it appears here."}</td></tr>
              ) : shown.map((e, i) => {
                const firstOfLetter = i === 0 || shown[i - 1].doc_id !== e.doc_id;
                return (
                  <tr key={e.id} data-testid="reg-row" className={`border-t ${firstOfLetter ? "border-gray-300" : "border-gray-100"} ${e.doc_deleted ? "bg-gray-50 text-gray-500" : "hover:bg-blue-50/40"}`}>
                    <td className="px-2.5 py-2 text-gray-500">{e.sno}</td>
                    <td className="px-2.5 py-2 font-medium whitespace-nowrap">
                      {e.doc_deleted ? <span title="This letter was deleted — its record is kept">{e.ref_no || "—"} <span className="text-[10px] uppercase font-bold text-red-400">deleted</span></span>
                        : <Link href={`/dashboard/admin/announcement?doc=${e.doc_id}`} className="text-[#164FA3] hover:underline" title="Open this letter">{e.ref_no || "—"}</Link>}
                    </td>
                    <td className="px-2.5 py-2 whitespace-nowrap">{e.dated}</td>
                    <td className="px-2.5 py-2">{e.name}</td>
                    <td className="px-2.5 py-2">{e.designation}</td>
                    <td className="px-2.5 py-2">{e.lok_sabha}</td>
                    <td className="px-2.5 py-2">{e.district}</td>
                    <td className="px-2.5 py-2">{e.vidhan_sabha}</td>
                    <td className="px-2.5 py-2">{e.block}</td>
                    <td className="px-2.5 py-2" data-testid="reg-subject">
                      {e.title && <div className="font-semibold text-gray-900">{e.title}</div>}
                      {e.subtitle && <div className="underline underline-offset-2 text-gray-700">{e.subtitle}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
