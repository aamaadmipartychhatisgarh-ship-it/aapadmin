"use client";

import { unfilteredWrongReasonLabel } from "@/lib/unfilteredWrongReasons";
import { UNFILTERED_STATUS_FILTERS, phonePickedLabel } from "@/lib/unfilteredPhonePicked";
import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Loader2, Upload, Search, X, ChevronLeft, ChevronRight, ListFilter, Headphones, Shuffle, RefreshCw, Printer, Share2 } from "lucide-react";
import { shareGenerated, responseToFile } from "@/components/pdfShare/fileShare";
import * as XLSX from "xlsx";
import PageHeader from "@/components/PageHeader";
import { ImportModal } from "@/components/contacts/ContactsModule";
import UnfilteredRecordModal from "@/components/unfiltered/UnfilteredRecordModal";
import { usePageGuard } from "@/components/usePageGuard";
import { isAdmin } from "@/lib/permissions";
import { buildHeaderIndex } from "@/lib/importHeaders";
import { normalizeIndianMobile } from "@/lib/phoneLinks";

const PAGE_SIZE = 50;

function fmtDate(v) {
  if (!v) return "—";
  const d = new Date(v);
  return isNaN(d.getTime()) ? "—" : new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
}

// Browser-side check of the chosen file, using the same header rules and phone
// validation as the server (which re-validates everything): no Phone Number
// column → import blocked; otherwise a preview of how many rows carry a valid,
// missing or invalid number and how many repeat within the file.
async function precheckFile(file) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "" });
  const idx = buildHeaderIndex(rows[0] || []);
  if (idx.mobile === undefined) return { error: "No Phone Number column found (Phone / Mobile / Contact No). Phone Number is mandatory — add the column and try again." };
  let total = 0, valid = 0, invalid = 0, repeated = 0;
  const seen = new Set();
  for (const r of rows.slice(1)) {
    if (!r || r.every((c) => String(c ?? "").trim() === "")) continue;
    total++;
    const k = normalizeIndianMobile(String(r[idx.mobile] ?? "").trim());
    if (!k) invalid++;
    else if (seen.has(k)) repeated++;
    else { seen.add(k); valid++; }
  }
  if (!total) return { error: "The sheet has no data rows." };
  if (!valid) return { error: `None of the ${total} row(s) has a valid Phone Number, so nothing can be imported.` };
  return { info: `${total} row(s) found: ${valid} with a valid Phone Number${invalid ? `, ${invalid} missing/invalid (will be skipped)` : ""}${repeated ? `, ${repeated} repeated in the file (will be skipped)` : ""}. Numbers already in Unfiltered Contacts or Contacts are skipped on import.` };
}

// Assigned Calls — pool counts, Evenly Distribute and the caller-wise summary.
// Counts are always re-read from the server (after a distribution, on focus and
// every 30 s) so completions made by callers show up without a reload.
function AssignedCalls({ refreshKey, onDistributed }) {
  const [ov, setOv] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState(null);
  // "No. of Calls to Assign": assign UP TO this many available calls (to all callers evenly, or one caller).
  const [countIn, setCountIn] = useState("");
  const [countErr, setCountErr] = useState("");
  const [countCaller, setCountCaller] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/unfiltered-contacts/assignments", { cache: "no-store" });
      if (r.ok) setOv(await r.json());
    } catch {}
  }, []);
  useEffect(() => { load(); }, [load, refreshKey]);
  useEffect(() => {
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    const t = setInterval(load, 30000);
    return () => { window.removeEventListener("focus", onFocus); clearInterval(t); };
  }, [load]);

  async function distribute() {
    if (busy) return; // repeated clicks are ignored while one is running
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/unfiltered-contacts/assignments", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ err: true, text: d.message || "Distribution failed." }); return; }
      if (d.overview) setOv(d.overview);
      const counts = d.per_caller.map((c) => c.assigned_now);
      setMsg({ err: false, text: d.assigned > 0
        ? `Assigned ${d.assigned} call${d.assigned === 1 ? "" : "s"} among ${d.callers} caller${d.callers === 1 ? "" : "s"} (${Math.min(...counts)}–${Math.max(...counts)} each).`
        : "Nothing to assign — every available call is already assigned." });
      onDistributed?.();
    } catch {
      setMsg({ err: true, text: "Distribution failed — network error." });
    } finally {
      setBusy(false); setConfirm(false);
    }
  }

  async function assignCount() {
    if (busy) return;
    const v = countIn.trim();
    if (!v) { setCountErr("Enter the number of calls to assign."); return; }
    if (!/^\d+$/.test(v)) { setCountErr("Enter a positive whole number (digits only, no decimals or negatives)."); return; }
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 1) { setCountErr("The number of calls must be 1 or more."); return; }
    setCountErr(""); setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/unfiltered-contacts/assignments", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count: n, ...(countCaller ? { caller_id: Number(countCaller) } : {}) }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ err: true, text: d.message || "Assignment failed. Nothing was assigned." }); return; }
      if (d.overview) setOv(d.overview);
      const rem = d.remaining ?? d.overview?.available ?? 0;
      if (d.assigned === 0) {
        setMsg({ err: false, warn: true, text: `Requested: ${n} call${n === 1 ? "" : "s"} | Assigned: 0 — there are no unassigned calls available.` });
      } else if (d.assigned < n) {
        setMsg({ err: false, text: `Requested: ${n} calls | Assigned: ${d.assigned} call${d.assigned === 1 ? "" : "s"} because only ${d.assigned} unassigned call${d.assigned === 1 ? " was" : "s were"} available. All available calls have been assigned. Remaining unassigned: ${rem}.` });
      } else {
        setMsg({ err: false, text: `Requested: ${n} calls | Assigned: ${d.assigned} calls | Remaining unassigned: ${rem}.` });
      }
      setCountIn("");
      onDistributed?.();
    } catch {
      setMsg({ err: true, text: "Assignment failed — network error. Nothing was assigned." });
    } finally { setBusy(false); }
  }

  const k = ov?.eligible_callers || 0;
  const avail = ov?.available || 0;
  const base = k ? Math.floor(avail / k) : 0;
  const card = (label, value, tone, tid) => (
    <div className={`rounded-xl px-4 py-3 border ${tone}`} data-testid={tid}>
      <div className="text-2xl font-bold">{value ?? "—"}</div>
      <div className="text-xs mt-0.5 opacity-80">{label}</div>
    </div>
  );
  return (
    <div className="bg-white border border-gray-200 rounded-xl overflow-hidden" data-testid="assigned-calls">
      <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center gap-2">
        <Headphones size={16} className="text-[#164FA3]" />
        <h2 className="text-sm font-bold text-gray-900">Assigned Calls</h2>
        <span className="text-xs text-gray-500">{k} active caller{k === 1 ? "" : "s"}</span>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={load} className="p-2 text-gray-500 hover:bg-gray-50 rounded-lg" aria-label="Refresh counts"><RefreshCw size={15} /></button>
          <button onClick={() => setConfirm(true)} disabled={busy || !avail || !k} data-testid="evenly-distribute"
            className="inline-flex items-center gap-2 px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Shuffle size={15} />} Evenly Distribute
          </button>
        </div>
      </div>
      <div className="p-4 space-y-4">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {card("Unfiltered Contacts available for calling", ov?.callable, "border-blue-200 bg-blue-50 text-blue-900", "ac-callable")}
          {card("Calls available for assignment", ov?.available, "border-amber-200 bg-amber-50 text-amber-900", "ac-available")}
          {card("Assigned (pending)", ov ? ov.callers.reduce((a, c) => a + c.pending, 0) : null, "border-gray-200 text-gray-900", "ac-pending")}
          {card("Completed", ov?.completed, "border-emerald-200 bg-emerald-50 text-emerald-900", "ac-completed")}
        </div>
        {ov && (ov.reassignable > 0 || ov.now_contacts > 0) && (
          <p className="text-xs text-gray-500">
            {ov.reassignable > 0 && <>{ov.reassignable} pending call{ov.reassignable === 1 ? " is" : "s are"} held by a disabled / non-caller account and will be reassigned. </>}
            {ov.now_contacts > 0 && <>{ov.now_contacts} number{ov.now_contacts === 1 ? " is" : "s are"} now in Contacts and excluded.</>}
          </p>
        )}
        <div className="flex flex-wrap items-end gap-3" data-testid="assign-count-bar">
          <label className="block">
            <span className="block text-xs font-semibold text-gray-600 mb-1">No. of Calls to Assign</span>
            <input value={countIn} onChange={(e) => { setCountIn(e.target.value); if (countErr) setCountErr(""); }} inputMode="numeric" placeholder="e.g. 100" aria-label="No. of Calls to Assign" data-testid="assign-count-input"
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); assignCount(); } }}
              className={`h-10 w-40 rounded-lg border px-3 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]/30 ${countErr ? "border-red-300" : "border-gray-200"}`} />
          </label>
          <label className="block">
            <span className="block text-xs font-semibold text-gray-600 mb-1">Assign to</span>
            <select value={countCaller} onChange={(e) => setCountCaller(e.target.value)} aria-label="Assign calls to" data-testid="assign-count-caller" className="h-10 rounded-lg border border-gray-200 px-2 text-sm bg-white">
              <option value="">All callers (evenly)</option>
              {(ov?.callers || []).filter((c) => c.eligible).map((c) => <option key={c.user_id} value={c.user_id}>{c.caller_name}</option>)}
            </select>
          </label>
          <button onClick={assignCount} disabled={busy || !k} data-testid="assign-count-btn"
            className="h-10 inline-flex items-center gap-2 px-4 text-sm bg-[#164FA3] hover:bg-blue-800 disabled:opacity-50 text-white rounded-lg font-semibold">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Headphones size={15} />} Assign Calls
          </button>
          <span className="text-xs text-gray-500 pb-2" data-testid="assign-count-remaining">{ov ? `${ov.available} unassigned call${ov.available === 1 ? "" : "s"} available` : ""}</span>
          {countErr && <p className="basis-full text-xs text-red-600" data-testid="assign-count-error">{countErr}</p>}
        </div>
        {confirm && (
          <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 text-sm flex flex-wrap items-center gap-3" data-testid="distribute-confirm">
            <span className="text-blue-900">Distribute <b>{avail}</b> call{avail === 1 ? "" : "s"} among <b>{k}</b> active caller{k === 1 ? "" : "s"} — {base}{avail % k ? `–${base + 1}` : ""} each. Existing assignments stay as they are.</span>
            <div className="ml-auto flex gap-2">
              <button onClick={() => setConfirm(false)} disabled={busy} className="px-3 py-1.5 text-sm text-gray-600 hover:bg-white rounded-lg">Cancel</button>
              <button onClick={distribute} disabled={busy} data-testid="distribute-confirm-btn" className="px-3 py-1.5 text-sm bg-[#164FA3] text-white rounded-lg font-semibold inline-flex items-center gap-1.5">
                {busy && <Loader2 size={14} className="animate-spin" />} Confirm
              </button>
            </div>
          </div>
        )}
        {msg && <div className={`text-sm rounded-lg px-3 py-2 border ${msg.err ? "bg-red-50 border-red-200 text-red-700" : msg.warn ? "bg-amber-50 border-amber-200 text-amber-800" : "bg-emerald-50 border-emerald-200 text-emerald-800"}`} data-testid="distribute-msg">{msg.text}</div>}
        <div className="overflow-x-auto border border-gray-100 rounded-lg">
          <table className="w-full text-sm min-w-[480px]" data-testid="caller-summary">
            <thead><tr className="bg-gray-50 text-left text-gray-500 text-xs uppercase tracking-wide">
              <th className="px-4 py-2 font-semibold">Caller Name</th><th className="px-4 py-2 font-semibold text-right">Assigned Calls</th>
              <th className="px-4 py-2 font-semibold text-right">Completed Calls</th><th className="px-4 py-2 font-semibold text-right">Pending Calls</th>
            </tr></thead>
            <tbody className="divide-y divide-gray-100">
              {!ov ? (
                <tr><td colSpan={4} className="px-4 py-6 text-center text-gray-400"><Loader2 className="animate-spin inline" size={16} /></td></tr>
              ) : ov.callers.length === 0 ? (
                <tr><td colSpan={4} className="px-4 py-6 text-center text-gray-400">No active caller accounts.</td></tr>
              ) : ov.callers.map((c) => (
                <tr key={c.user_id} data-testid="caller-row">
                  <td className="px-4 py-2 font-medium text-gray-900">{c.caller_name}{!c.eligible && <span className="ml-2 text-[11px] text-gray-400">(inactive)</span>}</td>
                  <td className="px-4 py-2 text-right font-semibold">{c.assigned}</td>
                  <td className="px-4 py-2 text-right text-emerald-700">{c.completed}</td>
                  <td className="px-4 py-2 text-right text-amber-700">{c.pending}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export default function UnfilteredContactsPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { ready, allowed } = usePageGuard("unfiltered_contacts", isAdmin(session));

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [statusF, setStatusF] = useState(""); // saved-status filter (combines with the search)
  const [userF, setUserF] = useState("");   // User filter (assignee id) - drives the list and the Active / Follow-up counts
  const [dateF, setDateF] = useState("");   // Date filter (YYYY-MM-DD) - Active by completed day, Follow-up by its scheduled date
  const [counts, setCounts] = useState(null);
  const [page, setPage] = useState(1);
  const [showImport, setShowImport] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0); // re-reads Assigned Calls after an import
  const [unassigning, setUnassigning] = useState(null);
  const [notice, setNotice] = useState(null);
  const [callers, setCallers] = useState([]);
  // Bulk Remove Assignment: selected assigned rows (this page), or every assigned match across pages.
  const [sel, setSel] = useState(() => new Map()); // id -> is assigned (selection spans pages)
  const [delConfirm, setDelConfirm] = useState(null); // { ids: [..] | null, all: bool, count, name? }
  const [delBusy, setDelBusy] = useState(false);
  // Delete a previously imported file and all of its records (confirmed first).
  const [openId, setOpenId] = useState(null);     // record whose details / Change Call Status modal is open
  const [fileDel, setFileDel] = useState(null);   // batch row | null
  const [fileDelBusy, setFileDelBusy] = useState(false);
  async function doDeleteFile() {
    if (!fileDel || fileDelBusy) return;
    setFileDelBusy(true); setNotice(null);
    try {
      const res = await fetch(`/api/unfiltered-contacts/batches/${fileDel.id}`, { method: "DELETE" });
      const d = await res.json().catch(() => ({}));
      setNotice({ err: !res.ok, text: d.message || (res.ok ? "Imported file deleted." : "Could not delete the imported file. Nothing was deleted.") });
      if (res.ok) { setSel(new Map()); setAllMatching(false); setRefreshKey((k) => k + 1); await load(); }
    } catch { setNotice({ err: true, text: "Could not delete the imported file — network error. Nothing was deleted." }); }
    finally { setFileDelBusy(false); setFileDel(null); }
  }
  const [allMatching, setAllMatching] = useState(false);
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  useEffect(() => {
    if (!ready || !allowed) return;
    fetch("/api/unfiltered-contacts/assignments", { cache: "no-store" }).then((r) => r.json())
      .then((d) => setCallers((d.callers || []).filter((c) => c.eligible))).catch(() => {});
  }, [ready, allowed, refreshKey]);

  // Bulk conversion of Active records to Contacts: classify the selection first (dry run) so the dialog says exactly which
  // records are eligible, then convert only those. Ineligible records (other statuses, already converted) are never touched.
  const [convDlg, setConvDlg] = useState(null);   // { loading, preview } | null
  const [convBusy, setConvBusy] = useState(false);
  const convBody = (extra = {}) => ({ ...(allMatching ? { all_matching: true, q: search, status: statusF || undefined } : { ids: [...sel.keys()] }), ...extra });
  async function openConvert() {
    setNotice(null); setConvDlg({ loading: true, preview: null });
    try {
      const res = await fetch("/api/unfiltered-contacts/convert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(convBody({ dry_run: true })) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setConvDlg(null); setNotice({ err: true, text: d.message || "Could not check the selection." }); return; }
      setConvDlg({ loading: false, preview: d });
    } catch { setConvDlg(null); setNotice({ err: true, text: "Could not check the selection - network error." }); }
  }
  async function confirmConvert() {
    if (convBusy || !convDlg?.preview?.eligible) return;
    setConvBusy(true);
    try {
      // only the eligible ids are sent; the server re-validates each one under a lock
      const res = await fetch("/api/unfiltered-contacts/convert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: convDlg.preview.eligible_ids }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setNotice({ err: true, text: `${d.message || "Could not convert the selected records."} Nothing was reported as converted.` }); }
      else {
        const bad = (d.failed || []).length;
        setNotice({ err: bad > 0 && d.converted === 0, text: `${d.message}${bad ? " Failed records were left unchanged." : ""}` });
        setSel(new Map()); setAllMatching(false);   // selection is cleared after the operation
        load(); setRefreshKey((k) => k + 1);
      }
    } catch { setNotice({ err: true, text: "Could not convert the selected records - network error." }); }
    finally { setConvBusy(false); setConvDlg(null); }
  }

  async function bulkRemove() {
    if (bulkBusy) return;
    setBulkBusy(true); setNotice(null);
    try {
      const res = await fetch("/api/unfiltered-contacts/assignments/remove", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(allMatching ? { all_matching: true, q: search, status: statusF || undefined } : { ids: [...sel.keys()] }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setNotice({ err: true, text: d.message || "Could not remove the assignments." }); }
      else {
        setNotice({ err: false, text: `${d.message}${d.skipped ? ` ${d.skipped} already unassigned.` : ""} The calls and their contact details are kept.` });
        setSel(new Map()); setAllMatching(false);
      }
      setBulkConfirm(false);
      await load();
      setRefreshKey((k) => k + 1);
    } catch {
      setNotice({ err: true, text: "Could not remove the assignments — network error." });
      setBulkConfirm(false);
    } finally {
      setBulkBusy(false);
    }
  }

  async function assignTo(r, callerId) {
    if (unassigning || !callerId) return;
    const target = callers.find((c) => String(c.user_id) === String(callerId));
    if (r.assigned_to && !window.confirm(`Reassign ${r.person_name || r.phone_key} from ${r.assigned_to} to ${target?.caller_name}? It will leave ${r.assigned_to}'s list. The contact's details and call history are kept.`)) return;
    setUnassigning(r.id); setNotice(null);
    try {
      const res = await fetch(`/api/unfiltered-contacts/${r.id}/assignment`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caller_id: Number(callerId), expected_caller_id: r.assigned_to_user_id || 0 }),
      });
      const d = await res.json().catch(() => ({}));
      setNotice({ err: !res.ok, text: res.ok ? `${r.person_name || r.phone_key}: ${d.message}` : (d.message || "Could not assign the contact.") });
      await load();
      setRefreshKey((k) => k + 1);
    } catch {
      setNotice({ err: true, text: "Could not assign the contact — network error." });
    } finally {
      setUnassigning(null);
    }
  }

  async function removeAssignment(r) {
    if (unassigning) return;
    if (!window.confirm(`Remove ${r.assigned_to}'s assignment of ${r.person_name || r.phone_key}? The contact and its history are kept; it returns to the unassigned pool.`)) return;
    setUnassigning(r.id); setNotice(null);
    try {
      const res = await fetch(`/api/unfiltered-contacts/${r.id}/assignment?caller_id=${r.assigned_to_user_id}`, { method: "DELETE" });
      const d = await res.json().catch(() => ({}));
      setNotice({ err: !res.ok, text: res.ok ? `Assignment removed for ${r.person_name || r.phone_key}.` : (d.message || "Could not remove the assignment.") });
      await load();
      setRefreshKey((k) => k + 1);
    } catch {
      setNotice({ err: true, text: "Could not remove the assignment — network error." });
    } finally {
      setUnassigning(null);
    }
  }

  // USER-WISE PRINT: every record matching the CURRENT filters (user, date, status, search) - read from the server across all pages with the
  // same query as the list (?all=1) - laid out for A4 in a print window that opens the browser's print dialog.
  const [printing, setPrinting] = useState(false);
  // SHARE beside Print: the browser's print dialog creates no file, so Share builds the SAME list (same filters, same columns,
  // all pages) as a PDF through the common generator and hands it to the common share panel (native share sheet with the file,
  // or a secure sign-in-only link).
  function sharePrintList() {
    shareGenerated(async () => {
      const p = new URLSearchParams({ all: "1" });
      if (search) p.set("q", search);
      if (statusF) p.set("status", statusF);
      if (userF) p.set("user", userF);
      if (dateF) p.set("date", dateF);
      const r = await fetch(`/api/unfiltered-contacts?${p}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not prepare the list.");
      const userName = userF ? ((counts?.users || []).find((u) => String(u.id) === String(userF))?.username || `User #${userF}`) : "All users";
      const statusLabel = statusF ? (UNFILTERED_STATUS_FILTERS.find((o) => o.value === statusF)?.label || statusF) : "All statuses";
      const filters = [`User: ${userName}`, `Date: ${dateF ? dateF.split("-").reverse().join("/") : "All dates"}`, `Status: ${statusLabel}`, `Search: ${search ? search : "—"}`];
      const stat = (x) => `${x.call_status_name ? (x.call_status_name === "Phone Picked" && x.call_sentiment ? phonePickedLabel(x.call_sentiment) : x.call_status_name) : "—"}${x.follow_up_date ? ` (Follow-up ${String(x.follow_up_date).slice(0, 10)})` : ""}`;
      const list = d.contacts || [];
      const filename = `Unfiltered_Contacts_${userName.replace(/[^a-z0-9]+/gi, "_")}.pdf`;
      const res = await fetch("/api/pdf/generate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename, orientation: "landscape", title: `Unfiltered Contacts — ${userName}`,
          subtitle: `${filters.join(" · ")} · ${list.length} contact${list.length === 1 ? "" : "s"}${d.truncated ? ` (first ${list.length} of ${d.total})` : ""}`,
          table: {
            columns: [{ header: "#", flex: 0.4 }, { header: "Name", flex: 1.3 }, { header: "Phone Number", flex: 0.9 }, { header: "Zone", flex: 0.9 }, { header: "District", flex: 1 }, { header: "Assembly", flex: 1 },
              { header: "Designation", flex: 1 }, { header: "Address", flex: 1.8 }, { header: "Status", flex: 1.2 }, { header: "Imported", flex: 0.7 }, { header: "Assigned to", flex: 0.8 }],
            rows: list.map((x, i) => [String(i + 1), x.person_name || "—", x.phone_key, x.zone || "—", x.district || "—", x.assembly || "—", x.designation || "—", x.address || "—", stat(x), fmtDate(x.created_at), x.assigned_to || "Unassigned"]),
          },
        }),
      });
      return responseToFile(res, filename);
    }, { label: "PDF" });
  }
  async function printList() {
    if (printing) return;
    const w = window.open("", "_blank");          // opened inside the click so pop-up blockers allow it
    if (!w) { setNotice({ err: true, text: "Your browser blocked the print window. Allow pop-ups for this site and try again." }); return; }
    w.document.write("<p style='font-family:sans-serif'>Preparing the print view…</p>");
    setPrinting(true);
    try {
      const p = new URLSearchParams({ all: "1" });
      if (search) p.set("q", search);
      if (statusF) p.set("status", statusF);
      if (userF) p.set("user", userF);
      if (dateF) p.set("date", dateF);
      const r = await fetch(`/api/unfiltered-contacts?${p}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { w.close(); setNotice({ err: true, text: d.message || "Could not prepare the print view." }); return; }
      const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      const userName = userF ? ((counts?.users || []).find((u) => String(u.id) === String(userF))?.username || `User #${userF}`) : "All users";
      const statusLabel = statusF ? (UNFILTERED_STATUS_FILTERS.find((o) => o.value === statusF)?.label || statusF) : "All statuses";
      const filters = [`User: ${userName}`, `Date: ${dateF ? dateF.split("-").reverse().join("/") : "All dates"}`, `Status: ${statusLabel}`, `Search: ${search ? search : "—"}`];
      const stat = (r) => `${r.call_status_name ? (r.call_status_name === "Phone Picked" && r.call_sentiment ? phonePickedLabel(r.call_sentiment) : r.call_status_name) : "—"}${r.follow_up_date ? ` (Follow-up ${String(r.follow_up_date).slice(0, 10)})` : ""}`;
      const rowsHtml = (d.contacts || []).map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.person_name || "—")}</td><td class="m">${esc(r.phone_key)}</td><td>${esc(r.zone || "—")}</td><td>${esc(r.district || "—")}</td><td>${esc(r.assembly || "—")}</td><td>${esc(r.designation || "—")}</td><td>${esc(r.address || "—")}</td><td>${esc(stat(r))}</td><td>${esc(fmtDate(r.created_at))}</td><td>${esc(r.assigned_to || "Unassigned")}</td></tr>`).join("");
      w.document.open();
      w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Unfiltered Contacts - ${esc(userName)}</title>
<style>
@page { size: A4 landscape; margin: 10mm; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: Arial, "Noto Sans", sans-serif; font-size: 10px; color: #111; margin: 0; }
h1 { font-size: 16px; margin: 0 0 2px; color: #164FA3; }
.sub { font-size: 10.5px; color: #333; margin: 0 0 2px; }
.meta { font-size: 9.5px; color: #555; margin: 0 0 8px; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
thead { display: table-header-group; }
tr { page-break-inside: avoid; break-inside: avoid; }
th { background: #e8eef8; color: #0b2e66; text-align: left; font-size: 9.5px; padding: 4px 5px; border-top: 1.5px solid #164FA3; border-bottom: 1.5px solid #164FA3; }
td { border-bottom: 1px solid #d9dee7; padding: 3px 5px; vertical-align: top; word-wrap: break-word; overflow-wrap: anywhere; }
tbody tr:nth-child(even) td { background: #f5f7fb; }
td.m { font-family: "Courier New", monospace; white-space: nowrap; }
col.n { width: 4%; } col.nm { width: 12%; } col.ph { width: 9%; } col.z { width: 8%; } col.d { width: 9%; } col.a { width: 9%; } col.ds { width: 9%; } col.ad { width: 15%; } col.st { width: 12%; } col.im { width: 7%; } col.as { width: 7%; }
.warn { color: #b45309; font-weight: bold; margin-bottom: 6px; }
@media print { .noprint { display: none; } }
.noprint { margin: 0 0 8px; } .noprint button { padding: 6px 14px; font-size: 12px; }
</style></head><body>
<div class="noprint"><button onclick="window.print()">Print</button></div>
<h1>Unfiltered Contacts — ${esc(userName)}</h1>
<p class="sub">${filters.map(esc).join(" &nbsp;·&nbsp; ")}</p>
<p class="meta">${(d.contacts || []).length} contact${(d.contacts || []).length === 1 ? "" : "s"} · printed ${esc(new Date().toLocaleString("en-GB", { timeZone: "Asia/Kolkata" }))}</p>
${d.truncated ? `<p class="warn">Only the first ${(d.contacts || []).length} of ${d.total} matching contacts are shown - narrow the filters to print the rest.</p>` : ""}
<table><colgroup><col class="n"><col class="nm"><col class="ph"><col class="z"><col class="d"><col class="a"><col class="ds"><col class="ad"><col class="st"><col class="im"><col class="as"></colgroup>
<thead><tr><th>#</th><th>Name</th><th>Phone Number</th><th>Zone</th><th>District</th><th>Assembly</th><th>Designation</th><th>Address</th><th>Status</th><th>Imported</th><th>Assigned to</th></tr></thead>
<tbody>${rowsHtml || '<tr><td colspan="11" style="text-align:center;padding:12px">No contacts match these filters.</td></tr>'}</tbody></table>
<script>window.onload = function () { setTimeout(function () { window.focus(); window.print(); }, 300); };</script>
</body></html>`);
      w.document.close();
    } catch {
      try { w.close(); } catch {}
      setNotice({ err: true, text: "Could not prepare the print view — network error." });
    } finally { setPrinting(false); }
  }

  useEffect(() => {
    if (status === "unauthenticated") router.push("/login");
    else if (ready && !allowed) router.push("/dashboard");
  }, [status, ready, allowed, router]);

  const load = useCallback(async () => {
    setLoading(true); setErr("");
    try {
      const p = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (search) p.set("q", search);
      if (statusF) p.set("status", statusF);
      if (userF) p.set("user", userF);
      if (dateF) p.set("date", dateF);
      const r = await fetch(`/api/unfiltered-contacts?${p}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.message || "Could not load Unfiltered Contacts."); return; }
      setData(d);
    } catch {
      setErr("Could not load Unfiltered Contacts.");
    } finally {
      setLoading(false);
    }
  }, [page, search, statusF, userF, dateF]);
  useEffect(() => { if (ready && allowed) load(); }, [ready, allowed, load]);
  // Active / Follow-up counts for the chosen user and date; they re-read whenever either filter (or the data) changes.
  useEffect(() => {
    if (!ready || !allowed) return;
    const p = new URLSearchParams();
    if (userF) p.set("user", userF);
    if (dateF) p.set("date", dateF);
    let live = true;
    fetch(`/api/unfiltered-contacts/counts?${p}`, { cache: "no-store" }).then((r) => r.json()).then((d) => { if (live && d && d.active != null) setCounts(d); }).catch(() => {});
    return () => { live = false; };
  }, [ready, allowed, userF, dateF, refreshKey, data]);
  useEffect(() => { setAllMatching(false); setSel(new Map()); setPage(1); }, [userF, dateF]); // a new user/date filter starts a new selection
  // After a delete the current page can end up empty: step back one page.
  useEffect(() => { if (data && data.contacts.length === 0 && page > 1) setPage(page - 1); }, [data, page]);
  useEffect(() => { setAllMatching(false); setSel(new Map()); }, [search]); // a new search starts a new selection

  if (!ready || !allowed) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>;
  }

  const total = data?.total || 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rows = data?.contacts || [];
  const pageAllSelected = rows.length > 0 && rows.every((r) => sel.has(r.id));
  // selCount = calls selected (for Delete); removeCount = the assigned ones among them (for Remove Assignment).
  const selCount = allMatching ? total : sel.size;
  const removeCount = allMatching ? (data?.assigned_total ?? 0) : [...sel.values()].filter(Boolean).length;
  const toggleRow = (r) => { setAllMatching(false); setSel((s) => { const n = new Map(s); if (n.has(r.id)) n.delete(r.id); else n.set(r.id, !!r.assigned_to_user_id); return n; }); };
  const togglePage = () => { setAllMatching(false); setSel(pageAllSelected ? new Map() : new Map(rows.map((r) => [r.id, !!r.assigned_to_user_id]))); };

  // DELETE call records (the record itself - not Remove Assignment). The server does the deleting; the list
  // is re-read afterwards, so the deleted rows disappear, the counts update and deleted ids leave the selection.
  async function doDelete() {
    if (delBusy || !delConfirm) return;
    setDelBusy(true); setNotice(null);
    try {
      const single = delConfirm.ids && delConfirm.ids.length === 1 && delConfirm.single;
      const res = single
        ? await fetch(`/api/unfiltered-contacts/${delConfirm.ids[0]}`, { method: "DELETE" })
        : await fetch("/api/unfiltered-contacts/delete", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(delConfirm.all ? { all_matching: true, q: search, status: statusF || undefined } : { ids: delConfirm.ids }),
          });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNotice({ err: true, text: `${d.message || "Could not delete the selected calls."} The records were kept.` });
      } else {
        const gone = new Set(d.deleted_ids || (delConfirm.ids || []));
        setSel((s) => { if (delConfirm.all) return new Map(); const n = new Map(s); gone.forEach((i) => n.delete(i)); return n; });
        if (delConfirm.all) setAllMatching(false);
        setNotice({ err: false, text: `${d.message || `Deleted ${d.deleted} call record(s).`}${d.not_found ? ` ${d.not_found} no longer existed.` : ""}` });
      }
      setDelConfirm(null);
      await load();
      setRefreshKey((k) => k + 1);
    } catch {
      setNotice({ err: true, text: "Could not delete — network error. The records were kept." });
      setDelConfirm(null);
    } finally {
      setDelBusy(false);
    }
  }


  return (
    <div className="space-y-4 animate-in fade-in duration-500">
      <PageHeader
        icon={ListFilter}
        title="Unfiltered Contact"
        backHref="/dashboard/admin/contacts"
        backLabel="Back to Contacts"
        description="Bulk-imported numbers, kept separate from Contacts."
        actions={
          <button onClick={() => setShowImport(true)} data-testid="unfiltered-import"
            className="inline-flex items-center gap-2 px-4 py-2 text-sm bg-[#164FA3] hover:bg-blue-800 text-white rounded-lg font-semibold">
            <Upload size={16} /> Bulk Import (Excel)
          </button>
        }
      />

      <AssignedCalls refreshKey={refreshKey} onDistributed={load} />

      {openId && <UnfilteredRecordModal id={openId} onClose={() => setOpenId(null)} onSaved={() => { load(); setRefreshKey((k) => k + 1); }} />}

      {fileDel && (
        <div className="fixed inset-0 z-[150] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" data-testid="file-delete-confirm">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-bold text-gray-900">Delete imported file?</h3>
            <p className="text-sm text-gray-600 mt-2">
              The imported file <strong className="break-all">{fileDel.file_name || `#${fileDel.id}`}</strong> and its{" "}
              <strong>{Number(fileDel.remaining || 0).toLocaleString("en-IN")}</strong> associated contact record{Number(fileDel.remaining) === 1 ? "" : "s"} will be
              permanently deleted from Unfiltered Contacts, together with their call history and assignments. Records from other files are not
              touched. This cannot be undone.
            </p>
            <div className="flex justify-end gap-2 mt-5">
              <button type="button" onClick={() => setFileDel(null)} disabled={fileDelBusy} data-testid="file-delete-cancel" className="px-4 py-2 text-sm rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button type="button" onClick={doDeleteFile} disabled={fileDelBusy} data-testid="file-delete-yes" className="px-4 py-2 text-sm font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-60">
                {fileDelBusy ? "Deleting…" : "Delete File & Records"}
              </button>
            </div>
          </div>
        </div>
      )}

      {delConfirm && (
        <div className="fixed inset-0 z-[150] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" data-testid="delete-confirm">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-bold text-gray-900">Delete {delConfirm.count} call record{delConfirm.count === 1 ? "" : "s"}?</h3>
            <p className="text-sm text-gray-600 mt-2">
              {delConfirm.single
                ? <>The call record for <strong>{delConfirm.name}</strong> will be deleted</>
                : <>{delConfirm.all ? `All ${delConfirm.count} call records${search ? " matching this search" : ""}` : `The ${delConfirm.count} selected call records`} will be deleted</>}
              {" "}together with their call history and assignment. This cannot be undone. To only take a call away from a caller, use <strong>Remove assignment</strong> instead.
            </p>
            <div className="flex justify-end gap-2 mt-5">
              <button type="button" onClick={() => setDelConfirm(null)} disabled={delBusy} data-testid="delete-cancel" className="px-4 py-2 text-sm rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button type="button" onClick={doDelete} disabled={delBusy} data-testid="delete-confirm-yes" className="px-4 py-2 text-sm font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-60">
                {delBusy ? "Deleting…" : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {bulkConfirm && (
        <div className="fixed inset-0 z-[150] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" data-testid="bulk-confirm">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6">
            <h3 className="text-lg font-bold text-gray-900">Remove {removeCount} assignment{removeCount === 1 ? "" : "s"}?</h3>
            <p className="text-sm text-gray-600 mt-2">
              This removes the Caller assignment of {allMatching ? `all ${removeCount} assigned call${removeCount === 1 ? "" : "s"}${search ? " matching this search" : ""}` : `the ${removeCount} selected assigned call${removeCount === 1 ? "" : "s"}`}.
              The calls then show as Unassigned and leave those callers&apos; lists. <strong>Nothing is deleted</strong> — the contacts, their photos, addresses, designations and call history are kept.
            </p>
            <div className="flex justify-end gap-2 mt-5">
              <button type="button" onClick={() => setBulkConfirm(false)} disabled={bulkBusy} data-testid="bulk-cancel" className="px-4 py-2 text-sm rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button type="button" onClick={bulkRemove} disabled={bulkBusy} data-testid="bulk-confirm-yes" className="px-4 py-2 text-sm font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-60">
                {bulkBusy ? "Removing…" : "Remove assignments"}
              </button>
            </div>
          </div>
        </div>
      )}

      {notice && <div className={`rounded-lg border px-3 py-2 text-sm ${notice.err ? "bg-red-50 border-red-200 text-red-800" : "bg-emerald-50 border-emerald-200 text-emerald-800"}`} data-testid="unassign-notice">{notice.text}</div>}

      <div className="bg-white border border-gray-200 rounded-xl p-3 flex flex-wrap items-center gap-2">
        <select value={statusF} onChange={(e) => { setStatusF(e.target.value); setPage(1); }} aria-label="Status" data-testid="unfiltered-status-filter"
          className="border border-gray-200 rounded-lg px-2 py-2 text-sm bg-white">
          <option value="">All statuses</option>
          {UNFILTERED_STATUS_FILTERS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <select value={userF} onChange={(e) => setUserF(e.target.value)} aria-label="User" data-testid="unfiltered-user-filter"
          className="border border-gray-200 rounded-lg px-2 py-2 text-sm bg-white">
          <option value="">All users</option>
          {(counts?.users || []).map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
        </select>
        <input type="date" value={dateF} onChange={(e) => setDateF(e.target.value)} aria-label="Date" data-testid="unfiltered-date-filter"
          className="border border-gray-200 rounded-lg px-2 py-2 text-sm bg-white" />
        {(userF || dateF) && <button type="button" onClick={() => { setUserF(""); setDateF(""); }} data-testid="unfiltered-clear-filters" className="text-xs text-gray-500 hover:underline">Clear user/date</button>}
        <button type="button" onClick={printList} disabled={printing} data-testid="unfiltered-print" title="Print every contact matching the filters above (all pages)"
          className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-semibold rounded-lg border border-gray-200 bg-white hover:bg-gray-50 disabled:opacity-50">
          {printing ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />} Print{userF ? " user list" : ""}
        </button>
        <button type="button" onClick={sharePrintList} data-testid="unfiltered-share" title="Share this list as a PDF (WhatsApp, Email, …)"
          className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-semibold rounded-lg border border-gray-200 bg-white hover:bg-gray-50">
          <Share2 size={14} /> Share
        </button>
        <div className="text-sm text-gray-500" data-testid="unfiltered-total">
          {search || statusF || userF || dateF ? <>{total} match{total === 1 ? "" : "es"} · </> : null}<span className="font-semibold text-gray-900">{data?.all_total ?? 0}</span> unfiltered contact{data?.all_total === 1 ? "" : "s"}
        </div>
      </div>

      {/* User-wise / Date-wise counts (Unfiltered Contacts only) */}
      <div className="bg-white border border-gray-200 rounded-xl p-3" data-testid="unfiltered-counts">
        <div className="flex flex-wrap items-center gap-3">
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Active</div>
            <div className="text-2xl font-extrabold text-emerald-800" data-testid="count-active">{counts ? counts.active : "…"}</div>
          </div>
          <div className="rounded-lg bg-blue-50 border border-blue-200 px-4 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-blue-700">Follow-up</div>
            <div className="text-2xl font-extrabold text-blue-800" data-testid="count-followup">{counts ? counts.followup : "…"}</div>
          </div>
          <p className="text-xs text-gray-500 flex-1 min-w-[220px]">
            {userF ? `User: ${(counts?.users || []).find((u) => String(u.id) === String(userF))?.username || userF}` : "All users"} · {dateF ? `Date: ${dateF}` : "All dates"}.
            Active = Phone Picked → Active, counted on the day the call was completed. Follow-up = pending records, counted on their scheduled follow-up date.
          </p>
        </div>
        {/* One row per user, one column per configured status (the same list as the Status filter) + Follow-up + Total. Every column is shown
            for every user (0 where there is none); on a narrow screen the table scrolls sideways and the User column stays in view. */}
        {counts?.by_user?.length > 0 && (
          <div className="mt-3 overflow-x-auto border border-gray-100 rounded-lg" data-testid="count-by-user-wrap">
            <table className="text-sm min-w-max w-full" data-testid="count-by-user">
              <thead className="bg-gray-50">
                <tr className="text-left text-xs text-gray-500">
                  <th className="py-2 px-3 sticky left-0 bg-gray-50 z-10 border-r border-gray-100">User</th>
                  {(counts.statuses || []).map((st) => <th key={st.value} className="py-2 px-3 text-center whitespace-nowrap" data-testid={`th-${st.value}`}>{st.label}</th>)}
                  <th className="py-2 px-3 text-center whitespace-nowrap" data-testid="th-followup">Follow-up</th>
                  <th className="py-2 px-3 text-center whitespace-nowrap" data-testid="th-total">Total</th>
                </tr>
              </thead>
              <tbody>
                {counts.by_user.map((r) => (
                  <tr key={r.user_id} className="border-t border-gray-100" data-testid="count-user-row">
                    <td className="py-1.5 px-3 font-medium sticky left-0 bg-white z-10 border-r border-gray-100 whitespace-nowrap">{r.username}</td>
                    {(counts.statuses || []).map((st) => <td key={st.value} className="py-1.5 px-3 text-center font-semibold tabular-nums" data-testid={`c-${st.value}`}>{r.by_status?.[st.value] ?? 0}</td>)}
                    <td className="py-1.5 px-3 text-center font-semibold tabular-nums" data-testid="c-followup">{r.followup}</td>
                    <td className="py-1.5 px-3 text-center font-bold tabular-nums" data-testid="c-total">{r.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="px-3 py-2 text-[11px] text-gray-500 border-t border-gray-100">
              Each count equals the list filtered to that status and user. “Not Active” includes Wrong Number, Opponent and Not Interested; Follow-up is a scheduling flag on pending records, so a record can be in a status and in Follow-up. Total = the user&apos;s assigned unfiltered contacts{dateF ? " that fall on the selected date" : ""}.
            </p>
          </div>
        )}
      </div>

      {/* Bulk Remove Assignment */}
      {/* Search + bulk actions, directly above the list and kept in view while scrolling. */}
      <div className="sticky top-0 z-20 bg-white/95 backdrop-blur border border-gray-200 rounded-xl p-3 flex flex-wrap items-center gap-3 shadow-sm" data-testid="bulk-bar">
        <form className="flex items-center gap-2 flex-1 min-w-[240px] max-w-xl" data-testid="unfiltered-search-form" onSubmit={(e) => { e.preventDefault(); setPage(1); setSearch(q.trim()); }}>
          <div className="relative flex-1">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or phone…" aria-label="Search" data-testid="unfiltered-search"
              className="w-full border border-gray-200 rounded-lg pl-9 pr-8 py-2 text-sm outline-none focus:ring-2 focus:ring-[#164FA3]" />
            {q && <button type="button" onClick={() => { setQ(""); setSearch(""); setPage(1); }} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400"><X size={14} /></button>}
          </div>
          <button className="px-3 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">Search</button>
        </form>
        <button type="button" onClick={() => setBulkConfirm(true)} disabled={!removeCount || bulkBusy} data-testid="bulk-remove"
          className="inline-flex items-center gap-2 px-3 py-2 text-sm font-semibold rounded-lg border border-red-200 text-red-700 bg-white hover:bg-red-50 disabled:opacity-40 disabled:cursor-not-allowed">
          Bulk Remove Assignment{removeCount ? ` (${removeCount})` : ""}
        </button>
        <button type="button" onClick={() => setDelConfirm({ ids: allMatching ? null : [...sel.keys()], all: allMatching, count: selCount })} disabled={!selCount || delBusy} data-testid="bulk-delete"
          className="inline-flex items-center gap-2 px-3 py-2 text-sm font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed">
          Bulk Delete{selCount ? ` (${selCount})` : ""}
        </button>
        <button type="button" onClick={openConvert} disabled={!selCount || convBusy} data-testid="bulk-convert"
          className="inline-flex items-center gap-2 px-3 py-2 text-sm font-semibold rounded-lg border border-emerald-300 text-emerald-700 bg-white hover:bg-emerald-50 disabled:opacity-40 disabled:cursor-not-allowed">
          Convert Active to Contacts{selCount ? ` (${selCount})` : ""}
        </button>
        <span className="text-xs text-gray-600" data-testid="bulk-selected-count">{selCount} selected</span>
        {selCount > 0 && <button type="button" onClick={() => { setSel(new Map()); setAllMatching(false); }} className="text-xs text-gray-500 hover:underline" data-testid="bulk-clear">Clear selection</button>}
        {pageAllSelected && !allMatching && total > rows.length && !userF && !dateF && (
          <button type="button" onClick={() => setAllMatching(true)} className="text-xs font-semibold text-[#164FA3] hover:underline" data-testid="bulk-select-all-matching">
            Select all {total} call{total === 1 ? "" : "s"}{search ? " matching this search" : ""} (all pages)
          </button>
        )}
        {allMatching && <span className="text-xs text-gray-600" data-testid="bulk-all-note">All {total} call{total === 1 ? "" : "s"}{search ? " matching this search" : ""} are selected.</span>}
      </div>

      {convDlg && (
        <div className="fixed inset-0 z-[150] bg-black/50 flex items-center justify-center p-4" role="dialog" aria-modal="true" data-testid="convert-confirm">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-5">
            <h3 className="text-base font-bold text-gray-900">Convert Active records to Contacts</h3>
            {convDlg.loading ? <div className="py-6 text-center"><Loader2 className="animate-spin inline text-gray-400" size={18} /></div> : (
              <>
                <p className="text-sm text-gray-700 mt-2" data-testid="convert-eligible">
                  <span className="font-semibold">{convDlg.preview.eligible}</span> of {convDlg.preview.selected} selected record{convDlg.preview.selected === 1 ? " is" : "s are"} eligible (saved status Active, not yet converted).
                </p>
                {convDlg.preview.selected - convDlg.preview.eligible > 0 && (
                  <ul className="text-xs text-gray-500 mt-2 list-disc pl-5 space-y-0.5" data-testid="convert-skipped">
                    {convDlg.preview.counts.not_active > 0 && <li>{convDlg.preview.counts.not_active} not Active - will not be converted</li>}
                    {convDlg.preview.counts.already_converted > 0 && <li>{convDlg.preview.counts.already_converted} already converted to a Contact</li>}
                    {convDlg.preview.counts.no_phone + convDlg.preview.counts.no_name > 0 && <li>{convDlg.preview.counts.no_phone + convDlg.preview.counts.no_name} missing a name or phone number</li>}
                    {convDlg.preview.counts.not_found > 0 && <li>{convDlg.preview.counts.not_found} no longer exist</li>}
                  </ul>
                )}
                <p className="text-xs text-gray-500 mt-2">A Contact that already exists for the same number is linked, not duplicated, and keeps its own source.</p>
              </>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" onClick={() => setConvDlg(null)} disabled={convBusy} data-testid="convert-cancel" className="px-4 py-2 text-sm rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button type="button" onClick={confirmConvert} disabled={convBusy || convDlg.loading || !convDlg.preview?.eligible} data-testid="convert-confirm-yes"
                className="px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50">
                {convBusy ? "Converting…" : `Confirm${convDlg.preview?.eligible ? ` (${convDlg.preview.eligible})` : ""}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {err && <div className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-4 py-3">{err}</div>}

      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[880px]" data-testid="unfiltered-table">
            <thead>
              <tr className="bg-gray-50 text-left text-gray-500 text-xs uppercase tracking-wide">
                <th className="px-3 py-2.5 w-8"><input type="checkbox" checked={pageAllSelected} onChange={togglePage} disabled={!rows.length} aria-label="Select all calls" data-testid="bulk-select-page" /></th>
                <th className="px-4 py-2.5 font-semibold">Name</th>
                <th className="px-4 py-2.5 font-semibold">Phone Number</th>
                <th className="px-4 py-2.5 font-semibold">Zone</th>
                <th className="px-4 py-2.5 font-semibold">District</th>
                <th className="px-4 py-2.5 font-semibold">Assembly</th>
                <th className="px-4 py-2.5 font-semibold">Designation</th>
                <th className="px-4 py-2.5 font-semibold">Address</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
                <th className="px-4 py-2.5 font-semibold">Imported</th>
                <th className="px-4 py-2.5 font-semibold">Assigned to</th>
                <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading && !data ? (
                <tr><td colSpan={12} className="px-4 py-8 text-center text-gray-400"><Loader2 className="animate-spin inline" size={18} /></td></tr>
              ) : rows.length === 0 ? (
                <tr><td colSpan={12} className="px-4 py-8 text-center text-gray-400">{search || statusF ? "No unfiltered contacts match these filters." : "No unfiltered contacts yet — use Bulk Import to add some."}</td></tr>
              ) : rows.map((r) => (
                <tr key={r.id} data-testid="unfiltered-row" data-id={r.id} className="hover:bg-gray-50 cursor-pointer" title="Open details / Change Call Status"
                  onClick={(e) => { if (e.target.closest("input,select,button,a,label")) return; setOpenId(r.id); }}>
                  <td className="px-3 py-2"><input type="checkbox" checked={allMatching || sel.has(r.id)} disabled={allMatching} onChange={() => toggleRow(r)} aria-label={`Select ${r.person_name || r.phone_key}`} data-testid="bulk-select-row" /></td>
                  <td className="px-4 py-2 font-medium text-gray-900">{r.person_name || <span className="text-gray-300">—</span>}</td>
                  <td className="px-4 py-2 font-mono text-gray-700" data-testid="unfiltered-phone">{r.phone_key}</td>
                  <td className="px-4 py-2 text-gray-600">{r.zone || "—"}</td>
                  <td className="px-4 py-2 text-gray-600">{r.district || "—"}</td>
                  <td className="px-4 py-2 text-gray-600">{r.assembly || "—"}</td>
                  <td className="px-4 py-2 text-gray-600">{r.designation || "—"}</td>
                  <td className="px-4 py-2 text-gray-600 max-w-xs truncate">{r.address || "—"}</td>
                  <td className="px-4 py-2 text-xs whitespace-nowrap" data-testid="unfiltered-status">
                    {r.call_status_name
                      ? <span className="font-semibold text-gray-800">{r.call_status_name === "Phone Picked" && r.call_sentiment ? phonePickedLabel(r.call_sentiment) : r.call_status_name}</span>
                      : <span className="text-gray-300">—</span>}
                    {r.call_status_name === "Phone Picked" && r.call_sentiment ? <div className="text-gray-400">Phone Picked</div> : null}
                    {r.follow_up_date ? <div className="text-[#164FA3]">Follow-up {String(r.follow_up_date).slice(0, 10)}</div> : null}
                  </td>
                  <td className="px-4 py-2 text-gray-500 text-xs whitespace-nowrap">{fmtDate(r.created_at)}{r.file_name ? <div className="truncate max-w-[180px]">{r.file_name}</div> : null}</td>
                  <td className="px-4 py-2 text-xs whitespace-nowrap" data-testid="unfiltered-assignee">
                    {r.assigned_to ? <span className="font-medium text-gray-800">{r.assigned_to}</span> : <span className="text-gray-400">Unassigned</span>}
                    {r.assigned_to && <div className={r.completed_at ? "text-emerald-700" : "text-amber-700"}>{r.completed_at ? `Completed${r.call_status_name ? ` · ${r.call_status_name}` : ""}${r.wrong_number_reason ? ` · ${unfilteredWrongReasonLabel(r.wrong_number_reason) || r.wrong_number_reason}` : ""}` : "Pending"}</div>}
                    {!r.completed_at && (
                      <select value="" onChange={(e) => assignTo(r, e.target.value)} disabled={unassigning === r.id || !callers.length} aria-label="Assign to caller" data-testid="unfiltered-assign-select"
                        className="mt-1 block max-w-[150px] border border-gray-200 rounded px-1 py-0.5 text-[11px] bg-white">
                        <option value="">{r.assigned_to ? "Reassign to…" : "Assign to…"}</option>
                        {callers.filter((c) => String(c.user_id) !== String(r.assigned_to_user_id)).map((c) => <option key={c.user_id} value={c.user_id}>{c.caller_name}</option>)}
                      </select>
                    )}
                    {r.assigned_to && (
                      <button type="button" onClick={() => removeAssignment(r)} disabled={unassigning === r.id} data-testid="unfiltered-unassign"
                        className="mt-1 text-[11px] font-semibold text-red-600 hover:underline disabled:opacity-50">
                        {unassigning === r.id ? "Removing…" : "Remove assignment"}
                      </button>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <button type="button" onClick={() => setDelConfirm({ ids: [r.id], all: false, count: 1, single: true, name: r.person_name || r.phone_key })} disabled={delBusy} data-testid="unfiltered-delete"
                      className="text-xs font-semibold text-red-600 hover:bg-red-50 border border-red-200 rounded-lg px-2.5 py-1 disabled:opacity-50">Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {total > PAGE_SIZE && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100 text-sm text-gray-600">
            <span>Page {page} of {pages}</span>
            <div className="flex gap-2">
              <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-3 py-1.5 border border-gray-200 rounded-lg disabled:opacity-40 inline-flex items-center gap-1"><ChevronLeft size={14} /> Prev</button>
              <button disabled={page >= pages} onClick={() => setPage(page + 1)} className="px-3 py-1.5 border border-gray-200 rounded-lg disabled:opacity-40 inline-flex items-center gap-1">Next <ChevronRight size={14} /></button>
            </div>
          </div>
        )}
      </div>

      {data?.batches?.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-gray-100"><h2 className="text-sm font-bold text-gray-900">Imported files</h2><p className="text-xs text-gray-500 mt-0.5">Delete a file to remove it and every contact record imported from it.</p></div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[820px]" data-testid="unfiltered-batches">
              <thead><tr className="bg-gray-50 text-left text-gray-500 text-xs uppercase tracking-wide">
                <th className="px-4 py-2 font-semibold">File</th><th className="px-4 py-2 font-semibold">When</th><th className="px-4 py-2 font-semibold">By</th>
                <th className="px-4 py-2 font-semibold text-right">Total</th><th className="px-4 py-2 font-semibold text-right">Imported</th>
                <th className="px-4 py-2 font-semibold text-right">Duplicate / Skipped</th><th className="px-4 py-2 font-semibold text-right">Invalid / Missing Phone</th>
                <th className="px-4 py-2 font-semibold text-right">Records now</th><th className="px-4 py-2 font-semibold text-right">Action</th>
              </tr></thead>
              <tbody className="divide-y divide-gray-100">
                {data.batches.map((b) => (
                  <tr key={b.id} data-testid="batch-row" data-id={b.id}>
                    <td className="px-4 py-2 text-gray-800 max-w-[220px] truncate">{b.file_name || "—"}</td>
                    <td className="px-4 py-2 text-gray-500 whitespace-nowrap">{fmtDate(b.created_at)}</td>
                    <td className="px-4 py-2 text-gray-500">{b.imported_by || "—"}</td>
                    <td className="px-4 py-2 text-right font-semibold">{b.total_rows}</td>
                    <td className="px-4 py-2 text-right text-emerald-700">{b.imported}</td>
                    <td className="px-4 py-2 text-right text-amber-700">{b.duplicates}</td>
                    <td className="px-4 py-2 text-right text-red-600">{b.invalid}</td>
                    <td className="px-4 py-2 text-right font-semibold text-gray-800" data-testid="batch-remaining">{b.remaining ?? "—"}</td>
                    <td className="px-4 py-2 text-right">
                      <button type="button" onClick={() => setFileDel(b)} disabled={fileDelBusy} data-testid="batch-delete"
                        className="text-xs font-semibold text-red-600 hover:bg-red-50 border border-red-200 rounded-lg px-2.5 py-1 disabled:opacity-50 whitespace-nowrap">Delete File</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {showImport && (
        <ImportModal
          url="/api/unfiltered-contacts/import"
          title="Bulk Import — Unfiltered Contact"
          hint="Phone Number is mandatory (10-digit Indian mobile; +91 / 0 / spaces are fine). Optional columns: Name, District, Assembly, Designation, Address."
          addedLabel="successfully imported"
          invalidLabel="invalid / missing phone number"
          precheck={precheckFile}
          duplicateNote={(d) => (d?.duplicates > 0 ? (
            <div className="text-[11px] text-gray-500 mt-1.5" data-testid="unfiltered-dup-note">
              Duplicate / skipped: {d.duplicates_unfiltered} already in Unfiltered Contacts, {d.duplicates_contacts} already in Contacts, {d.duplicates_in_file} repeated in this file — existing records were left unchanged.
            </div>
          ) : null)}
          onClose={() => setShowImport(false)}
          onImported={() => { setPage(1); load(); setRefreshKey((k) => k + 1); }}
        />
      )}
    </div>
  );
}
