"use client";

import { useEffect, useRef, useState } from "react";
import { Printer, Loader2, Download, ExternalLink, X } from "lucide-react";

// Printer icon → builds the PDF on the server (url), then offers Download / Print / Open. The PDF stays available in the
// little panel (some browsers block a download that starts seconds after the click), until closed.
export default function PdfPrintButton({ url, title = "PDF", fileName = "report.pdf", testId, className = "" }) {
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(null);   // { href, name, kb }
  const [err, setErr] = useState("");
  const frameRef = useRef(null);
  useEffect(() => () => { if (ready?.href) URL.revokeObjectURL(ready.href); }, [ready]);

  async function make() {
    if (busy) return;
    setBusy(true); setErr("");
    try {
      const r = await fetch(url, { cache: "no-store" });
      const type = r.headers.get("content-type") || "";
      if (!r.ok || !/pdf/i.test(type)) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.message || `Could not create the PDF (error ${r.status}).`);
      }
      const blob = await r.blob();
      const name = (r.headers.get("content-disposition") || "").match(/filename="?([^"]+)"?/i)?.[1] || fileName;
      setReady((old) => { if (old?.href) URL.revokeObjectURL(old.href); return { href: URL.createObjectURL(new Blob([blob], { type: "application/pdf" })), name, kb: Math.max(1, Math.round(blob.size / 1024)) }; });
    } catch (e) { setErr(e.message || "Could not create the PDF."); } finally { setBusy(false); }
  }
  function print() {
    if (!ready) return;
    frameRef.current?.remove();
    const f = document.createElement("iframe");
    f.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    f.src = ready.href;
    f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch { window.open(ready.href, "_blank"); } };
    document.body.appendChild(f);
    frameRef.current = f;
  }

  return (
    <span className={`relative inline-flex ${className}`}>
      <button type="button" onClick={make} disabled={busy} title={`Create ${title} PDF (download / print)`} aria-label={`${title} PDF`} data-testid={testId}
        className="inline-flex items-center justify-center gap-1.5 h-9 px-2.5 rounded-lg border border-gray-300 bg-white text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Printer size={16} />} <span className="hidden sm:inline">PDF</span>
      </button>
      {(ready || err) && (
        <span className="absolute right-0 top-full mt-1.5 z-40 w-[290px] rounded-xl border border-gray-200 bg-white shadow-lg p-3 text-left" data-testid={testId ? `${testId}-panel` : undefined}>
          <span className="flex items-start gap-2">
            <span className="flex-1 min-w-0">
              {err ? <span className="block text-xs text-red-600">{err}</span> : (
                <>
                  <span className="block text-sm font-semibold text-gray-900">{title} PDF ready</span>
                  <span className="block text-[11px] text-gray-500 truncate">{ready.name} · {ready.kb} KB</span>
                </>
              )}
            </span>
            <button type="button" onClick={() => { setReady(null); setErr(""); }} aria-label="Close" className="text-gray-400 hover:text-gray-700"><X size={15} /></button>
          </span>
          {ready && (
            <span className="mt-2 flex gap-1.5">
              <a href={ready.href} download={ready.name} data-testid={testId ? `${testId}-download` : undefined}
                className="flex-1 inline-flex items-center justify-center gap-1 h-8 rounded-lg bg-[#164FA3] text-white text-xs font-semibold hover:bg-blue-800"><Download size={13} /> Download</a>
              <button type="button" onClick={print} data-testid={testId ? `${testId}-print` : undefined}
                className="flex-1 inline-flex items-center justify-center gap-1 h-8 rounded-lg border border-gray-300 text-xs font-semibold text-gray-700 hover:bg-gray-50"><Printer size={13} /> Print</button>
              <a href={ready.href} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center justify-center h-8 px-2 rounded-lg border border-gray-300 text-gray-600 hover:bg-gray-50" title="Open in a new tab"><ExternalLink size={13} /></a>
            </span>
          )}
        </span>
      )}
    </span>
  );
}
