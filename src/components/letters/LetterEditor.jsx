"use client";

import { Fragment, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Megaphone, FileDown, Save, Plus, Trash2, Loader2, FolderOpen, CopyPlus, X, Search, Users, ChevronDown, ChevronRight,
  ImagePlus, Settings2, ArrowUp, ArrowDown, RotateCcw, FileUp, Bold, AlignLeft, AlignCenter, AlignRight, AlignJustify,
  Type, Files, Copy, Printer, Italic, Underline, WrapText, PenLine, ArrowLeft, ArrowRight, TableCellsMerge, TableCellsSplit, Square, Circle, Minus, Image as ImageIcon, Shapes, PanelTop, BadgeCheck, FilePen, ClipboardPaste, Eye, EyeOff, Camera,
} from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { RichField, FormatToolbar, RICH_CSS } from "@/components/letters/RichText";
import {
  TEMPLATES, FONTS, STYLE_BLOCKS, DEFAULT_STYLES, newDocument, normalizeDocument, blankPage, blockStyle, boldRuns, fontFamilyName,
  docHeadline, PAGE_W, PAGE_H, SWOOSH_ORANGE, SWOOSH_GREEN, GREY_ARC, DEFAULT_LETTERHEAD,
  HEADER_LAYOUTS, headerMetrics, rowCells, normalizeMerges, MAX_SIGNATURES, newSignature, SIG_AREAS, SIG_IMG_POS, coveredSigGeometry, newTable, newTextBlock, TABLE_HEAD_BG, DEFAULT_GREY,
  resolveTextStyle, letterheadBase, LETTERHEAD_LINES, nameColumnIndex, rowNameText, rowPhotoFor, rowShade, textOn, serialFlex, serialNeed, serialHeadPieces, normSerialW, SERIAL_WIDTHS, SERIAL_PAD, pageFit, normalizePageLayout, LAYOUT_MODES, refSlots, refBase, titleAvail, CONTENT_W, ITALIC_FAMILY,
} from "@/lib/letterTemplates";
import { docToText } from "@/lib/richText";
import { resolvePaste, readStoredClip } from "@/lib/announcementClip";

// ANNOUNCEMENT — edit a party-letterhead document (Announcement table, Letter, Appointment Letter, Notice, or a blank
// letterhead for any other form) with one or more pages, choose fonts / bold / size / alignment for each text block, and
// export it as PDF (the PDF can be uploaded again later to keep editing). Left: settings for the selected page and the
// whole document. Right: every page as a live A4 preview drawn from the SAME document object the PDF is built from —
// table cells, title, subtitle, Ref. No. and Dated can be typed straight into the preview; click a page to select it.
const BLUE = "#0B3A9A";
const inpBase = "h-9 px-2.5 rounded-lg border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#164FA3]/30";
const inp = `w-full ${inpBase}`;
const area = "w-full px-2.5 py-2 rounded-lg border border-gray-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#164FA3]/30";
const ALIGN_ICON = { left: AlignLeft, center: AlignCenter, right: AlignRight, justify: AlignJustify };
const FONT_FACES = FONTS.map((f) => `@font-face{font-family:'${fontFamilyName(f.key)}';src:url('/fonts/${f.regular}') format('truetype');font-weight:400;font-display:swap}
@font-face{font-family:'${fontFamilyName(f.key)}';src:url('/fonts/${f.bold}') format('truetype');font-weight:700;font-display:swap}`).join("\n");

// Read an uploaded picture, shrink it to at most maxDim px (keeps PDFs small) → { url (data URL), w, h }.
// PNG stays PNG (transparent signatures / logos); everything else becomes JPEG.
function readImage(file, maxDim = 1600) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve(null);
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) return reject(new Error("Please choose a PNG, JPG or WEBP image."));
    if (file.size > 15 * 1024 * 1024) return reject(new Error("Image is too large (max 15 MB)."));
    const src = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      const k = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const png = file.type === "image/png";
      const ctx = c.getContext("2d");
      if (!png) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); }
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(src);
      resolve({ url: c.toDataURL(png ? "image/png" : "image/jpeg", 0.86), w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => { URL.revokeObjectURL(src); reject(new Error("Could not read the image.")); };
    img.src = src;
  });
}

// POST/PUT a document to the letters API. Big documents (photos, signatures) are gzipped in the browser first so the
// request stays under the live server's request-size limit; the API accepts both forms.
async function sendLetter(url, payload, method = "POST") {
  const json = JSON.stringify(payload);
  if (json.length > 100000 && typeof CompressionStream !== "undefined") {
    try {
      const gz = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
      return fetch(url, { method, headers: { "Content-Type": "application/octet-stream", "X-Body-Encoding": "gzip" }, body: gz });
    } catch { /* fall back to plain JSON */ }
  }
  return fetch(url, { method, headers: { "Content-Type": "application/json" }, body: json });
}
// A failed response → a message that says what actually went wrong (status + server reason + what to do).
async function failText(r, what) {
  const t = await r.text().catch(() => "");
  let reason = "";
  try { reason = JSON.parse(t).message || ""; } catch { reason = t.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160); }
  const hint = r.status === 413 ? " The document is too big for the server — use smaller photos / images."
    : r.status === 502 || r.status === 503 || r.status === 504 ? " The server took too long or was busy — please try again."
      : r.status === 401 ? " Your login has expired — please sign in again." : "";
  return `${what} (error ${r.status})${reason ? `: ${reason}` : ""}.${hint}`;
}

// SIGNATURE BACKGROUND REMOVAL — a photographed / scanned signature arrives on white, grey or yellowish paper, which
// printed as a grey box on the letter. The paper colour is measured (the bright end of the picture), every pixel close
// to it becomes fully transparent, the ink keeps its own colour (blue / black) with a soft edge, and the empty margins
// are trimmed. Result: a transparent PNG with only the strokes. Runs automatically on upload and for signatures saved
// before this existed.
export function cleanSignature(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(src);
    const img = new window.Image();
    img.onload = () => {
      try {
        const k = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * k)), h = Math.max(1, Math.round(img.naturalHeight * k));
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        const x = c.getContext("2d", { willReadFrequently: true });
        x.drawImage(img, 0, 0, w, h);
        const d = x.getImageData(0, 0, w, h), a = d.data;
        // Paper brightness is measured LOCALLY (a phone photo is lit unevenly — darker at one side / in a shadow): the picture
        // is cut into tiles, each tile's paper = the 85th-percentile brightness of its pixels (ink is a small part of any tile),
        // and every pixel is compared with the paper around it (bilinear between tile centres). Close to its paper →
        // transparent; much darker → ink, fully opaque; in between → a soft edge.
        const T = Math.max(12, Math.round(Math.max(w, h) / 24));
        const tx = Math.ceil(w / T), ty = Math.ceil(h / T);
        const lumAt = (i) => 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
        const paperT = new Float32Array(tx * ty);
        for (let by = 0; by < ty; by++) for (let bx = 0; bx < tx; bx++) {
          const hist = new Uint32Array(256); let n = 0;
          for (let y = by * T; y < Math.min(h, (by + 1) * T); y++) for (let xx = bx * T; xx < Math.min(w, (bx + 1) * T); xx++) {
            const i = (y * w + xx) * 4; if (a[i + 3] < 128) continue; hist[Math.round(lumAt(i))]++; n++;
          }
          let acc = 0, v = 255;
          if (n) for (let q = 0; q < 256; q++) { acc += hist[q]; if (acc >= n * 0.85) { v = q; break; } }
          paperT[by * tx + bx] = v;
        }
        // A tile that is mostly ink reads darker than real paper: lift it to its brighter neighbours.
        const lifted = paperT.slice();
        for (let by = 0; by < ty; by++) for (let bx = 0; bx < tx; bx++) {
          let m = 0; for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const X = bx + ox, Y = by + oy; if (X >= 0 && Y >= 0 && X < tx && Y < ty) m = Math.max(m, paperT[Y * tx + X]); }
          lifted[by * tx + bx] = Math.max(paperT[by * tx + bx], m - 12);
        }
        const paperAt = (px, py) => {
          const fx = Math.min(tx - 1, Math.max(0, px / T - 0.5)), fy = Math.min(ty - 1, Math.max(0, py / T - 0.5));
          const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(tx - 1, x0 + 1), y1 = Math.min(ty - 1, y0 + 1), u = fx - x0, v = fy - y0;
          return (lifted[y0 * tx + x0] * (1 - u) + lifted[y0 * tx + x1] * u) * (1 - v) + (lifted[y1 * tx + x0] * (1 - u) + lifted[y1 * tx + x1] * u) * v;
        };
        let minX = w, minY = h, maxX = -1, maxY = -1;
        for (let i = 0; i < a.length; i += 4) {
          const p = i / 4, px = p % w, py = (p - px) / w;
          const lum = lumAt(i), paper = paperAt(px, py);
          const cut = paper - 30, full = Math.max(0, paper - 95);   // ≥ cut → transparent, ≤ full → fully opaque
          let alpha = lum >= cut ? 0 : lum <= full ? 255 : Math.round(((cut - lum) / (cut - full)) * 255);
          alpha = Math.min(alpha, a[i + 3]);
          a[i + 3] = alpha;
          if (alpha > 0) {
            // deepen faint ink a little so it prints crisply
            const f = lum > 90 ? 0.75 : 1; a[i] *= f; a[i + 1] *= f; a[i + 2] *= f;
          }
          if (alpha > 40) { if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py; }
        }
        x.putImageData(d, 0, 0);
        if (maxX < 0) return resolve(c.toDataURL("image/png"));           // nothing dark found — keep as is (transparent)
        const pad = 4, cx = Math.max(0, minX - pad), cy = Math.max(0, minY - pad);
        const cw = Math.min(w - cx, maxX - minX + 1 + pad * 2), ch = Math.min(h - cy, maxY - minY + 1 + pad * 2);
        const o = document.createElement("canvas"); o.width = cw; o.height = ch;
        o.getContext("2d").drawImage(c, cx, cy, cw, ch, 0, 0, cw, ch);
        resolve(o.toDataURL("image/png"));
      } catch { resolve(src); }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

// width / height of an image (0 when it cannot be read).
function imgAspect(src) {
  return new Promise((resolve) => {
    if (!src) return resolve(0);
    const im = new window.Image();
    im.onload = () => resolve(im.naturalHeight ? Math.round((im.naturalWidth / im.naturalHeight) * 1000) / 1000 : 0);
    im.onerror = () => resolve(0);
    im.src = src;
  });
}

function Section({ title, open, onToggle, children, right, testId }) {
  return (
    <div className="border border-gray-100 rounded-xl bg-white" data-testid={testId}>
      <button type="button" onClick={onToggle} className="w-full flex items-center gap-2 px-3 py-2.5 text-sm font-semibold text-gray-800 text-left">
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}<span className="min-w-0">{title}</span>
        <span className="ml-auto shrink-0" onClick={(e) => e.stopPropagation()}>{right}</span>
      </button>
      {open && <div className="px-3 pb-3 space-y-2.5">{children}</div>}
    </div>
  );
}
function Toggle({ checked, onChange, label, testId }) {
  return (
    <label className="flex w-fit items-center gap-1.5 text-xs font-medium text-gray-600 cursor-pointer select-none">
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} className="accent-[#164FA3]" data-testid={testId} /> {label}
    </label>
  );
}
function Field({ label, children }) {
  return <label className="block"><span className="text-[11px] font-semibold text-gray-500">{label}</span><div className="mt-0.5">{children}</div></label>;
}

// Inline-editable text in the preview (looks like print, edits like an input).
function Inline({ value, onChange, className = "", style, placeholder = "", testId }) {
  return <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} data-testid={testId}
    className={`bg-transparent outline-none focus:bg-yellow-50/70 rounded-sm ${className}`} style={style} />;
}

const css = (st, extra = {}) => ({ fontFamily: `'${st.family}', sans-serif`, fontSize: st.size, fontWeight: st.bold ? 700 : 400, ...extra });
const Rich = ({ text }) => boldRuns(text).map((r, i) => (r.b ? <b key={i} style={{ fontWeight: 700 }}>{r.t}</b> : <Fragment key={i}>{r.t}</Fragment>));

// ---- INDIVIDUAL ELEMENT STYLES in the preview — the same maths as the PDF (lib/pdf/letterPdf.js): rs = an element's
// resolved style { family, size, bold, italic, underline, color, align, wrap }; Wrap OFF = one line, shrunk to fit.
const famOf = (rs) => (rs.italic ? ITALIC_FAMILY : rs.family);
const rsCss = (rs, size, extra = {}) => ({
  fontFamily: `'${famOf(rs)}', sans-serif`, fontSize: size ?? rs.size, fontWeight: rs.bold ? 700 : 400, fontStyle: "normal",
  textDecoration: rs.underline ? "underline" : "none", ...(rs.color ? { color: rs.color } : {}), ...extra,
});
let measureCtx = null;
function measureText(text, family, bold, size) {
  const lines = String(text ?? "").split("\n");
  if (typeof document === "undefined") return Math.max(0, ...lines.map((l) => l.length * size * 0.55));
  measureCtx ||= document.createElement("canvas").getContext("2d");
  measureCtx.font = `${bold ? 700 : 400} ${size}px '${family}', sans-serif`;
  return Math.max(0, ...lines.map((l) => measureCtx.measureText(l).width));
}
function fitSizeC(text, rs, avail) {
  if (rs.wrap || !avail) return rs.size;
  const w = measureText(text, famOf(rs), rs.bold, rs.size);
  return w > avail ? Math.max(2, (rs.size * avail) / w * 0.995) : rs.size;
}
// Re-render once the bundled fonts have loaded (text widths depend on them).
function useFontsReady() {
  const [, setN] = useState(0);
  useEffect(() => {
    if (typeof document === "undefined" || !document.fonts) return undefined;
    let on = true;
    const bump = () => on && setN((x) => x + 1);
    document.fonts.ready.then(bump);
    document.fonts.addEventListener?.("loadingdone", bump);
    return () => { on = false; document.fonts.removeEventListener?.("loadingdone", bump); };
  }, []);
}
// A text typed straight into the preview, in its element's own style. Wrap ON → grows onto more lines; OFF → one line.
function EditText({ value, onChange, rs, avail = 0, width, testId, className = "", style = {}, placeholder = "" }) {
  const ref = useRef(null);
  const size = fitSizeC(value || " ", rs, avail);
  const st = rsCss(rs, size, { textAlign: rs.align, padding: 0, ...style, width });
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && rs.wrap) { el.style.height = "0px"; el.style.height = `${el.scrollHeight}px`; }
  });
  const cls = `bg-transparent outline-none focus:bg-yellow-50/70 rounded-sm ${className}`;
  return rs.wrap
    ? <textarea ref={ref} rows={1} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))} data-testid={testId} data-wrap="1" data-size={size}
      className={`${cls} resize-none overflow-hidden block`} style={{ ...st, lineHeight: 1.25 }} />
    : <input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} data-testid={testId} data-wrap="0" data-size={size} className={cls} style={st} />;
}
// One letterhead line in its own style (mirrors the PDF's letterhead text).
function LhText({ lh, k, text, width, align = "left", style = {} }) {
  if (!text) return null;
  const rs = resolveTextStyle({ ...letterheadBase(lh, k), family: "LF-noto" }, lh.text_styles?.[k]);
  const size = fitSizeC(text, rs, width);
  return <div data-testid={`pv-lh-${k}`} data-size={size}
    style={rsCss(rs, size, { lineHeight: k === "party_name" ? 1.25 : undefined, textAlign: lh.text_styles?.[k]?.align || align, whiteSpace: rs.wrap ? "pre-wrap" : "pre", ...style })}>{text}</div>;
}

const FONT_SIZES = [5, 6, 7, 7.5, 8, 9, 9.5, 10, 10.5, 11, 12, 13, 14, 16, 17, 18, 20, 22, 24, 26, 28, 32, 36];
// Formatting control for ONE element (Ref. No., Dated, a Title, a table heading, SRL numbers, a letterhead line…).
// value = the element's own overrides; base = what it looks like without them. Changes affect only this element.
function StyleEditor({ label, value, base, onChange, testId, noColor = false, aligns = ["left", "center", "right"], children }) {
  const v = value || {};
  const eff = {
    size: v.size ?? base.size, bold: v.bold ?? !!base.bold, italic: v.italic ?? !!base.italic, underline: v.underline ?? !!base.underline,
    color: v.color ?? base.color ?? "#111111", align: v.align ?? base.align, wrap: v.wrap ?? (base.wrap ?? true), font: v.font ?? "",
  };
  const set = (p) => onChange({ ...v, ...p });
  const sizes = [...new Set([...FONT_SIZES, eff.size])].sort((a, b) => a - b);
  const btn = (on) => `w-7 h-7 shrink-0 rounded-md border inline-flex items-center justify-center ${on ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`;
  const step = (d) => set({ size: Math.max(5, Math.min(72, Math.round((eff.size + d) * 2) / 2)) });
  return (
    <div className="rounded-lg border border-gray-100 p-2 space-y-1.5" data-testid={testId}>
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-semibold text-gray-700 flex-1 min-w-0 truncate">{label}</span>
        {Object.keys(v).length > 0 && <button type="button" onClick={() => onChange({})} className="text-[11px] text-gray-500 hover:text-gray-800 inline-flex items-center gap-1" data-testid={`${testId}-reset`}><RotateCcw size={11} /> Reset</button>}
      </div>
      <div className="flex items-center gap-1 flex-wrap">
        <button type="button" onClick={() => step(-0.5)} className={btn(false)} title="Smaller" data-testid={`${testId}-dec`}>−</button>
        <select className={`${inpBase} h-7 w-[66px] shrink-0 px-1 text-xs`} value={eff.size} onChange={(e) => set({ size: Number(e.target.value) })} data-testid={`${testId}-size`} aria-label={`${label} size`}>
          {sizes.map((n) => <option key={n} value={n}>{n} pt</option>)}
        </select>
        <button type="button" onClick={() => step(0.5)} className={btn(false)} title="Bigger" data-testid={`${testId}-inc`}>+</button>
        <button type="button" onClick={() => set({ bold: !eff.bold })} className={btn(eff.bold)} title="Bold" aria-pressed={eff.bold} data-testid={`${testId}-bold`}><Bold size={13} /></button>
        <button type="button" onClick={() => set({ italic: !eff.italic })} className={btn(eff.italic)} title="Italic" aria-pressed={eff.italic} data-testid={`${testId}-italic`}><Italic size={13} /></button>
        <button type="button" onClick={() => set({ underline: !eff.underline })} className={btn(eff.underline)} title="Underline" aria-pressed={eff.underline} data-testid={`${testId}-underline`}><Underline size={13} /></button>
        {!noColor && <input type="color" value={eff.color} onChange={(e) => set({ color: e.target.value })} className="w-7 h-7 rounded border border-gray-200 shrink-0" title="Text colour" data-testid={`${testId}-color`} />}
        {aligns && aligns.map((a) => {
          const Icon = ALIGN_ICON[a];
          return <button key={a} type="button" onClick={() => set({ align: a })} className={btn(eff.align === a)} title={`Align ${a}`} aria-pressed={eff.align === a} data-testid={`${testId}-${a}`}><Icon size={13} /></button>;
        })}
        <button type="button" onClick={() => set({ wrap: !eff.wrap })} aria-pressed={eff.wrap} data-testid={`${testId}-wrap`}
          title={eff.wrap ? "Wrap text ON — long text continues on the next line" : "Wrap text OFF — kept on one line, shrunk to fit"}
          className={`h-7 px-1.5 shrink-0 rounded-md border inline-flex items-center gap-1 text-[11px] font-semibold ${eff.wrap ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}>
          <WrapText size={13} /> Wrap {eff.wrap ? "on" : "off"}</button>
      </div>
      <select className={`${inpBase} h-7 w-full px-1.5 text-xs`} value={eff.font} onChange={(e) => set({ font: e.target.value })} data-testid={`${testId}-font`} aria-label={`${label} font`}>
        <option value="">Default font</option>
        {FONTS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
      </select>
      {children}
    </div>
  );
}

// Letterhead preview in the chosen design (mirrors the PDF's Letterhead).
function LetterheadPreview({ lh }) {
  useFontsReady();
  const m = headerMetrics(lh);
  const L = lh.layout;
  const font = { fontFamily: "'LF-noto', sans-serif" };
  const symW = L === "centered" ? 80 : 110;
  const symbol = (
    <div className="flex flex-col items-end">
      {lh.symbol_img ? <img src={lh.symbol_img} alt="" style={{ width: 70, height: 26, objectFit: "contain" }} />
        : <img src="/letter/broom.png" alt="Broom" data-testid="pv-broom" style={{ width: 76, height: 24, objectFit: "contain" }} />}
      <LhText lh={lh} k="symbol_label" text={lh.symbol_label} width={symW} align={undefined} style={{ marginTop: 3, maxWidth: symW }} />
    </div>
  );
  const footerY = PAGE_H - m.bottom + 6;
  return (
    <>
      <svg width={PAGE_W} height={PAGE_H} viewBox={`0 0 ${PAGE_W} ${PAGE_H}`} className="absolute inset-0 pointer-events-none">
        {lh.show_arc && L !== "none" && <path d={GREY_ARC} fill="#E6E7EA" />}
        {L === "classic" && <><path d={SWOOSH_ORANGE} fill={lh.color_a} /><path d={SWOOSH_GREEN} fill={lh.color_b} /></>}
        {L === "centered" && <><rect x="0" y="88" width={PAGE_W} height="6" fill={lh.color_a} /><rect x="0" y="96" width={PAGE_W} height="6" fill={lh.color_b} /></>}
        {L === "minimal" && <><rect x="20" y="70" width={PAGE_W - 40} height="2.2" fill={lh.color_a} /><rect x="20" y="74" width={PAGE_W - 40} height="1" fill={lh.color_b} /></>}
        {lh.show_footer && !lh.footer_img && <line x1="18" y1={footerY} x2={PAGE_W - 18} y2={footerY} stroke="#1F2A44" strokeWidth="1.2" />}
      </svg>
      {L === "classic" && (<>
        <div className="absolute" style={{ top: 8, left: 20, width: 400, ...font }}>
          <LhText lh={lh} k="party_name" text={lh.party_name} width={400} />
          <LhText lh={lh} k="address" text={lh.address} width={400} style={{ marginTop: 1 }} />
          <LhText lh={lh} k="contact" text={lh.contact} width={400} style={{ marginTop: 1 }} />
        </div>
        <div className="absolute" style={{ top: 14, right: 16, width: 110, ...font }}>{symbol}</div>
      </>)}
      {L === "centered" && (<>
        <div className="absolute text-center" style={{ top: 10, left: 90, width: PAGE_W - 180, ...font }}>
          <LhText lh={lh} k="party_name" text={lh.party_name} width={PAGE_W - 180} align="center" />
          <LhText lh={lh} k="address" text={lh.address} width={PAGE_W - 180} align="center" style={{ marginTop: 2 }} />
          <LhText lh={lh} k="contact" text={lh.contact} width={PAGE_W - 180} align="center" style={{ marginTop: 1 }} />
        </div>
        <div className="absolute" style={{ top: 16, right: 16, width: 80, ...font }}>{symbol}</div>
      </>)}
      {L === "minimal" && (<>
        <div className="absolute" style={{ top: 10, left: 20, width: 420, ...font }}>
          <LhText lh={lh} k="party_name" text={lh.party_name} width={420} />
          <LhText lh={lh} k="address" text={[lh.address, lh.contact].filter(Boolean).join("  ·  ")} width={420} style={{ marginTop: 2 }} />
        </div>
        <div className="absolute" style={{ top: 10, right: 16, width: 110, ...font }}>{symbol}</div>
      </>)}
      {L === "image" && (lh.header_img
        ? <img src={lh.header_img} alt="Header" className="absolute top-0 left-0" style={{ width: PAGE_W, height: m.imgH, objectFit: "fill" }} data-testid="pv-header-img" />
        : <div className="absolute top-2 left-0 right-0 text-center text-[11px] text-gray-400">Upload your header image in “Letterhead & header”</div>)}
      {lh.show_footer && (lh.footer_img
        ? <img src={lh.footer_img} alt="Footer" className="absolute left-0" style={{ top: PAGE_H - m.fImgH, width: PAGE_W, height: m.fImgH, objectFit: "fill" }} />
        : <div className="absolute" style={{ top: footerY + 6, left: 20, width: PAGE_W - 40, ...font }}>
          <LhText lh={lh} k="footer1" text={lh.footer1} width={PAGE_W - 40} align="center" />
          <LhText lh={lh} k="footer2" text={lh.footer2} width={PAGE_W - 40} align="center" style={{ marginTop: 2 }} />
        </div>)}
    </>
  );
}

// Photos & shapes on the page — drag to move, drag the blue corner to resize (positions in page points).
function ItemsLayer({ items, scale, selId, onSelect, onChange }) {
  const start = (e, it, mode) => {
    e.stopPropagation(); e.preventDefault();
    onSelect(it.id);
    const sx = e.clientX, sy = e.clientY, o = { x: it.x, y: it.y, w: it.w, h: it.h };
    const ratio = o.h / o.w;
    const move = (ev) => {
      const dx = (ev.clientX - sx) / scale, dy = (ev.clientY - sy) / scale;
      if (mode === "move") onChange(it.id, { x: Math.round(o.x + dx), y: Math.round(o.y + dy) });
      else {
        const w = Math.max(8, Math.round(o.w + dx));
        const h = it.type === "line" ? o.h : it.type === "image" && !ev.shiftKey ? Math.max(8, Math.round(w * ratio)) : Math.max(8, Math.round(o.h + dy));
        onChange(it.id, { w, h });
      }
    };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  return items.map((it) => {
    const sel = it.id === selId;
    const fill = it.fill === "transparent" ? "transparent" : it.fill;
    let inner = null;
    if (it.type === "image") inner = <img src={it.src} alt="" draggable={false} style={{ width: "100%", height: "100%", objectFit: it.fit, borderRadius: it.radius, border: it.sw ? `${it.sw}px solid ${it.stroke}` : "none", boxSizing: "border-box" }} />;
    else if (it.type === "line") inner = <svg width={it.w} height={it.h} className="block"><line x1="0" y1={it.h / 2} x2={it.w} y2={it.h / 2} stroke={it.stroke} strokeWidth={Math.max(0.5, it.sw)} /></svg>;
    else {
      const half = it.sw / 2;
      inner = (
        <>
          <svg width={it.w} height={it.h} className="absolute inset-0">
            {it.type === "ellipse"
              ? <ellipse cx={it.w / 2} cy={it.h / 2} rx={Math.max(1, it.w / 2 - half)} ry={Math.max(1, it.h / 2 - half)} fill={fill === "transparent" ? "none" : fill} stroke={it.sw ? it.stroke : "none"} strokeWidth={it.sw} />
              : <rect x={half} y={half} width={Math.max(1, it.w - it.sw)} height={Math.max(1, it.h - it.sw)} rx={it.radius} ry={it.radius} fill={fill === "transparent" ? "none" : fill} stroke={it.sw ? it.stroke : "none"} strokeWidth={it.sw} />}
          </svg>
          {it.text && <div className="absolute inset-0 flex items-center px-1.5" style={{ justifyContent: { left: "flex-start", center: "center", right: "flex-end" }[it.align] }}>
            <div style={{ fontFamily: "'LF-noto', sans-serif", fontSize: it.size, fontWeight: it.bold ? 700 : 400, color: it.color, textAlign: it.align, whiteSpace: "pre-wrap", width: "100%" }}>{it.text}</div>
          </div>}
        </>
      );
    }
    return (
      <div key={it.id} data-testid="pv-item" data-type={it.type} onPointerDown={(e) => start(e, it, "move")} onMouseDown={(e) => e.stopPropagation()}
        className="absolute select-none" title="Drag to move · blue corner to resize"
        style={{ left: it.x, top: it.y, width: it.w, height: it.h, opacity: it.opacity, cursor: "move", touchAction: "none", outline: sel ? "1.5px dashed #164FA3" : "none", outlineOffset: 2, zIndex: 5 }}>
        {inner}
        {sel && <span onPointerDown={(e) => start(e, it, "resize")} data-testid="pv-item-resize" title="Drag to resize (images keep their shape; hold Shift to stretch)"
          style={{ position: "absolute", right: -6, bottom: -6, width: 12, height: 12, background: "#164FA3", border: "2px solid #fff", borderRadius: 3, cursor: "nwse-resize" }} />}
      </div>
    );
  });
}

// One A4 page preview (PDF points = CSS px, scaled to the available width).
// ---- CONTACT PHOTO beside a name in a table (v0.1.748) ----------------------------------------------------------------
// urls: contact id → its current registered photo URL (read live from the Contact page; never copied into the letter).
const PhotoCtx = createContext({ urls: {}, add: () => {}, openKey: null, setOpenKey: () => {} });
const PHOTO_W = 22, PHOTO_H = 26;   // same size as the PDF (letterPdf PHOTO_*)
// The small camera button of a Name cell: enter the phone number → the contact's registered photo is linked to this row.
function PhotoFetch({ table, ri, entry, onLink, onUnlink }) {
  const { add, openKey, setOpenKey } = useContext(PhotoCtx);
  const key = `${table.id}:${ri}`;
  const open = openKey === key;   // one popup at a time, across every table
  const setOpen = (v) => setOpenKey((k) => { const on = typeof v === "function" ? v(k === key) : v; return on ? key : (k === key ? null : k); });
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);   // { ok, text }
  const name = rowNameText(table, ri);
  const fetchPhoto = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/letters/contact-photo?phone=${encodeURIComponent(phone)}&name=${encodeURIComponent(name)}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg({ ok: false, text: d.message || "Could not look up this number." }); return; }
      if (!d.photo_url) { setMsg({ ok: false, text: d.message || "No photo is registered for this contact." }); return; }
      add(d.contact_id, d.photo_url);
      onLink({ contact_id: d.contact_id, name, phone: d.phone });
      setMsg({ ok: true, text: `Photo of ${d.name} added.` });
      setTimeout(() => setOpen(false), 900);
    } catch { setMsg({ ok: false, text: "Network error — try again." }); }
    finally { setBusy(false); }
  };
  const stop = (e) => e.stopPropagation();
  return (
    <span className={`absolute top-0.5 right-0.5 ${open ? "z-50" : "z-20"} print:hidden`} data-noprint="1" onMouseDown={stop} style={{ fontFamily: "sans-serif" }}>
      <button type="button" title={name ? `Fetch the contact photo of ${name} by phone number` : "Type the name first, then fetch the photo by phone number"}
        onClick={() => { setOpen((o) => !o); setMsg(null); setPhone(entry?.phone || ""); }} disabled={!name}
        className={`w-5 h-5 inline-flex items-center justify-center rounded border bg-white/90 text-[#164FA3] border-gray-300 hover:bg-[#164FA3] hover:text-white disabled:opacity-30 ${open || entry ? "opacity-100" : "opacity-40 group-hover/ph:opacity-100"}`}
        data-testid="letter-photo-btn"><Camera size={11} /></button>
      {open && (
        <span className="absolute right-0 top-6 w-60 bg-white border border-gray-200 rounded-lg shadow-lg p-2.5 text-left block" data-testid="letter-photo-pop" style={{ fontSize: 12, fontWeight: 400, color: "#111", textDecoration: "none", lineHeight: 1.3 }}>
          <span className="block font-semibold text-gray-700 mb-1 truncate">Photo of {name}</span>
          <span className="flex gap-1.5">
            <input autoFocus value={phone} onChange={(e) => setPhone(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") fetchPhoto(); if (e.key === "Escape") setOpen(false); }}
              placeholder="Phone number" inputMode="tel" className="flex-1 min-w-0 h-7 border border-gray-300 rounded px-2 text-xs" data-testid="letter-photo-phone" />
            <button type="button" onClick={fetchPhoto} disabled={busy || phone.replace(/\D/g, "").length < 10}
              className="h-7 px-2 rounded bg-[#164FA3] text-white text-xs font-semibold disabled:opacity-40" data-testid="letter-photo-fetch">{busy ? "…" : "Fetch"}</button>
          </span>
          {msg && <span className={`block mt-1.5 text-[11px] ${msg.ok ? "text-emerald-700" : "text-red-600"}`} data-testid="letter-photo-msg">{msg.text}</span>}
          {entry && <button type="button" onClick={() => { onUnlink(); setOpen(false); }} className="mt-1.5 text-[11px] text-gray-500 hover:text-red-600 underline" data-testid="letter-photo-remove">Remove photo from this row</button>}
          <span className="block mt-1 text-[10px] text-gray-400">The photo comes from the Contact page (registered number).</span>
        </span>
      )}
    </span>
  );
}

function PagePreview({ onSigUpload, doc, page, index, total, scale, selected, onSelect, setPage, setCell, setBlock, setDoc, cellSel, onCell, selItem, onSelectItem, onItemChange, active, setActive, onEditor, onBlock, selTableId, onSelectTable, selSrl, onSrl, onMeasure }) {
  const { urls: photoUrls } = useContext(PhotoCtx);
  useFontsReady();
  const isActive = (key, r, c) => !!active && active.page === index && active.key === key && (key !== "cell" || (active.r === r && active.c === c));
  const field = (key) => ({ active: isActive(key), onActivate: () => { onSelect(); setActive({ page: index, key }); }, onEditor });
  const pageRef = useRef(null);
  const contentRef = useRef(null);
  const [height, setHeight] = useState(PAGE_H);
  const lh = doc.letterhead;
  const hm = headerMetrics(lh);
  // SINGLE-PAGE LAYOUT — one fixed A4 sheet; the content is laid out CONTENT_W wide and scaled by k (same maths as the PDF).
  const lay = normalizePageLayout(page.layout);
  const fit = pageFit(lay, hm);
  const fixedPage = lay.mode !== "flow";
  const gp = (v) => v * fit.gap;   // section spacing
  useEffect(() => {
    if (!fixedPage && pageRef.current) setHeight(Math.max(PAGE_H, pageRef.current.scrollHeight));
    else if (fixedPage && height !== PAGE_H) setHeight(PAGE_H);
    // The content's natural height (at 100%) — stored on the page so the PDF applies exactly the same scale.
    const el = contentRef.current;
    if (el && onMeasure) {
      const hNat = Math.round((fixedPage ? el.offsetHeight : el.offsetHeight - hm.top - hm.bottom) * 10) / 10;
      if (hNat > 0 && Math.abs(hNat - (lay.measured_h || 0)) > 0.5) onMeasure(hNat);
    }
  });
  const st = (k) => blockStyle(doc, k);
  const base = fontFamilyName(doc.font);
  const copy = doc.copy_to.filter((x) => x.trim());
  const title = st("title"), sub = st("subtitle"), to = st("to"), subj = st("subject"), body = st("body"), th = st("table_head"), td = st("table"), sig = st("signature"), cp = st("copy_to");
  const JUST = { left: "flex-start", center: "center", right: "flex-end" };
  // This page's own Title / Heading styles (independent of every other page and element).
  const tRs = resolveTextStyle({ ...title, color: doc.title_color }, page.title_style);
  const sRs = resolveTextStyle(sub, page.subtitle_style);
  const titleJustify = JUST[tRs.align] || "center";
  const tAvail = titleAvail(tRs.align);
  const tSize = fitSizeC(page.title || " ", tRs, tAvail);
  const titleW = tRs.wrap ? Math.min(tAvail, measureText(page.title || " ", famOf(tRs), tRs.bold, tRs.size) + 4) : measureText(page.title || " ", famOf(tRs), tRs.bold, tSize) + 4;
  // Ref. No. / Dated — own label, place and style each (same layout maths as the PDF).
  const slots = refSlots(doc);
  const slotW = slots.center.length ? CONTENT_W / 3 : CONTENT_W / 2;
  const refField = ([key, label, value], i) => {
    const rs = resolveTextStyle(refBase(body), doc[`${key}_style`]);
    const lab = `${label} :`;
    const labW0 = measureText(lab, rs.family, true, rs.size) + rs.size * 0.3;   // label + the gap after it (as the PDF)
    const valW0 = measureText(value || " ", famOf(rs), rs.bold, rs.size);
    let k = 1;
    if (!rs.wrap) { const need = labW0 + Math.max(110, valW0 + 4); if (need > slotW) k = Math.max(0.2, (slotW / need) * 0.995); }
    const size = rs.size * k;
    const minW = Math.max(20, Math.min(110 * k, slotW - labW0 * k - 1));
    const vw = rs.wrap ? Math.max(minW, Math.min(slotW - labW0 - 1, valW0 + 4)) : Math.max(110, valW0 + 4) * k;
    return (
      <span key={key} className="flex items-end" style={{ maxWidth: slotW, marginTop: i ? 4 : 0 }} data-testid={`pv-${key}-field-${index}`}>
        <b style={rsCss({ ...rs, bold: true, italic: false, underline: false }, size, { whiteSpace: "pre", marginRight: size * 0.3, flexShrink: 0 })} data-testid={`pv-${key}-label-${index}`}>{lab}</b>
        <EditText value={value} onChange={(v) => setDoc({ [key === "ref" ? "ref_no" : "dated"]: v })} rs={{ ...rs, size, align: "left" }} width={vw}
          className="border-b border-black" style={{ padding: "0 2px", boxSizing: "border-box" }} testId={`pv-${key}-${index}`} />
      </span>
    );
  };
  return (
    <div onMouseDown={onSelect} className="w-full">
      <div className="flex items-center gap-2 mb-1.5 text-xs">
        <span className={`font-semibold ${selected ? "text-[#164FA3]" : "text-gray-500"}`}>Page {index + 1} of {total}</span>
        {selected && <span className="px-1.5 py-0.5 rounded bg-[#164FA3] text-white text-[10px] font-semibold">Editing</span>}
      </div>
      <div style={{ height: height * scale }} className="relative">
        <div ref={pageRef} data-testid="letter-preview" data-page={index} data-fit={fit.k.toFixed(3)}
          style={{ width: PAGE_W, ...(fixedPage ? { height: PAGE_H } : { minHeight: PAGE_H }), transform: `scale(${scale})`, transformOrigin: "top left", fontFamily: `'${base}', sans-serif`, color: "#111" }}
          className={`absolute top-0 left-0 bg-white shadow-lg overflow-hidden ${selected ? "ring-4 ring-[#164FA3]/60" : "ring-1 ring-gray-200"}`}>
          <LetterheadPreview lh={lh} />
          <ItemsLayer items={page.items} scale={scale} selId={selItem} onSelect={(id) => { onSelect(); onSelectItem(id); }} onChange={onItemChange} />

          <div ref={contentRef} data-testid={`pv-content-${index}`}
            className={fixedPage ? "absolute" : "relative"}
            style={fixedPage
              ? { top: fit.top, left: fit.left, width: CONTENT_W, transform: `scale(${fit.k})`, transformOrigin: "0 0" }
              : { padding: `${hm.top}px 38px ${hm.bottom}px` }}>
            {page.show_ref && (
              <div className="flex" style={{ marginTop: gp(6) }} data-testid={`pv-refrow-${index}`}>
                {["left", "center", "right"].filter((p) => p !== "center" || slots.center.length).map((p) => (
                  <div key={p} className="flex flex-col min-w-0" style={{ flex: 1, alignItems: JUST[p] }} data-testid={`pv-slot-${index}-${p}`}>{slots[p].map(refField)}</div>
                ))}
              </div>
            )}
            {page.title !== "" && (
              <div className="flex items-center" style={{ marginTop: gp(14), justifyContent: titleJustify }}>
                {tRs.align === "center" && <span style={{ width: 90, height: 1.2, background: doc.title_bg, flexShrink: 0 }} />}
                <span style={{ background: doc.title_bg, borderRadius: 5, padding: "2px 14px", margin: tRs.align === "center" ? "0 6px" : 0, maxWidth: tAvail + 28 }} data-testid={`pv-title-badge-${index}`}>
                  <EditText value={page.title} onChange={(v) => setPage({ title: v })} rs={{ ...tRs, align: "center" }} avail={tAvail} width={Math.max(20, titleW)} testId={`pv-title-${index}`} />
                </span>
                {tRs.align === "center" && <span style={{ width: 90, height: 1.2, background: doc.title_bg, flexShrink: 0 }} />}
              </div>
            )}
            {page.subtitle !== "" && <EditText value={page.subtitle} onChange={(v) => setPage({ subtitle: v })} rs={sRs} avail={CONTENT_W} width="100%" className="block" style={{ marginTop: gp(8) }} testId={`pv-subtitle-${index}`} />}
            {page.show_to && <RichField {...field("to")} doc={page.to_doc} onChange={(d) => setPage({ to_doc: d })} style={css(to, { marginTop: gp(14) })} align={to.align} lineHeight={1.5}
              testId={`pv-to-${index}`} emptyHint="Click here to write the address (To)…" placeholder="To…" />}
            {page.show_subject && <RichField {...field("subject")} doc={page.subject_doc} onChange={(d) => setPage({ subject_doc: d })} style={css(subj, { marginTop: gp(10) })} align={subj.align} lineHeight={1.4}
              prefix="विषय : " testId={`pv-subject-${index}`} emptyHint="Click here to write the subject…" placeholder="Subject…" />}
            {/* Content blocks — text and tables in order (any number of each). */}
            {(() => {
              let tNo = 0, xNo = 0;
              return page.flow.map((b, k) => {
                const isTable = b.type === "table";
                const no = isTable ? tNo++ : xNo++;
                const blockSel = isTable ? selTableId === b.id && selected : !!active && active.page === index && active.key === "flow" && active.t === b.id;
                const controls = (
                  <div className="absolute -top-3 right-0 z-20 hidden group-hover:flex items-center gap-0.5 bg-white border border-gray-200 rounded-md shadow-sm px-0.5 text-[10px] font-semibold text-gray-600"
                    style={blockSel ? { display: "flex" } : undefined} onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); }} data-testid={`pv-block-controls-${index}-${k}`}>
                    <span className="px-1 text-gray-400">{isTable ? `Table ${no + 1}` : `Text ${no + 1}`}</span>
                    <button type="button" title="Move up" disabled={k === 0} onClick={() => onBlock("up", b.id)} className="px-1 hover:text-[#164FA3] disabled:opacity-30">↑</button>
                    <button type="button" title="Move down" disabled={k === page.flow.length - 1} onClick={() => onBlock("down", b.id)} className="px-1 hover:text-[#164FA3] disabled:opacity-30">↓</button>
                    <button type="button" title="Add text below" onClick={() => onBlock("addText", b.id)} className="px-1 hover:text-[#164FA3]" data-testid={`pv-add-text-${index}-${k}`}>+ Text</button>
                    <button type="button" title="Add table below" onClick={() => onBlock("addTable", b.id)} className="px-1 hover:text-[#164FA3]" data-testid={`pv-add-table-${index}-${k}`}>+ Table</button>
                    <button type="button" title="Delete this block" onClick={() => onBlock("delete", b.id)} className="px-1 text-red-500 hover:text-red-700" data-testid={`pv-del-block-${index}-${k}`}>✕</button>
                  </div>
                );
                if (!isTable) {
                  const tid = no === 0 ? `pv-body-${index}` : `pv-text-${index}-${no}`;
                  return (
                    <div key={b.id} className="relative group" style={{ marginTop: gp(12) }} data-testid={`pv-block-${index}-${k}`} data-type="text">
                      {controls}
                      <RichField active={!!active && active.page === index && active.key === "flow" && active.t === b.id}
                        onActivate={() => { onSelect(); setActive({ page: index, key: "flow", t: b.id }); }} onEditor={onEditor}
                        doc={b.doc} onChange={(d) => setBlock(b.id, { doc: d })} style={css(body)} align={body.align} lineHeight={1.6}
                        testId={tid} emptyHint="Click here to write text…" placeholder="Write here…" />
                    </div>
                  );
                }
                const cols = b.columns;
                // The Srl. No. column's width: fit (minimum needed) / 1x / 2x — the same maths as the PDF.
                const srlW = serialFlex(b, (t) => serialNeed(t, (txt, rs) => measureText(txt, famOf(rs), rs.bold, rs.size),
                  resolveTextStyle({ ...th, color: b.head_color, wrap: true }, b.head_style), resolveTextStyle({ ...td, bold: true, align: "center", wrap: false }, b.serial_style)));
                const totalW = (b.serial ? srlW : 0) + cols.reduce((sum, c) => sum + c.width, 0) || 1;
                const pct = (w) => `${(w / totalW) * 100}%`;
                // This table's own heading / SRL-number styles (same fit-to-cell maths as the PDF).
                const cellAvail = (flex) => Math.max(10, ((CONTENT_W - 16) * flex) / totalW - 9);
                const hRs = resolveTextStyle({ ...th, color: b.head_color, wrap: true }, b.head_style);
                const sRsT = resolveTextStyle({ ...td, bold: true, align: "center", wrap: false }, b.serial_style);
                const srlAvail = Math.max(4, ((CONTENT_W - 16) * srlW) / totalW - 2 * SERIAL_PAD - 0.8);   // same as the PDF
                const hCss = (text, flex, align) => rsCss(hRs, fitSizeC(text, hRs, cellAvail(flex)), { width: pct(flex), border: "0.8px solid #111", padding: "3px 4px", textAlign: align, whiteSpace: hRs.wrap ? "normal" : "nowrap", overflow: "hidden" });
                const sfx = no === 0 ? "" : `t${no}-`;
                const nameCol = nameColumnIndex(b);
                return (
                  <div key={b.id} className="relative group" style={{ marginTop: gp(14) }} data-testid={`pv-block-${index}-${k}`} data-type="table"
                    onMouseDown={() => onSelectTable(b.id)}>
                    {controls}
                    {cols.length === 0 ? <div className="text-[10px] text-gray-400 border border-dashed border-gray-300 p-2 text-center">Empty table — add columns in the Table section</div> : (
                    <table style={{ width: "calc(100% - 16px)", marginLeft: 8, borderCollapse: "collapse", tableLayout: "fixed", outline: blockSel ? "2px solid rgba(22,79,163,0.35)" : "none", outlineOffset: 2 }}
                      data-testid={no === 0 ? `pv-table-${index}` : `pv-table-${index}-t${no}`}>
                      <thead>
                        <tr style={{ background: b.head_bg, color: b.head_color }} data-testid={`pv-thead-${index}-${no}`}>
                          {b.serial && <th style={rsCss(hRs, Math.min(hRs.size, ...serialHeadPieces(b.serial_label, hRs.wrap).map((w) => fitSizeC(w, { ...hRs, wrap: false }, srlAvail))), { width: pct(srlW), border: "0.8px solid #111", padding: `3px ${SERIAL_PAD}px`, textAlign: "center", whiteSpace: hRs.wrap ? "normal" : "nowrap", overflow: "hidden" })} data-testid={`pv-th-${index}-${no}-s`}>{b.serial_label}</th>}
                          {cols.map((c, i) => <th key={i} style={hCss(c.label, c.width, hRs.align)} data-testid={`pv-th-${index}-${no}-${i}`}>{c.label}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {b.rows.map((r, ri) => (
                          <tr key={ri} style={{ height: 18, background: rowShade(ri) }} data-testid={`pv-tr-${index}-${sfx}${ri}`}>
                            {b.serial && (() => {
                              const r1 = { ...sRsT, size: b.serial_sizes?.[ri] ?? sRsT.size };
                              const size = fitSizeC(String(ri + 1), r1, srlAvail);
                              const on = !!selSrl && selSrl.t === b.id && selSrl.r === ri;
                              const bump = (d) => onSrl(b.id, ri, d);
                              return (
                                <td className="relative group/srl cursor-pointer" title="Click to select this number — change its size here or in Tables"
                                  onMouseDown={(e) => { e.stopPropagation(); onSelect(); onSelectTable(b.id); onSrl(b.id, ri, 0); }}
                                  style={rsCss(r1, size, { border: "0.8px solid #111", padding: `0 ${SERIAL_PAD}px`, textAlign: r1.align, whiteSpace: "nowrap", boxShadow: on ? "inset 0 0 0 2px rgba(22,79,163,0.55)" : undefined })}
                                  data-testid={`pv-srl-${index}-${sfx}${ri}`} data-size={size}>
                                  {ri + 1}
                                  <span className={`absolute -top-2.5 left-0 z-20 ${on ? "flex" : "hidden group-hover/srl:flex"} bg-white border border-gray-200 rounded shadow-sm text-[9px] leading-none font-semibold text-gray-600`}
                                    style={{ fontFamily: "sans-serif", fontWeight: 600, textDecoration: "none", color: "#4b5563" }} onMouseDown={(e) => { e.stopPropagation(); e.preventDefault(); }}>
                                    <button type="button" className="px-1 py-0.5 hover:text-[#164FA3]" onClick={() => bump(-0.5)} data-testid={`pv-srl-dec-${index}-${sfx}${ri}`}>−</button>
                                    <button type="button" className="px-1 py-0.5 hover:text-[#164FA3]" onClick={() => bump(0.5)} data-testid={`pv-srl-inc-${index}-${sfx}${ri}`}>+</button>
                                  </span>
                                </td>
                              );
                            })()}
                            {rowCells(b.merges, ri, cols.length).map(({ c, n }) => {
                              const inSel = cellSel && cellSel.page === index && cellSel.t === b.id && cellSel.r === ri && c >= cellSel.c1 && c + n - 1 <= cellSel.c2;
                              const act = !!active && active.page === index && active.key === "cell" && active.t === b.id && active.r === ri && active.c === c;
                              const isName = c === nameCol;
                              const ph = isName ? rowPhotoFor(b, ri) : null;
                              const phUrl = ph ? photoUrls[ph.contact_id] : null;
                              const field = (
                                <RichField active={act} onActivate={() => { onSelect(); setActive({ page: index, key: "cell", t: b.id, r: ri, c }); }} onEditor={onEditor}
                                  doc={r[c] || ""} onChange={(d) => setCell(b.id, ri, c, d)} style={css(td, { padding: "2px 4px", minHeight: td.size + 8 })} align={td.align} lineHeight={1.3}
                                  nowrapAll={!!b.cell_nowrap[`${ri}:${c}`]}
                                  testId={`pv-cell-${index}-${sfx}${ri}-${c}`} />
                              );
                              return (
                                <td key={c} colSpan={n} data-testid={`pv-td-${index}-${sfx}${ri}-${c}`} data-span={n} className={isName ? "relative group/ph" : undefined}
                                  onMouseDown={(e) => onCell(b.id, ri, c, n, e.shiftKey)}
                                  style={{ border: "0.8px solid #111", padding: 0, verticalAlign: "top", background: b.cell_bg[`${ri}:${c}`] || undefined, boxShadow: inSel ? "inset 0 0 0 2px rgba(22,79,163,0.55)" : undefined }}>
                                  {phUrl ? (
                                    <div style={{ display: "flex", alignItems: "center", paddingLeft: 4, paddingTop: 3, paddingBottom: 3 }}>
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img src={phUrl} alt="" style={{ width: PHOTO_W, height: PHOTO_H, objectFit: "cover", borderRadius: 2, flexShrink: 0 }} data-testid={`pv-photo-${index}-${sfx}${ri}`} />
                                      <div style={{ flex: 1, minWidth: 0 }}>{field}</div>
                                    </div>
                                  ) : field}
                                  {isName && (
                                    <PhotoFetch table={b} ri={ri} entry={ph}
                                      onLink={(e) => setBlock(b.id, { row_photos: { ...(b.row_photos || {}), [ri]: e } })}
                                      onUnlink={() => { const m = { ...(b.row_photos || {}) }; for (const [k, x] of Object.entries(m)) if (Number(k) === ri || (ph && x.contact_id === ph.contact_id && x.name === ph.name)) delete m[k]; setBlock(b.id, { row_photos: m }); }} />
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>)}
                  </div>
                );
              });
            })()}
            {page.flow.length === 0 && (
              <div className="mt-4 flex gap-2 justify-center" onMouseDown={(e) => e.stopPropagation()}>
                <button type="button" onClick={() => onBlock("addText", null)} className="h-8 px-3 rounded-md border border-dashed border-gray-300 text-xs text-gray-500 hover:text-[#164FA3]">+ Add text</button>
                <button type="button" onClick={() => onBlock("addTable", null)} className="h-8 px-3 rounded-md border border-dashed border-gray-300 text-xs text-gray-500 hover:text-[#164FA3]">+ Add table</button>
              </div>
            )}
            {page.show_signature && doc.signatures.length > 0 && (() => {
              const L = doc.sig_layout;
              const AI = { left: "flex-start", center: "center", right: "flex-end" };
              return (
                <div className="flex items-start" data-testid={`pv-signatures-${index}`}
                  style={{ marginTop: gp(L.margin_top), justifyContent: { left: "flex-start", center: "center", right: "flex-end", spread: "space-between" }[L.arrange] }}>
                  {doc.signatures.map((g, i) => (
                    <div key={g.id} data-testid="pv-signature" className="flex flex-col"
                      style={{ ...(g.width ? { width: g.width, flexShrink: 0 } : L.arrange === "spread" ? { flex: "1 1 0", minWidth: 0 } : { width: 150, flexShrink: 0 }),
                        marginLeft: i ? L.gap : 0, alignItems: AI[g.align], position: "relative", left: g.dx, top: g.dy }}>
                      {g.img && L.area === "box" && L.img_pos === "covered" ? (() => {
                        // Signature fixed in the CENTRE of the grey box; the box covers it (≈5% shows at each side) unless shown.
                        const G = coveredSigGeometry(L, g.ar);
                        return (
                          <div data-testid={`pv-sig-covered-${i}`} data-revealed={L.reveal ? "1" : "0"}
                            style={{ position: "relative", width: G.W, height: G.boxH, borderRadius: 3, background: L.box_color, flexShrink: 0 }}>
                            <img src={g.img} alt="Signature" draggable={false} style={{ position: "absolute", left: G.left, top: G.top, width: G.imgW, height: G.imgH, maxWidth: "none", objectFit: "contain", pointerEvents: "none" }} />
                            {!L.reveal && <div data-testid={`pv-sig-cover-${i}`} style={{ position: "absolute", inset: 0, borderRadius: 3, background: L.box_color }} />}
                          </div>
                        );
                      })()
                      : g.img ? <img src={g.img} alt="Signature" style={{ width: "100%", maxWidth: 140, height: L.img_h, objectFit: "contain" }} />
                        : (
                          // The signature area — same as printed (box / line / space). Click it to add the signature image.
                          <label key={L.area} className="cursor-pointer group/sig relative block" data-testid={`pv-sig-area-${i}`} onMouseDown={(e) => e.stopPropagation()}
                            style={{ width: "100%", maxWidth: 120, height: L.img_h,
                              ...(L.area === "box" ? { borderRadius: 3, background: L.box_color } : L.area === "line" ? { borderBottom: "0.8px solid #374151" } : { outline: "1px dashed #e5e7eb" }) }}
                            title="Signature area — click to add a signature image (printed as shown)">
                            <span className="absolute inset-0 hidden group-hover/sig:flex items-center justify-center text-[8px] font-semibold text-[#164FA3] bg-blue-50/80">+ Add signature</span>
                            <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={onSigUpload(i)} data-testid={`pv-sig-upload-${i}`} />
                          </label>
                        )}
                      {g.name && <div style={css(sig, { marginTop: 4, textAlign: g.align })}>{g.name}</div>}
                      {g.designation && <div style={css(sig, { textAlign: g.align })}>{g.designation}</div>}
                    </div>
                  ))}
                </div>
              );
            })()}
            {page.show_copy_to && copy.length > 0 && (
              <div style={{ marginTop: gp(18), textAlign: cp.align }}>
                {doc.theme_color ? (
                  <div style={{ marginBottom: 3 }}>
                    <span style={css(cp, { fontSize: cp.size + 1, fontWeight: 700, color: textOn(doc.theme_color), background: doc.theme_color, borderRadius: 5, padding: "2px 10px", display: "inline-block" })} data-testid={`pv-copy-head-${index}`} data-fill={doc.theme_color}>{doc.copy_to_label}</span>
                  </div>
                ) : <div style={css(cp, { fontSize: cp.size + 1, fontWeight: 700 })} data-testid={`pv-copy-head-${index}`} data-fill="">{doc.copy_to_label}</div>}
                {copy.map((x, i) => <div key={i} style={css(cp, { marginTop: 1.5 })}><Rich text={`${i + 1}. ${x}`} /></div>)}
              </div>
            )}
          </div>
        </div>
      </div>
      {/* Fit status of this A4 sheet. */}
      {fixedPage ? (
        fit.overflow > 1 ? (
          <p className="text-[11px] text-red-700 bg-red-50 rounded px-2 py-1 mt-1" data-testid={`pv-fit-${index}`} data-state="overflow">
            The content runs {Math.ceil(fit.overflow)} pt past the bottom of the page at {Math.round(fit.k * 100)}% — choose “Fit to one page”, a smaller size, less spacing or smaller margins (Page layout).</p>
        ) : (
          <p className={`text-[11px] mt-1 ${fit.k < 0.62 ? "text-amber-700" : "text-gray-500"}`} data-testid={`pv-fit-${index}`} data-state="ok">
            One A4 page · content at {Math.round(fit.k * 100)}%{lay.mode === "fit" ? " (fitted automatically)" : ""}{fit.k < 0.62 ? " — quite small; consider moving some content to a new page." : ""}</p>
        )
      ) : height > PAGE_H + 2 && <p className="text-[11px] text-amber-700 mt-1">This page’s content is longer than one sheet — the PDF continues it on the next sheet with the same letterhead (table heading repeats).</p>}
    </div>
  );
}

// Pick contacts to fill table rows (name / designation / assembly / mobile go to the matching columns).
function ContactPicker({ onClose, onAdd }) {
  const [q, setQ] = useState("");
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState(new Map());
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setList([]); return undefined; }
    let alive = true;
    const t = setTimeout(() => {
      setLoading(true);
      fetch(`/api/contacts?search=${encodeURIComponent(term)}&page=1&page_size=25`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { contacts: [] }))
        .then((d) => { if (alive) setList(d.contacts || []); })
        .catch(() => { if (alive) setList([]); })
        .finally(() => { if (alive) setLoading(false); });
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);
  const toggle = (c) => setSel((m) => { const n = new Map(m); if (n.has(c.id)) n.delete(c.id); else n.set(c.id, c); return n; });
  useEffect(() => { const k = (e) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg flex flex-col" style={{ maxHeight: "90dvh" }} data-testid="letter-contact-picker">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-100">
          <Users size={16} className="text-[#164FA3]" /><span className="font-semibold text-sm">Add people from Contacts</span>
          <button type="button" onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-700" aria-label="Close"><X size={18} /></button>
        </div>
        <div className="p-3 border-b border-gray-100">
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or mobile (min 2 letters)" className={`${inp} pl-8`} data-testid="letter-contact-search" />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-gray-50">
          {loading && <div className="p-4 text-center text-gray-400"><Loader2 size={18} className="animate-spin inline" /></div>}
          {!loading && q.trim().length >= 2 && list.length === 0 && <div className="p-4 text-center text-sm text-gray-400">No contacts found.</div>}
          {list.map((c) => (
            <label key={c.id} className="flex items-center gap-3 px-4 py-2 cursor-pointer hover:bg-gray-50">
              <input type="checkbox" checked={sel.has(c.id)} onChange={() => toggle(c)} className="accent-[#164FA3]" data-testid="letter-contact-option" />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-gray-900 truncate">{c.person_name || c.name || "—"}</span>
                <span className="block text-[11px] text-gray-500 truncate">{[c.designation_name, c.assembly_name, c.phone_number || c.phone].filter(Boolean).join(" · ")}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="flex items-center gap-2 px-4 py-3 border-t border-gray-100">
          <span className="text-xs text-gray-500">{sel.size} selected</span>
          <button type="button" onClick={onClose} className="ml-auto h-9 px-3 rounded-lg border border-gray-200 text-sm">Cancel</button>
          <button type="button" disabled={!sel.size} onClick={() => onAdd([...sel.values()])} data-testid="letter-contact-add"
            className="h-9 px-3 rounded-lg bg-[#164FA3] text-white text-sm font-semibold disabled:opacity-40">Add {sel.size || ""} to table</button>
        </div>
      </div>
    </div>
  );
}

// Font · size · bold · alignment for one text block.
// PAGE LAYOUT (A4) — keeps the page on ONE fixed A4 sheet: fit automatically, or a fixed size; margins, top / bottom space and
// section spacing to make the content fit. The same settings drive the editor, Print and the PDF.
function PageLayoutPanel({ page, lh, pageNo, onChange, onApplyAll }) {
  const L = normalizePageLayout(page.layout);
  const fit = pageFit(L, headerMetrics(lh));
  const row = "flex items-center gap-2 text-xs";
  const num = (label, key, min, max, step, unit, testId) => (
    <label className={row}>
      <span className="w-28 shrink-0 text-gray-600">{label}</span>
      <input type="range" min={min} max={max} step={step} value={L[key]} onChange={(e) => onChange({ [key]: Number(e.target.value) })} className="flex-1 accent-[#164FA3]" data-testid={testId} />
      <span className="w-12 text-right tabular-nums text-gray-700">{L[key]}{unit}</span>
    </label>
  );
  return (
    <div className="rounded-xl border border-gray-200 p-2.5 space-y-2 bg-gray-50/60" data-testid="page-layout">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-gray-700">Page {pageNo} layout · A4 (one page)</span>
        <span className={`text-[11px] font-semibold ${fit.overflow > 1 ? "text-red-600" : "text-emerald-700"}`} data-testid="page-layout-state">
          {L.mode === "flow" ? "May use more sheets" : fit.overflow > 1 ? `Overflows by ${Math.ceil(fit.overflow)} pt` : `Fits · ${Math.round(fit.k * 100)}%`}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-1">
        {LAYOUT_MODES.map((m) => (
          <button key={m.key} type="button" onClick={() => onChange({ mode: m.key })} aria-pressed={L.mode === m.key} data-testid={`layout-mode-${m.key}`}
            className={`h-8 px-1 rounded-lg border text-[11px] font-semibold ${L.mode === m.key ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"}`}>{m.label}</button>
        ))}
      </div>
      {L.mode === "manual" && num("Content size", "scale", 40, 100, 1, "%", "layout-scale")}
      {num("Side margins", "margin_x", 16, 70, 1, " pt", "layout-margin")}
      {num("Space at top", "space_top", 0, 120, 1, " pt", "layout-top")}
      {num("Space at bottom", "space_bottom", 0, 120, 1, " pt", "layout-bottom")}
      {num("Section spacing", "gap", 40, 200, 5, "%", "layout-gap")}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] text-gray-400">{L.mode === "fit" ? "Everything is shrunk evenly to fit this one sheet — nothing moves to a second page." : L.mode === "manual" ? "Drawn at the chosen size — reduce it (or the spacing) if it runs past the page." : "Long content continues on the next sheet (old behaviour)."}</span>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" onClick={() => onChange({ mode: "fit", scale: 100, margin_x: 38, space_top: 0, space_bottom: 0, gap: 100 })} className="text-[11px] text-gray-500 hover:text-gray-800 inline-flex items-center gap-1" data-testid="layout-reset"><RotateCcw size={11} /> Reset</button>
          <button type="button" onClick={onApplyAll} className="text-[11px] font-semibold text-[#164FA3] hover:underline" data-testid="layout-apply-all">Apply to all pages</button>
        </div>
      </div>
    </div>
  );
}

function StyleRow({ doc, block, setStyle }) {
  const s = { ...DEFAULT_STYLES[block.key], ...(doc.styles[block.key] || {}) };
  return (
    <div className="rounded-lg border border-gray-100 p-2 space-y-1.5" data-testid={`style-${block.key}`}>
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-semibold text-gray-700 flex-1 min-w-0 truncate">{block.label}</span>
        <button type="button" onClick={() => setStyle(block.key, { bold: !s.bold })} title="Bold" aria-pressed={!!s.bold} data-testid={`style-${block.key}-bold`}
          className={`w-7 h-7 rounded-md border inline-flex items-center justify-center ${s.bold ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}><Bold size={13} /></button>
        {block.aligns && block.aligns.map((a) => {
          const Icon = ALIGN_ICON[a];
          return (
            <button key={a} type="button" onClick={() => setStyle(block.key, { align: a })} title={`Align ${a}`} aria-pressed={s.align === a} data-testid={`style-${block.key}-${a}`}
              className={`w-7 h-7 rounded-md border inline-flex items-center justify-center ${s.align === a ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}><Icon size={13} /></button>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5">
        <select className={`${inpBase} h-8 flex-1 min-w-0 px-1.5 text-xs`} value={s.font || ""} onChange={(e) => setStyle(block.key, { font: e.target.value })} data-testid={`style-${block.key}-font`} aria-label={`${block.label} font`}>
          <option value="">Document font</option>
          {FONTS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
        </select>
        <select className={`${inpBase} h-8 w-[70px] shrink-0 px-1 text-xs`} value={s.size} onChange={(e) => setStyle(block.key, { size: Number(e.target.value) })} data-testid={`style-${block.key}-size`} aria-label={`${block.label} size`}>
          {[7, 8, 9, 9.5, 10, 10.5, 11, 12, 13, 14, 16, 17, 18, 20, 22, 24, 28].map((n) => <option key={n} value={n}>{n} pt</option>)}
        </select>
      </div>
    </div>
  );
}

export default function LetterEditor() {
  const [doc, setDoc] = useState(() => newDocument("announcement"));
  // Contact photos linked in the tables: contact id → current photo URL, loaded from the Contact page for every linked person.
  const [photoUrls, setPhotoUrls] = useState({});
  const photoIdsKey = useMemo(() => [...new Set(doc.pages.flatMap((p) => p.flow.filter((b) => b.type === "table").flatMap((b) => Object.values(b.row_photos || {}).map((e) => e.contact_id))))].sort((a, b) => a - b).join(","), [doc.pages]);
  useEffect(() => {
    const missing = photoIdsKey ? photoIdsKey.split(",").map(Number).filter((id) => !(id in photoUrls)) : [];
    if (!missing.length) return;
    fetch("/api/letters/contact-photo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: missing }) })
      .then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.photos) setPhotoUrls((u) => ({ ...u, ...d.photos })); }).catch(() => {});
  }, [photoIdsKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [photoOpen, setPhotoOpen] = useState(null);
  const photoCtx = useMemo(() => ({ urls: photoUrls, add: (id, url) => setPhotoUrls((u) => ({ ...u, [id]: url })), openKey: photoOpen, setOpenKey: setPhotoOpen }), [photoUrls, photoOpen]);
  const [pi, setPi] = useState(0);                 // selected page
  const [docId, setDocId] = useState(null);
  const [saved, setSaved] = useState([]);
  // DRAFT / FINAL — a new letter is a Draft (editable, not in the Announcement Register) until it is marked Final.
  const [status, setStatus] = useState("draft");
  const drafts = saved.filter((s) => s.status === "draft"), finals = saved.filter((s) => s.status !== "draft");
  const [defaultLh, setDefaultLh] = useState(DEFAULT_LETTERHEAD);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  // Rows pasted from Announcement Pending are converted to Hindi (editable afterwards) unless this is switched off.
  const [pasteHindi, setPasteHindi] = useState(true);
  useEffect(() => { try { if (localStorage.getItem("aap_letter_paste_hindi") === "0") setPasteHindi(false); } catch { /* storage off */ } }, []);
  const togglePasteHindi = (on) => { setPasteHindi(on); try { localStorage.setItem("aap_letter_paste_hindi", on ? "1" : "0"); } catch { /* storage off */ } };
  const [open, setOpen] = useState({ pages: true, doc: true, table: true, text: false, items: false, style: false, sign: false, copy: false, lh: false });
  const [picker, setPicker] = useState(false);
  const [selTable, setSelTable] = useState(null);   // selected table (id) — the Table section edits it
  const [selSrl, setSelSrl] = useState(null);       // { page, t, r } — the SRL number chosen (its own size)
  const [cellSel, setCellSel] = useState(null);     // { page, r, c1, c2 } — table cells chosen for merging
  const [selItem, setSelItem] = useState(null);     // selected photo / shape id
  const [ready, setReady] = useState(null);         // last exported PDF: { url, name, kb } — Download / Open buttons
  useEffect(() => () => { if (ready?.url) URL.revokeObjectURL(ready.url); }, [ready]);
  const [active, setActive] = useState(null);       // text block / cell being edited: { page, key: to|subject|body|cell, r, c }
  const [editor, setEditor] = useState(null);       // its live editor (drives the formatting toolbar)
  const tog = (k) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const wrapRef = useRef(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setScale(Math.min(1.35, el.clientWidth / PAGE_W)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pageIdx = Math.min(pi, doc.pages.length - 1);
  const page = doc.pages[pageIdx];
  const set = (patch) => { setDoc((d) => ({ ...d, ...patch })); setDirty(true); };
  const setPageAt = (i, patch) => { setDoc((d) => ({ ...d, pages: d.pages.map((p, j) => (j === i ? { ...p, ...patch } : p)) })); setDirty(true); };
  const setPage = (patch) => setPageAt(pageIdx, patch);
  // Content blocks (text / tables) of a page, by block id.
  const setBlockAt = (i, id, patch) => { setDoc((d) => ({ ...d, pages: d.pages.map((p, j) => (j === i ? { ...p, flow: p.flow.map((b) => (b.id === id ? { ...b, ...patch } : b)) } : p)) })); setDirty(true); };
  const setCellAt = (i, t, ri, ci, v) => { setDoc((d) => ({ ...d, pages: d.pages.map((p, j) => (j === i ? { ...p, flow: p.flow.map((b) => (b.id === t ? { ...b, rows: b.rows.map((r, k) => (k === ri ? r.map((x, l) => (l === ci ? v : x)) : r)) } : b)) } : p)) })); setDirty(true); };
  const setLh = (patch) => { setDoc((d) => ({ ...d, letterhead: { ...d.letterhead, ...patch } })); setDirty(true); };
  const setStyle = (key, patch) => { setDoc((d) => ({ ...d, styles: { ...d.styles, [key]: { ...(d.styles[key] || {}), ...patch } } })); setDirty(true); };
  const flash = (m) => { setMsg(m); setErr(""); setTimeout(() => setMsg(""), 3500); };
  const loadDoc = (d) => { setDoc(normalizeDocument(d)); setPi(0); };
  // Signatures uploaded before background removal existed: clean them automatically (once) when the document is shown.
  const cleaningRef = useRef(new Set());
  useEffect(() => {
    const todo = doc.signatures.filter((g) => g.img && !g.clean && !cleaningRef.current.has(g.id));
    if (!todo.length) return;
    todo.forEach((g) => cleaningRef.current.add(g.id));
    (async () => {
      const done = {};
      for (const g of todo) done[g.id] = await cleanSignature(g.img);
      setDoc((d0) => ({ ...d0, signatures: d0.signatures.map((g) => (done[g.id] ? { ...g, img: done[g.id], clean: true } : g)) }));
    })();
  }, [doc.signatures]);

  async function loadList() {
    const r = await fetch("/api/letters", { cache: "no-store" }).catch(() => null);
    if (r?.ok) setSaved((await r.json()).docs || []);
  }
  useEffect(() => {
    loadList();
    fetch("/api/letters/settings", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d?.letterhead) return;
      setDefaultLh(d.letterhead);
      setDoc((cur) => (dirty || docId ? cur : { ...cur, letterhead: { ...d.letterhead } }));
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // AUTOMATIC REFERENCE NO. — every new announcement starts with the next number (AAP/DL/<serial>/<month>/<FY>); it stays
  // editable. The server checks it again on save and never lets two announcements share a number.
  const refReq = useRef(0);
  async function fillNextRef() {
    const n = ++refReq.current;
    try {
      const r = await fetch("/api/letters/next-ref", { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ref_no || n !== refReq.current) return;
      setDoc((cur) => (String(cur.ref_no || "").trim() ? cur : { ...cur, ref_no: d.ref_no }));
    } catch { /* offline: the number can still be typed */ }
  }
  useEffect(() => {
    // ?doc=<id> (from the Announcement Register) opens that saved letter; otherwise a new letter gets the next number.
    const want = Number(new URLSearchParams(window.location.search).get("doc"));
    if (want > 0) openDoc(want); else fillNextRef();
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const confirmDiscard = () => !dirty || window.confirm("You have unsaved changes. Discard them?");
  function startTemplate(key) {
    if (!confirmDiscard()) return;
    loadDoc(newDocument(key, defaultLh)); setDocId(null); setStatus("draft"); setDirty(false); setErr("");
    fillNextRef();
  }
  async function openDoc(id) {
    if (!id || !confirmDiscard()) return;
    refReq.current++;   // an opened letter keeps its own number
    setBusy("open");
    try {
      const r = await fetch(`/api/letters/${id}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message || "Could not open.");
      loadDoc(d.doc); setDocId(d.id); setStatus(d.status === "draft" ? "draft" : "final"); setDirty(false); setErr("");
    } catch (e) { setErr(e.message); } finally { setBusy(""); }
  }
  // Save. A Draft stays a Draft (not in the register); final: true marks it Final (→ Final list + Announcement Register);
  // a Final letter saved again updates its register lines. "Save as new" makes a new Draft. Returns the server reply.
  async function persist(asNew = false, { quiet = false, final = false } = {}) {
    let body = doc;
    // "Save as new" of a letter with an automatic number → the copy gets the next number.
    if (asNew && docId && /^AAP\/DL\/\d+\//i.test(String(doc.ref_no || "").trim())) {
      const nr = await fetch("/api/letters/next-ref", { cache: "no-store" }).then((x) => x.json()).catch(() => ({}));
      if (nr?.ref_no) body = { ...doc, ref_no: nr.ref_no };
    }
    const sendStatus = final ? "final" : (asNew || !docId) ? "draft" : status;
    const r = await sendLetter(docId && !asNew ? `/api/letters/${docId}` : "/api/letters", { doc: body, status: sendStatus }, docId && !asNew ? "PUT" : "POST");
    if (!r.ok) throw new Error(await failText(r, "Could not save"));
    const d = await r.json().catch(() => ({}));
    if (d.ref_no != null && d.ref_no !== doc.ref_no) setDoc((cur) => ({ ...cur, ref_no: d.ref_no }));
    const nowStatus = d.status === "final" ? "final" : "draft";
    setDocId(d.id); setStatus(nowStatus); setDirty(false);
    if (!quiet || d.renumbered) {
      const what = final ? "Marked as Final — moved to Final letters and added to the Announcement Register."
        : quiet ? (nowStatus === "final" ? "Saved to the Announcement Register." : "Saved as a Draft.")
        : nowStatus === "draft" ? (asNew || !docId ? "Saved as a new Draft." : "Draft saved.")
        : "Saved — the Announcement Register is updated.";
      flash(`${what}${d.announced ? ` ${d.announced} name${d.announced === 1 ? "" : "s"} removed from Announcement Pending.` : ""}${d.renumbered ? ` Reference No. ${body.ref_no} was already used — this announcement is now ${d.ref_no}.` : ""}`);
    }
    loadList();
    return d;
  }
  async function save(asNew = false) {
    setBusy("save"); setErr("");
    try { await persist(asNew); } catch (e) { setErr(e.message); } finally { setBusy(""); }
  }
  async function markFinal() {
    if (!window.confirm("Mark this letter as Final? It moves to Final letters and is added to the Announcement Register.")) return;
    setBusy("final"); setErr("");
    try { await persist(false, { final: true }); } catch (e) { setErr(e.message); } finally { setBusy(""); }
  }
  async function remove() {
    if (!docId || !window.confirm("Delete this saved document? This cannot be undone.")) return;
    setBusy("delete");
    try {
      const r = await fetch(`/api/letters/${docId}`, { method: "DELETE" });
      if (!r.ok) throw new Error("Could not delete.");
      setDocId(null); setStatus("draft"); setDirty(true); flash("Deleted. The document is still open — save it again if needed."); loadList();
    } catch (e) { setErr(e.message); } finally { setBusy(""); }
  }
  async function exportPdf() {
    setBusy("pdf"); setErr("");
    try {
      // An unsaved letter is saved first (a new one as a Draft; only a Final letter is in the Announcement Register).
      let out = doc;
      if (!docId || dirty) { const d = await persist(false, { quiet: true }); if (d?.ref_no != null) out = { ...doc, ref_no: d.ref_no }; }
      const fname = `${(docHeadline(out) || "announcement").trim()}${out.ref_no ? `-${out.ref_no}` : ""}`;
      const r = await sendLetter("/api/letters/pdf", { doc: out, filename: fname });
      if (!r.ok) throw new Error(await failText(r, "PDF export failed"));
      const type = r.headers.get("content-type") || "";
      const blob = await r.blob();
      if (!/pdf/i.test(type) || blob.size < 200) throw new Error(`PDF export failed: the server sent ${type || "nothing"} instead of a PDF. Please try again.`);
      const name = (r.headers.get("content-disposition") || "").match(/filename="?([^"]+)"?/i)?.[1] || "announcement.pdf";
      // Keep the file on screen ("PDF ready" bar) — some browsers (phones, in-app browsers) block a download that starts
      // a few seconds after the click; the Download / Open buttons always work.
      const url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      setReady((old) => { if (old?.url) URL.revokeObjectURL(old.url); return { url, name, kb: Math.round(blob.size / 1024) }; });
      const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { setErr(e.message); } finally { setBusy(""); }
  }
  // Upload a PDF exported from this page → reopen it fully editable (as a new, unsaved document).
  async function importPdf(e) {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    if (!confirmDiscard()) return;
    setBusy("import"); setErr("");
    try {
      const fd = new FormData(); fd.append("file", f);
      const r = await fetch("/api/letters/import", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not open the PDF.");
      loadDoc(d.doc); setDocId(null); setStatus("draft"); setDirty(true);
      flash(`Opened “${f.name}” for editing — make your changes, then Export PDF again (or Save to keep it).`);
    } catch (x) { setErr(x.message); } finally { setBusy(""); }
  }
  async function saveDefaultLetterhead() {
    setBusy("lh");
    try {
      const r = await fetch("/api/letters/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ letterhead: doc.letterhead }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message || "Could not save the letterhead.");
      setDefaultLh(d.letterhead); flash("Default letterhead saved — new documents will use it.");
    } catch (e) { setErr(e.message); } finally { setBusy(""); }
  }
  const upload = (apply, maxDim = 900) => async (e) => {
    const f = e.target.files?.[0]; e.target.value = "";
    try { const img = await readImage(f, maxDim); if (img) apply(img.url, img); } catch (x) { setErr(x.message); }
  };

  // Pages
  function addPage(kind) {
    const np = kind === "table"
      ? blankPage({ flow: [newTable({ rowsCount: 10, ...(T.columns.length ? { columns: T.columns.map((c) => ({ ...c })), serial: T.serial, serial_label: T.serial_label, serial_w: T.serial_w, head_bg: T.head_bg, head_color: T.head_color } : {}) })] })
      : blankPage();
    setDoc((d) => ({ ...d, pages: [...d.pages.slice(0, pageIdx + 1), np, ...d.pages.slice(pageIdx + 1)] }));
    setPi(pageIdx + 1); setDirty(true);
    flash(`Page ${pageIdx + 2} added.`);
  }
  function duplicatePage() {
    const copy = JSON.parse(JSON.stringify(page));
    setDoc((d) => ({ ...d, pages: [...d.pages.slice(0, pageIdx + 1), copy, ...d.pages.slice(pageIdx + 1)] }));
    setPi(pageIdx + 1); setDirty(true);
  }
  function deletePage() {
    if (doc.pages.length <= 1) return;
    if (!window.confirm(`Delete page ${pageIdx + 1}?`)) return;
    setDoc((d) => ({ ...d, pages: d.pages.filter((_, j) => j !== pageIdx) }));
    setPi(Math.max(0, pageIdx - 1)); setDirty(true);
  }
  function movePage(dir) {
    const j = pageIdx + dir; if (j < 0 || j >= doc.pages.length) return;
    setDoc((d) => { const p = [...d.pages]; [p[pageIdx], p[j]] = [p[j], p[pageIdx]]; return { ...d, pages: p }; });
    setPi(j); setDirty(true);
  }

  // Table editing — the SELECTED table of the selected page (a page can have several tables).
  const tables = page.flow.filter((b) => b.type === "table");
  const tbl = tables.find((t) => t.id === selTable) || tables[0] || null;
  const T = tbl || { columns: [], rows: [], merges: [], cell_bg: {}, cell_nowrap: {}, serial: true, serial_label: "क्रम संख्या", head_bg: DEFAULT_GREY, head_color: "#ffffff" };
  const setTable = (patch) => { if (tbl) setBlockAt(pageIdx, tbl.id, patch); };
  // The Srl. No. column width is one choice for the whole letter: every table of every page takes it (v0.1.752).
  const setSerialWidthAll = (w) => { setDoc((d) => ({ ...d, pages: d.pages.map((p) => ({ ...p, flow: p.flow.map((b) => (b.type === "table" ? { ...b, serial_w: w } : b)) })) })); setDirty(true); };
  // SRL numbers: one number's own size (d = step in pt; 0 = just select it). null size = back to the table's SRL size.
  const srlBase = (t) => t.serial_style?.size ?? blockStyle(doc, "table").size;
  const setSrlSize = (i, t, r, size) => {
    const sizes = { ...(t.serial_sizes || {}) };
    if (size == null) delete sizes[r]; else sizes[r] = Math.max(5, Math.min(48, Math.round(size * 2) / 2));
    setBlockAt(i, t.id, { serial_sizes: sizes });
  };
  const onSrl = (i, tid, r, d) => {
    setSelSrl({ page: i, t: tid, r });
    if (!d) return;
    const t = doc.pages[i]?.flow.find((b) => b.id === tid);
    if (t) setSrlSize(i, t, r, (t.serial_sizes?.[r] ?? srlBase(t)) + d);
  };
  const srlSel = selSrl && tbl && selSrl.page === pageIdx && selSrl.t === tbl.id && selSrl.r < tbl.rows.length ? selSrl.r : null;
  // Add / move / delete content blocks (text, tables) on a page — from the page preview or the Content section.
  function blockAction(pageI, action, id) {
    const pg = doc.pages[pageI]; if (!pg) return;
    const flow = [...pg.flow];
    const at = id ? flow.findIndex((b) => b.id === id) : flow.length - 1;
    if (action === "up" || action === "down") {
      const j = at + (action === "up" ? -1 : 1);
      if (at < 0 || j < 0 || j >= flow.length) return;
      [flow[at], flow[j]] = [flow[j], flow[at]];
    } else if (action === "delete") {
      const b = flow[at]; if (!b) return;
      const hasContent = b.type === "table" ? b.rows.some((r) => r.some((x) => docToText(x).trim())) : !!docToText(b.doc).trim();
      if (hasContent && !window.confirm(`Delete this ${b.type === "table" ? "table" : "text block"} and its content?`)) return;
      flow.splice(at, 1);
    } else if (action === "addText" || action === "addTable") {
      const nb = action === "addText" ? newTextBlock() : newTable({ rowsCount: 5, head_bg: T.head_bg, head_color: T.head_color, serial_w: T.serial_w });
      flow.splice(at + 1, 0, nb);
      if (nb.type === "table") { setSelTable(nb.id); setOpen((o) => ({ ...o, table: true })); }
      else setActive({ page: pageI, key: "flow", t: nb.id });
    }
    setPageAt(pageI, { flow }); setPi(pageI);
  }
  // PASTE FROM ANNOUNCEMENT PENDING (or any tab-separated copy, e.g. Excel): the table becomes EXACTLY the copied
  // rows × columns, in the copied order — no extra blank rows or columns. The copied people (RfA review ids) ride along
  // in pending_refs: a Draft keeps them in Pending; marking the letter Final removes them.
  const pastedTable = (data, base) => {
    const columns = data.columns.map((label, i) => ({ label: String(label || `Column ${i + 1}`), width: /name|नाम/i.test(label) && !/पद|designation/i.test(label) ? 3 : 2 }));
    const rows = data.rows.map((r) => columns.map((_, i) => String(r[i] ?? "")));
    return { columns, rows, merges: [], cell_bg: {}, cell_nowrap: {}, serial_sizes: {}, pending_refs: data.refs || [], ...(base || {}) };
  };
  // English → Hindi for a pasted grid (headings + every cell), keeping the exact rows × columns. The copied people keep
  // their RfA ids, plus their Hindi name, so marking the letter Final still finds them.
  async function hindiGrid(data) {
    const texts = [...new Set(data.rows.flat().map((v) => String(v ?? "")).filter((v) => /[A-Za-z]/.test(v)))];
    const r = await fetch("/api/letters/hindi", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ texts, headings: data.columns }) });
    if (!r.ok) throw new Error("Hindi conversion failed");
    const d = await r.json();
    const tr = (v) => (d.texts && Object.prototype.hasOwnProperty.call(d.texts, String(v ?? "")) ? d.texts[String(v ?? "")] : String(v ?? ""));
    return {
      columns: data.columns.map((c, i) => d.headings?.[i] || c),
      rows: data.rows.map((row) => row.map(tr)),
      refs: (data.refs || []).map((x) => ({ ...x, name_hi: tr(x.name) })),
    };
  }
  async function pasteRows(mode, clipText) {
    setErr(""); setMsg("");
    let data = await resolvePaste(clipText);
    if (!data || !data.columns.length) { setErr("Nothing to paste — copy rows on the Announcement Pending page first."); return false; }
    if (!data.rows.length) { setErr("The copied data has no rows."); return false; }
    let hindiNote = "";
    if (pasteHindi) {
      try { data = await hindiGrid(data); hindiNote = " Converted to Hindi — click any cell to correct the spelling before marking Final."; }
      catch { hindiNote = " (Could not convert to Hindi — pasted as copied.)"; }
    }
    // Close the cell being edited first, so its open editor cannot keep (or write back) the old cell text.
    try { document.activeElement?.blur?.(); } catch { /* ignore */ }
    setActive(null); setEditor(null); setCellSel(null);
    if (mode === "replace" && tbl) {
      const hasContent = tbl.rows.some((r) => r.some((x) => docToText(x).trim()));
      if (hasContent && clipText === undefined && !window.confirm("Replace this table’s content with the copied rows?")) return false;
      setTable(pastedTable(data));
    } else {
      const nb = newTable({ head_bg: T.head_bg, head_color: T.head_color, ...pastedTable(data) });
      setPageAt(pageIdx, { flow: [...page.flow, nb] });
      setSelTable(nb.id); setOpen((o) => ({ ...o, table: true }));
    }
    setMsg(`Pasted ${data.rows.length} row${data.rows.length === 1 ? "" : "s"} × ${data.columns.length} column${data.columns.length === 1 ? "" : "s"}.${hindiNote}`);
    return true;
  }
  // Ctrl+V on a table cell with rows copied from Announcement Pending (or several cells from Excel) → the whole table.
  function onPreviewPaste(e) {
    if (!e.target?.closest?.('[data-type="table"]')) return;
    const html = e.clipboardData?.getData("text/html") || "";
    const text = e.clipboardData?.getData("text/plain") || "";
    const stored = readStoredClip();
    const ours = html.includes("data-ann-pending") || (stored && text.trim() && text.replace(/\r\n?/g, "\n").trim() === String(stored.tsv || "").trim());
    if (!ours && !(text.includes("\t") && text.includes("\n"))) return;   // a normal single-cell paste stays a normal paste
    e.preventDefault(); e.stopPropagation();
    pasteRows(tbl ? "replace" : "new", text);
  }
  const addColumn = () => setTable({ columns: [...T.columns, { label: "New column", width: 2 }], rows: T.rows.map((r) => [...r, ""]) });
  const removeColumn = (i) => {
    const merges = T.merges.map((m) => (i < m.c ? { ...m, c: m.c - 1 } : i < m.c + m.n ? { ...m, n: m.n - 1 } : m));
    const columns = T.columns.filter((_, j) => j !== i);
    setTable({ columns, rows: T.rows.map((r) => r.filter((_, j) => j !== i)), merges: normalizeMerges(merges, T.rows.length, columns.length) });
  };
  const moveColumn = (i, dir) => {
    const j = i + dir; if (j < 0 || j >= T.columns.length) return;
    const sw = (a) => { const b = [...a]; [b[i], b[j]] = [b[j], b[i]]; return b; };
    const touches = (m) => (i >= m.c && i < m.c + m.n) || (j >= m.c && j < m.c + m.n);
    setTable({ columns: sw(T.columns), rows: T.rows.map(sw), merges: T.merges.filter((m) => !touches(m)) });
  };
  // Merge: click a cell, Shift+click another cell in the same row (or pick Row / From / To below).
  const onCell = (pageI, t, r, c, n, extend) => {
    setSelTable(t);
    setCellSel((cur) => (extend && cur && cur.page === pageI && cur.t === t && cur.r === r
      ? { ...cur, c1: Math.min(cur.c1, c), c2: Math.max(cur.c2, c + n - 1) }
      : { page: pageI, t, r, c1: c, c2: c + n - 1 }));
  };
  const sel = tbl && cellSel && cellSel.page === pageIdx && cellSel.t === tbl.id && cellSel.r < T.rows.length ? cellSel : null;
  function mergeCells(r, c1, c2) {
    if (c2 <= c1) { setErr("Choose at least two cells in the same row to merge."); return; }
    const keep = T.merges.filter((m) => m.r !== r || m.c + m.n - 1 < c1 || m.c > c2);
    const lo = Math.min(c1, ...T.merges.filter((m) => m.r === r && !keep.includes(m)).map((m) => m.c));
    const hi = Math.max(c2, ...T.merges.filter((m) => m.r === r && !keep.includes(m)).map((m) => m.c + m.n - 1));
    const rows = T.rows.map((row, i) => {
      if (i !== r) return row;
      const text = row.slice(lo, hi + 1).map((x) => docToText(x).trim()).filter(Boolean).join(" ");
      return row.map((x, k) => (k === lo ? text : k > lo && k <= hi ? "" : x));
    });
    setTable({ rows, merges: normalizeMerges([...keep, { r, c: lo, n: hi - lo + 1 }], rows.length, T.columns.length) });
    setCellSel({ page: pageIdx, t: tbl.id, r, c1: lo, c2: hi });
    flash(`Merged row ${r + 1}, columns ${lo + 1}–${hi + 1}.`);
  }
  function unmergeCells(r, c1, c2) {
    const merges = T.merges.filter((m) => m.r !== r || m.c + m.n - 1 < c1 || m.c > c2);
    if (merges.length === T.merges.length) { setErr("No merged cells in that selection."); return; }
    setTable({ merges }); flash("Cells unmerged.");
  }
  const setColumn = (i, patch) => setTable({ columns: T.columns.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const setRowCount = (n) => {
    const count = Math.max(0, Math.min(200, Number(n) || 0));
    const rows = T.rows.slice(0, count);
    while (rows.length < count) rows.push(T.columns.map(() => ""));
    setTable({ rows, merges: normalizeMerges(T.merges, rows.length, T.columns.length) });
  };
  // Remove empty rows — merged cells move with their rows.
  function removeEmptyRows() {
    const map = []; const rows = [];
    T.rows.forEach((r, i) => { if (nonEmpty(r)) { map[i] = rows.length; rows.push(r); } });
    const merges = T.merges.filter((m) => map[m.r] != null).map((m) => ({ ...m, r: map[m.r] }));
    setTable({ rows, merges: normalizeMerges(merges, rows.length, T.columns.length) });
  }

  // Photos & shapes on the selected page
  const newId = () => Math.random().toString(36).slice(2, 10);
  function addItem(item) {
    const it = { id: newId(), x: 80, y: Math.max(150, headerMetrics(doc.letterhead).top + 20), w: 140, h: 80, fill: "transparent", stroke: "#0B3A9A", sw: 1.5, radius: 0, opacity: 1, text: "", color: "#111111", size: 11, bold: false, align: "center", fit: "contain", ...item };
    setPage({ items: [...page.items, it] }); setSelItem(it.id); setOpen((o) => ({ ...o, items: true }));
  }
  const updateItem = (id, patch) => setPageAt(pageIdx, { items: page.items.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  const updateItemAt = (i) => (id, patch) => { setDoc((d) => ({ ...d, pages: d.pages.map((p, j) => (j === i ? { ...p, items: p.items.map((x) => (x.id === id ? { ...x, ...patch } : x)) } : p)) })); setDirty(true); };
  const removeItem = (id) => { setPage({ items: page.items.filter((x) => x.id !== id) }); setSelItem(null); };
  const duplicateItem = (id) => { const it = page.items.find((x) => x.id === id); if (it) addItem({ ...it, id: newId(), x: it.x + 15, y: it.y + 15 }); };
  const item = page.items.find((x) => x.id === selItem) || null;

  // Signatures (max 5, side by side)
  const setSigLayout = (patch) => set({ sig_layout: { ...doc.sig_layout, ...patch } });
  // A signature image added to a letter whose signatures have none yet (Box area) goes over the grey box's right half.
  const putSigImg = (i, img) => { imgAspect(img).then((ar) => setDoc((d) => ({ ...d, signatures: d.signatures.map((g, j) => (j === i && g.img === img ? { ...g, ar } : g)) }))); return setDoc((d) => {
    const first = d.sig_layout.area === "box" && !d.signatures.some((g) => g.img);
    return { ...d, signatures: d.signatures.map((g, j) => (j === i ? { ...g, img, clean: true } : g)), sig_layout: first ? { ...d.sig_layout, img_pos: "covered", reveal: false } : d.sig_layout };
  }); };
  // Signatures saved before the aspect ratio was stored: measure it once when shown.
  useEffect(() => {
    const todo = doc.signatures.filter((g) => g.img && !g.ar);
    if (!todo.length) return;
    let alive = true;
    Promise.all(todo.map((g) => imgAspect(g.img).then((ar) => [g.id, ar]))).then((pairs) => {
      if (!alive) return;
      const m = Object.fromEntries(pairs.filter(([, ar]) => ar));
      if (Object.keys(m).length) setDoc((d) => ({ ...d, signatures: d.signatures.map((g) => (m[g.id] && !g.ar ? { ...g, ar: m[g.id] } : g)) }));
    });
    return () => { alive = false; };
  }, [doc.signatures]);
  const setSig = (i, patch) => set({ signatures: doc.signatures.map((g, j) => (j === i ? { ...g, ...patch } : g)) });
  const addSig = () => { if (doc.signatures.length < MAX_SIGNATURES) set({ signatures: [...doc.signatures, newSignature()] }); };
  const removeSig = (i) => set({ signatures: doc.signatures.filter((_, j) => j !== i) });
  const moveSig = (i, dir) => { const j = i + dir; if (j < 0 || j >= doc.signatures.length) return; const a = [...doc.signatures]; [a[i], a[j]] = [a[j], a[i]]; set({ signatures: a }); };

  // Cell colour → the cell being edited, or the cells picked for merging.
  const cellTarget = active?.key === "cell" ? { page: active.page, t: active.t, r: active.r, c1: active.c, c2: active.c } : cellSel;
  const targetTable = cellTarget ? (doc.pages[cellTarget.page]?.flow || []).find((b) => b.id === cellTarget.t && b.type === "table") : null;
  const cellTargetValid = !!targetTable && cellTarget.r < targetTable.rows.length;
  function setCellBg(color) {
    if (!cellTargetValid) return;
    const pg = targetTable;
    const bg = { ...pg.cell_bg };
    for (const { c, n } of rowCells(pg.merges, cellTarget.r, pg.columns.length)) {
      if (c + n - 1 < cellTarget.c1 || c > cellTarget.c2) continue;
      if (color) bg[`${cellTarget.r}:${c}`] = color; else delete bg[`${cellTarget.r}:${c}`];
    }
    setBlockAt(cellTarget.page, targetTable.id, { cell_bg: bg });
  }

  // Wrap text for a cell (or the cells picked for merging) — off = one line, shrunk to fit the cell.
  function setCellNowrap(off) {
    if (!cellTargetValid) return;
    const pg = targetTable;
    const nw = { ...pg.cell_nowrap };
    for (const { c, n } of rowCells(pg.merges, cellTarget.r, pg.columns.length)) {
      if (c + n - 1 < cellTarget.c1 || c > cellTarget.c2) continue;
      if (off) nw[`${cellTarget.r}:${c}`] = true; else delete nw[`${cellTarget.r}:${c}`];
    }
    setBlockAt(cellTarget.page, targetTable.id, { cell_nowrap: nw });
  }

  // Print = the exported PDF, printed — so print and PDF are always identical.
  async function printDoc() {
    setBusy("print"); setErr("");
    try {
      let out = doc;   // an unsaved letter is saved first (as a Draft when new)
      if (!docId || dirty) { const d = await persist(false, { quiet: true }); if (d?.ref_no != null) out = { ...doc, ref_no: d.ref_no }; }
      const r = await sendLetter("/api/letters/pdf", { doc: out, filename: "print" });
      if (!r.ok) throw new Error(await failText(r, "Could not prepare printing"));
      const url = URL.createObjectURL(await r.blob());
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
      frame.src = url;
      frame.onload = () => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); }
        catch { window.open(url, "_blank", "noopener"); }
        setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60000);
      };
      document.body.appendChild(frame);
    } catch (e) { setErr(e.message); } finally { setBusy(""); }
  }
  const nonEmpty = (r) => r.some((x) => docToText(x).trim());
  function addContacts(list) {
    const find = (re) => T.columns.findIndex((c) => re.test(c.label));
    const iName = T.columns.findIndex((c) => /नाम|name/i.test(c.label) && !/पद|designation|post/i.test(c.label));
    const iDes = find(/पद|designation|post/i);
    const iAsm = find(/विधान|assembly|vidhan/i);
    const iPhone = find(/mobile|phone|मोबाइल/i);
    const newRows = list.map((c) => T.columns.map((_, i) => (
      i === iName ? (c.person_name || c.name || "") : i === iDes ? (c.designation_name || "") : i === iAsm ? (c.assembly_name || "") : i === iPhone ? (c.phone_number || c.phone || "") : "")));
    const rows = T.rows.map((r) => [...r]);
    let k = 0;
    for (let i = 0; i < rows.length && k < newRows.length; i++) if (!nonEmpty(rows[i])) rows[i] = newRows[k++];
    while (k < newRows.length) rows.push(newRows[k++]);
    setTable({ rows });
    setPicker(false);
    flash(`${list.length} added to the table on page ${pageIdx + 1}.`);
  }
  const filledRows = T.rows.filter(nonEmpty).length;

  return (
    <div className="space-y-4">
      <style>{FONT_FACES}{`@font-face{font-family:'LF-italic';src:url('/fonts/Poppins-Italic.ttf') format('truetype');font-weight:400}
@font-face{font-family:'LF-italic';src:url('/fonts/Poppins-BoldItalic.ttf') format('truetype');font-weight:700}`}{RICH_CSS}</style>
      <PageHeader icon={Megaphone} title="Announcement" description="Edit announcements, letters and forms on the party letterhead and export them as PDF."
        breadcrumb={[{ label: "Dashboard", href: "/dashboard" }, { label: "Announcement" }]} />

      {/* Toolbar */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3 flex flex-wrap items-center gap-2" data-testid="letter-toolbar">
        <div className="flex items-center gap-1.5">
          <CopyPlus size={15} className="text-[#164FA3]" />
          <select value="" onChange={(e) => e.target.value && startTemplate(e.target.value)} className={`${inpBase} w-auto`} data-testid="letter-template" aria-label="New from template">
            <option value="">New from template…</option>
            {TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
        </div>
        <div className="flex items-center gap-1.5">
          <FilePen size={15} className="text-amber-600" />
          <select value={docId && status === "draft" ? docId : ""} onChange={(e) => openDoc(e.target.value)} className={`${inpBase} w-auto max-w-[240px]`} data-testid="letter-drafts" aria-label="Open a Draft letter">
            <option value="">{drafts.length ? `Draft letters (${drafts.length})…` : "No Draft letters"}</option>
            {drafts.map((s) => <option key={s.id} value={s.id}>{s.title} · {String(s.updated_at || "").slice(0, 10)}</option>)}
          </select>
        </div>
        <div className="flex items-center gap-1.5">
          <BadgeCheck size={15} className="text-emerald-600" />
          <select value={docId && status === "final" ? docId : ""} onChange={(e) => openDoc(e.target.value)} className={`${inpBase} w-auto max-w-[240px]`} data-testid="letter-finals" aria-label="Open a Final letter">
            <option value="">{finals.length ? `Final letters (${finals.length})…` : "No Final letters"}</option>
            {finals.map((s) => <option key={s.id} value={s.id}>{s.title} · {String(s.updated_at || "").slice(0, 10)}</option>)}
          </select>
        </div>
        <label className={`h-9 px-3 rounded-lg border border-dashed border-[#164FA3] text-[#164FA3] text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer hover:bg-blue-50 ${busy ? "opacity-50 pointer-events-none" : ""}`}
          title="Open a PDF exported from this page to edit it again">
          {busy === "import" ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />} Upload PDF to edit
          <input type="file" accept="application/pdf,.pdf" className="hidden" onChange={importPdf} data-testid="letter-import" />
        </label>
        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${status === "final" ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-amber-50 text-amber-700 border border-amber-200"}`} data-testid="letter-status" data-status={status}
          title={status === "final" ? "Final — in the Announcement Register" : "Draft — not in the Announcement Register until it is marked Final"}>{status === "final" ? "Final" : "Draft"}</span>
        <span className="text-xs text-gray-400">{docId ? `Editing saved #${docId}` : "New document"} · {doc.pages.length} page{doc.pages.length === 1 ? "" : "s"}{dirty ? " · unsaved changes" : ""}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {docId && <button type="button" onClick={remove} disabled={!!busy} className="h-9 px-3 rounded-lg border border-red-200 text-red-600 text-sm inline-flex items-center gap-1.5 hover:bg-red-50 disabled:opacity-50"><Trash2 size={14} /> Delete</button>}
          {docId && <button type="button" onClick={() => save(true)} disabled={!!busy} className="h-9 px-3 rounded-lg border border-gray-200 text-sm inline-flex items-center gap-1.5 hover:bg-gray-50 disabled:opacity-50"><CopyPlus size={14} /> Save as new</button>}
          <button type="button" onClick={() => { const empty = tbl && !tbl.rows.some((r) => r.some((x) => docToText(x).trim())); pasteRows(empty ? "replace" : "new"); }} disabled={!!busy} data-testid="letter-paste"
            title={`Paste the rows copied on Announcement Pending as a table on this page${pasteHindi ? " (converted to Hindi)" : ""}`}
            className="h-9 px-3 rounded-lg bg-amber-500 text-white text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-amber-600 disabled:opacity-50"><ClipboardPaste size={14} /> Paste{pasteHindi ? " (Hindi)" : ""}</button>
          <button type="button" onClick={() => save(false)} disabled={!!busy} data-testid="letter-save" className="h-9 px-3 rounded-lg border border-[#164FA3] text-[#164FA3] text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-blue-50 disabled:opacity-50">
            {busy === "save" ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} {status === "final" ? "Save" : "Save Draft"}</button>
          {status === "draft" && (
            <button type="button" onClick={markFinal} disabled={!!busy} data-testid="letter-mark-final" title="Move to Final letters and add to the Announcement Register"
              className="h-9 px-3 rounded-lg bg-emerald-600 text-white text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-emerald-700 disabled:opacity-50">
              {busy === "final" ? <Loader2 size={14} className="animate-spin" /> : <BadgeCheck size={14} />} Mark as Final</button>
          )}
          <button type="button" onClick={printDoc} disabled={!!busy} data-testid="letter-print" className="h-9 px-3 rounded-lg border border-gray-200 text-sm font-medium inline-flex items-center gap-1.5 hover:bg-gray-50 disabled:opacity-50">
            {busy === "print" ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />} Print</button>
          <button type="button" onClick={exportPdf} disabled={!!busy} data-testid="letter-pdf" className="h-9 px-4 rounded-lg bg-[#164FA3] text-white text-sm font-semibold inline-flex items-center gap-1.5 hover:bg-[#123f86] disabled:opacity-50">
            {busy === "pdf" ? <Loader2 size={14} className="animate-spin" /> : <FileDown size={14} />} {busy === "pdf" ? "Preparing…" : "Export PDF"}</button>
        </div>
      </div>
      {msg && <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-3 py-2 text-sm" data-testid="letter-msg">{msg}</div>}
      {ready && (
        <div className="bg-blue-50 border border-blue-200 text-[#164FA3] rounded-xl px-3 py-2 text-sm flex flex-wrap items-center gap-2" data-testid="letter-ready">
          <FileDown size={16} /> <span className="font-semibold">PDF ready:</span> <span className="truncate max-w-[50vw]">{ready.name}</span> <span className="text-xs text-blue-400">{ready.kb} KB</span>
          <span className="text-xs text-blue-500">— if it did not download by itself, use</span>
          <a href={ready.url} download={ready.name} className="h-8 px-3 rounded-lg bg-[#164FA3] text-white text-xs font-semibold inline-flex items-center gap-1" data-testid="letter-ready-download"><FileDown size={13} /> Download PDF</a>
          <a href={ready.url} target="_blank" rel="noopener noreferrer" className="h-8 px-3 rounded-lg border border-[#164FA3] text-xs font-semibold inline-flex items-center" data-testid="letter-ready-open">Open PDF</a>
          <button type="button" onClick={() => setReady(null)} className="ml-auto text-blue-400 hover:text-blue-700" aria-label="Close"><X size={16} /></button>
        </div>
      )}
      {err && <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-3 py-2 text-sm">{err}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-[380px_1fr] gap-4 items-start">
        {/* Settings */}
        <div className="space-y-2.5 xl:sticky xl:top-4 xl:max-h-[calc(100dvh-2rem)] xl:overflow-y-auto pr-0.5">
          <Section title={`Pages · ${doc.pages.length}`} open={open.pages} onToggle={() => tog("pages")} testId="letter-pages" right={<Files size={14} className="text-gray-400" />}>
            <div className="flex flex-wrap gap-1.5">
              {doc.pages.map((p, i) => (
                <button key={i} type="button" onClick={() => setPi(i)} data-testid={`letter-page-tab-${i}`}
                  className={`h-8 px-3 rounded-lg text-xs font-semibold border ${i === pageIdx ? "bg-[#164FA3] border-[#164FA3] text-white" : "bg-white border-gray-200 text-gray-700 hover:bg-gray-50"}`}>
                  Page {i + 1}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button type="button" onClick={() => addPage("text")} className="h-8 rounded-lg bg-blue-50 text-[#164FA3] text-xs font-semibold inline-flex items-center justify-center gap-1 hover:bg-blue-100" data-testid="letter-add-page"><Plus size={13} /> Add text page</button>
              <button type="button" onClick={() => addPage("table")} className="h-8 rounded-lg bg-blue-50 text-[#164FA3] text-xs font-semibold inline-flex items-center justify-center gap-1 hover:bg-blue-100" data-testid="letter-add-table-page"><Plus size={13} /> Add table page</button>
              <button type="button" onClick={duplicatePage} className="h-8 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center justify-center gap-1 hover:bg-gray-50" data-testid="letter-dup-page"><Copy size={13} /> Duplicate page {pageIdx + 1}</button>
              <button type="button" onClick={deletePage} disabled={doc.pages.length <= 1} className="h-8 rounded-lg border border-red-200 text-red-600 text-xs font-medium inline-flex items-center justify-center gap-1 hover:bg-red-50 disabled:opacity-40" data-testid="letter-del-page"><Trash2 size={13} /> Delete page {pageIdx + 1}</button>
              <button type="button" onClick={() => movePage(-1)} disabled={pageIdx === 0} className="h-8 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center justify-center gap-1 hover:bg-gray-50 disabled:opacity-40"><ArrowUp size={13} /> Move up</button>
              <button type="button" onClick={() => movePage(1)} disabled={pageIdx === doc.pages.length - 1} className="h-8 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center justify-center gap-1 hover:bg-gray-50 disabled:opacity-40"><ArrowDown size={13} /> Move down</button>
            </div>
            <p className="text-[11px] text-gray-400">The sections below edit <b>Page {pageIdx + 1}</b>. Click any page in the preview to select it.</p>
            <PageLayoutPanel page={page} lh={doc.letterhead} pageNo={pageIdx + 1}
              onChange={(patch) => setPage({ layout: { ...normalizePageLayout(page.layout), ...patch } })}
              onApplyAll={() => { const l = normalizePageLayout(page.layout); setDoc((d) => ({ ...d, pages: d.pages.map((pg) => ({ ...pg, layout: { ...l, measured_h: normalizePageLayout(pg.layout).measured_h } })) })); setDirty(true); flash("Page layout applied to every page."); }} />
          </Section>

          <Section title={`Heading · Page ${pageIdx + 1}`} open={open.doc} onToggle={() => tog("doc")}>
            <Toggle checked={page.show_ref} onChange={(v) => setPage({ show_ref: v })} label="Show Ref. No. / Dated on this page" testId="letter-show-ref" />
            {page.show_ref && <div className="grid grid-cols-2 gap-2"><Field label="Ref. No."><input className={inp} value={doc.ref_no} onChange={(e) => set({ ref_no: e.target.value })} /></Field><Field label="Dated"><input className={inp} value={doc.dated} onChange={(e) => set({ dated: e.target.value })} /></Field></div>}
            {page.show_ref && [["ref", "Ref. No."], ["dated", "Dated"]].map(([k, name]) => (
              <StyleEditor key={k} label={`${name} — style`} value={doc[`${k}_style`]} base={refBase(blockStyle(doc, "body"))} aligns={null}
                onChange={(v) => set({ [`${k}_style`]: v })} testId={`style-${k}`}>
                <div className="flex items-center gap-1.5 text-xs">
                  <input className={`${inpBase} h-7 flex-1 min-w-0 text-xs`} value={doc[`${k}_label`]} onChange={(e) => set({ [`${k}_label`]: e.target.value })} aria-label={`${name} label`} data-testid={`${k}-label`} />
                  {["left", "center", "right"].map((p) => {
                    const Icon = ALIGN_ICON[p];
                    const on = doc[`${k}_pos`] === p;
                    return <button key={p} type="button" onClick={() => set({ [`${k}_pos`]: p })} title={`Place on the ${p}`} aria-pressed={on} data-testid={`${k}-pos-${p}`}
                      className={`w-7 h-7 shrink-0 rounded-md border inline-flex items-center justify-center ${on ? "bg-emerald-600 border-emerald-600 text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}><Icon size={13} /></button>;
                  })}
                </div>
                <p className="text-[10px] text-gray-400">Label · place on the line (left / centre / right). The label is always bold.</p>
              </StyleEditor>
            ))}
            <Field label="Title (blue badge) — leave empty to hide"><input className={inp} value={page.title} onChange={(e) => setPage({ title: e.target.value })} data-testid="letter-title" /></Field>
            <Field label="Line under the title — leave empty to hide"><input className={inp} value={page.subtitle} onChange={(e) => setPage({ subtitle: e.target.value })} data-testid="letter-subtitle" /></Field>
            <div className="flex items-center gap-3 text-xs flex-wrap" data-testid="title-colours">
              <span className="font-semibold text-gray-600">Title heading colour</span>
              <label className="inline-flex items-center gap-1.5"><input type="color" value={doc.title_bg} onChange={(e) => set({ title_bg: e.target.value })} className="w-8 h-7 rounded border border-gray-200" data-testid="title-bg" /> Background</label>
              <label className="inline-flex items-center gap-1.5"><input type="color" value={doc.title_color} onChange={(e) => set({ title_color: e.target.value })} className="w-8 h-7 rounded border border-gray-200" data-testid="title-fg" /> Text</label>
              <button type="button" onClick={() => set({ title_bg: DEFAULT_GREY, title_color: "#ffffff" })} className="text-gray-500 hover:text-gray-800 inline-flex items-center gap-1"><RotateCcw size={12} /> Default</button>
            </div>
            {page.title !== "" && <StyleEditor label={`Title — Page ${pageIdx + 1} only`} value={page.title_style} base={{ ...blockStyle(doc, "title"), wrap: true }} noColor
              onChange={(v) => setPage({ title_style: v })} testId="style-page-title" />}
            {page.subtitle !== "" && <StyleEditor label={`Heading under title — Page ${pageIdx + 1} only`} value={page.subtitle_style} base={{ ...blockStyle(doc, "subtitle"), color: "#111111", wrap: true }}
              onChange={(v) => setPage({ subtitle_style: v })} testId="style-page-subtitle" />}
          </Section>

          <Section title={`Content · Page ${pageIdx + 1} · ${page.flow.length} block${page.flow.length === 1 ? "" : "s"}`} open={open.text} onToggle={() => tog("text")} testId="letter-text-section">
            <Toggle checked={page.show_to} onChange={(v) => setPage({ show_to: v })} label="To (address block)" testId="letter-show-to" />
            <Toggle checked={page.show_subject} onChange={(v) => setPage({ show_subject: v })} label="Subject (विषय)" testId="letter-show-subject" />
            <div className="space-y-1" data-testid="letter-blocks">
              {(() => { let tN = 0, xN = 0; return page.flow.map((b, k) => {
                const label = b.type === "table" ? `Table ${++tN}` : `Text ${++xN}`;
                const preview = b.type === "table" ? `${b.columns.length} cols · ${b.rows.length} rows` : (docToText(b.doc).trim().slice(0, 40) || "empty");
                return (
                  <div key={b.id} className="flex items-center gap-1.5 rounded-lg border border-gray-100 px-2 py-1 text-xs" data-testid="letter-block-row">
                    <button type="button" onClick={() => (b.type === "table" ? setSelTable(b.id) : setActive({ page: pageIdx, key: "flow", t: b.id }))} className="font-semibold text-[#164FA3] shrink-0">{label}</button>
                    <span className="text-gray-400 truncate flex-1 min-w-0">{preview}</span>
                    <button type="button" onClick={() => blockAction(pageIdx, "up", b.id)} disabled={k === 0} className="text-gray-400 hover:text-gray-700 disabled:opacity-30" aria-label="Move up"><ArrowUp size={13} /></button>
                    <button type="button" onClick={() => blockAction(pageIdx, "down", b.id)} disabled={k === page.flow.length - 1} className="text-gray-400 hover:text-gray-700 disabled:opacity-30" aria-label="Move down"><ArrowDown size={13} /></button>
                    <button type="button" onClick={() => blockAction(pageIdx, "delete", b.id)} className="text-red-400 hover:text-red-600" aria-label="Delete"><Trash2 size={13} /></button>
                  </div>
                );
              }); })()}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button type="button" onClick={() => blockAction(pageIdx, "addText", null)} className="h-8 rounded-lg bg-blue-50 text-[#164FA3] text-xs font-semibold inline-flex items-center justify-center gap-1 hover:bg-blue-100" data-testid="letter-add-text"><Plus size={13} /> Add text</button>
              <button type="button" onClick={() => blockAction(pageIdx, "addTable", null)} className="h-8 rounded-lg bg-blue-50 text-[#164FA3] text-xs font-semibold inline-flex items-center justify-center gap-1 hover:bg-blue-100" data-testid="letter-add-table-2"><Plus size={13} /> Add table</button>
            </div>
            <p className="text-[11px] text-gray-500 bg-blue-50/60 rounded-lg px-2 py-1.5">Text and tables appear in this order on the page and in the PDF — add as many as you need, e.g. table → text → table. Hover a block on the page for ↑ ↓ + Text + Table ✕. Click any text or table cell to type; the formatting bar above the page formats the selection.</p>
          </Section>

          <Section title={`Tables · Page ${pageIdx + 1}${tbl ? ` · Table ${tables.indexOf(tbl) + 1} of ${tables.length} · ${T.columns.length} cols · ${T.rows.length} rows (${filledRows} filled)` : " · none"}`} open={open.table} onToggle={() => tog("table")} testId="letter-table-section">
            <div className="flex flex-wrap items-center gap-1.5">
              {tables.map((t, i) => (
                <button key={t.id} type="button" onClick={() => setSelTable(t.id)} data-testid={`table-tab-${i}`}
                  className={`h-8 px-3 rounded-lg text-xs font-semibold border ${tbl && t.id === tbl.id ? "bg-[#164FA3] border-[#164FA3] text-white" : "bg-white border-gray-200 text-gray-700 hover:bg-gray-50"}`}>Table {i + 1}</button>
              ))}
              <button type="button" onClick={() => blockAction(pageIdx, "addTable", null)} className="h-8 px-3 rounded-lg bg-blue-50 text-[#164FA3] text-xs font-semibold inline-flex items-center gap-1 hover:bg-blue-100" data-testid="letter-add-table">
                <Plus size={13} /> Add table</button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" data-testid="letter-paste-bar">
              {tbl && <button type="button" onClick={() => pasteRows("replace")} className="h-8 px-3 rounded-lg bg-amber-50 text-amber-800 text-xs font-semibold inline-flex items-center gap-1 hover:bg-amber-100" data-testid="letter-paste-table">
                <ClipboardPaste size={13} /> Paste copied rows into Table {tables.indexOf(tbl) + 1}</button>}
              <button type="button" onClick={() => pasteRows("new")} className="h-8 px-3 rounded-lg bg-amber-50 text-amber-800 text-xs font-semibold inline-flex items-center gap-1 hover:bg-amber-100" data-testid="letter-paste-new-table">
                <ClipboardPaste size={13} /> Paste as new table</button>
              <label className="text-xs text-gray-700 inline-flex items-center gap-1.5 font-semibold"><input type="checkbox" checked={pasteHindi} onChange={(e) => togglePasteHindi(e.target.checked)} className="accent-[#164FA3]" data-testid="letter-paste-hindi" /> Convert to Hindi</label>
              <span className="text-[11px] text-gray-500">From Announcement Pending: the table becomes exactly the copied rows × columns.</span>
            </div>
            {!tbl && <p className="text-[11px] text-gray-500">No table on this page. “Add table” puts one at the end of the page; “+ Table” on any text block (hover it on the page) puts one right below that text.</p>}
            {tbl && (<>
              <div className="flex items-center gap-3 text-xs flex-wrap" data-testid="table-head-colours">
                <span className="font-semibold text-gray-600">Table heading colour</span>
                <label className="inline-flex items-center gap-1.5"><input type="color" value={T.head_bg} onChange={(e) => setTable({ head_bg: e.target.value })} className="w-8 h-7 rounded border border-gray-200" data-testid="table-head-bg" /> Background</label>
                <label className="inline-flex items-center gap-1.5"><input type="color" value={T.head_color} onChange={(e) => setTable({ head_color: e.target.value })} className="w-8 h-7 rounded border border-gray-200" data-testid="table-head-fg" /> Text</label>
                <button type="button" onClick={() => setTable({ head_bg: DEFAULT_GREY, head_color: "#ffffff" })} className="text-gray-500 hover:text-gray-800 inline-flex items-center gap-1"><RotateCcw size={12} /> Default</button>
              </div>
              <StyleEditor label="This table’s heading — size, style, wrap" value={T.head_style} base={{ ...blockStyle(doc, "table_head"), wrap: true }} noColor
                onChange={(v) => setTable({ head_style: v })} testId="style-table-head" />
              {T.serial && (
                <StyleEditor label="SRL numbers — all" value={T.serial_style} base={{ ...blockStyle(doc, "table"), bold: true, align: "center", wrap: false }}
                  onChange={(v) => setTable({ serial_style: v })} testId="style-table-srl">
                  <div className="flex items-center gap-1.5 text-xs flex-wrap" data-testid="srl-one">
                    {srlSel == null ? <span className="text-[11px] text-gray-400">Click an SRL number on the page to give it its own size.</span> : (<>
                      <span className="font-semibold text-gray-700">SRL no. {srlSel + 1}</span>
                      <button type="button" onClick={() => onSrl(pageIdx, T.id, srlSel, -0.5)} className="w-7 h-7 rounded-md border border-gray-200 hover:bg-gray-50" data-testid="srl-one-dec">−</button>
                      <span className="w-12 text-center" data-testid="srl-one-size">{T.serial_sizes?.[srlSel] ?? srlBase(T)} pt</span>
                      <button type="button" onClick={() => onSrl(pageIdx, T.id, srlSel, 0.5)} className="w-7 h-7 rounded-md border border-gray-200 hover:bg-gray-50" data-testid="srl-one-inc">+</button>
                      {T.serial_sizes?.[srlSel] != null && <button type="button" onClick={() => setSrlSize(pageIdx, T, srlSel, null)} className="text-gray-500 hover:text-gray-800 inline-flex items-center gap-1" data-testid="srl-one-reset"><RotateCcw size={11} /> Same as all</button>}
                    </>)}
                  </div>
                </StyleEditor>
              )}
              <div className="flex items-center gap-3">
                <Toggle checked={T.serial} onChange={(v) => setTable({ serial: v })} label="Serial no. column" />
                {T.serial && <input className={`${inpBase} h-8 flex-1 min-w-0`} value={T.serial_label} onChange={(e) => setTable({ serial_label: e.target.value })} aria-label="Serial column heading" />}
              </div>
              {T.serial && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600" data-testid="srl-width">
                  <span className="font-medium">Srl. No. column width</span>
                  <span className="inline-flex rounded-md border border-gray-200 overflow-hidden">
                    {SERIAL_WIDTHS.map((w) => {
                      const on = normSerialW(T.serial_w) === w;
                      return (
                        <button key={w} type="button" onClick={() => setSerialWidthAll(w)} data-testid={`srl-width-${w}`} aria-pressed={on}
                          title={w === "fit" ? "Only as wide as the numbers / heading need" : w === 1 ? "Standard width" : "Double the standard width"}
                          className={`h-7 px-3 font-semibold ${on ? "bg-[#164FA3] text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}>{w === "fit" ? "Fit to text" : `${w}x`}</button>
                      );
                    })}
                  </span>
                  <span className="text-gray-400">{{ fit: "Just fits the full heading and numbers (wrap on or off)", 1: "Standard", 2: "Double width" }[normSerialW(T.serial_w)]} · all tables</span>
                </div>
              )}
              <div className="space-y-1.5" data-testid="letter-columns">
                {T.columns.map((c, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <input className={`${inpBase} h-8 flex-1 min-w-0`} value={c.label} onChange={(e) => setColumn(i, { label: e.target.value })} aria-label={`Column ${i + 1} heading`} data-testid={`letter-col-${i}`} />
                    <select className={`${inpBase} h-8 w-[64px] shrink-0 px-1`} value={c.width} onChange={(e) => setColumn(i, { width: Number(e.target.value) })} title="Column width">
                      {[1, 2, 3, 4, 5, 6].map((w) => <option key={w} value={w}>{w}×</option>)}
                    </select>
                    <button type="button" onClick={() => moveColumn(i, -1)} disabled={i === 0} className="text-gray-400 hover:text-gray-700 disabled:opacity-30" aria-label="Move left"><ArrowUp size={14} /></button>
                    <button type="button" onClick={() => moveColumn(i, 1)} disabled={i === T.columns.length - 1} className="text-gray-400 hover:text-gray-700 disabled:opacity-30" aria-label="Move right"><ArrowDown size={14} /></button>
                    <button type="button" onClick={() => removeColumn(i)} className="text-red-400 hover:text-red-600" aria-label="Remove column"><Trash2 size={14} /></button>
                  </div>
                ))}
                <button type="button" onClick={addColumn} className="text-xs font-semibold text-[#164FA3] inline-flex items-center gap-1" data-testid="letter-add-col"><Plus size={13} /> Add column</button>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-gray-500">Rows</span>
                <button type="button" onClick={() => setRowCount(T.rows.length - 1)} className="w-8 h-8 rounded-lg border border-gray-200 text-sm">−</button>
                <input type="number" min={0} max={200} className={`${inpBase} h-8 w-16 text-center`} value={T.rows.length} onChange={(e) => setRowCount(e.target.value)} data-testid="letter-rows" />
                <button type="button" onClick={() => setRowCount(T.rows.length + 1)} className="w-8 h-8 rounded-lg border border-gray-200 text-sm" data-testid="letter-add-row">+</button>
                <button type="button" onClick={removeEmptyRows} className="text-xs text-gray-500 hover:text-gray-800 inline-flex items-center gap-1" title="Remove empty rows"><RotateCcw size={12} /> Remove empty</button>
              </div>
              <div className="rounded-lg border border-gray-100 bg-gray-50/60 p-2 space-y-1.5" data-testid="letter-merge-panel">
                <div className="text-xs font-semibold text-gray-700 flex items-center gap-1"><TableCellsMerge size={13} /> Merge cells</div>
                <p className="text-[10px] text-gray-500">Click a cell on the page, then Shift+click another cell in the same row — or choose here. Text wraps inside cells (Enter = new line).</p>
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-gray-500">Row</span>
                  <select className={`${inpBase} h-8 w-[64px] px-1 text-xs`} value={sel ? sel.r : ""} data-testid="merge-row"
                    onChange={(e) => setCellSel({ page: pageIdx, t: tbl.id, r: Number(e.target.value), c1: 0, c2: Math.max(0, T.columns.length - 1) })}>
                    <option value="" disabled>–</option>
                    {T.rows.map((_, i) => <option key={i} value={i}>{i + 1}</option>)}
                  </select>
                  <span className="text-gray-500">col</span>
                  <select className={`${inpBase} h-8 w-[56px] px-1 text-xs`} value={sel ? sel.c1 : ""} disabled={!sel} data-testid="merge-from"
                    onChange={(e) => setCellSel({ ...sel, c1: Math.min(Number(e.target.value), sel.c2) })}>
                    {T.columns.map((_, i) => <option key={i} value={i}>{i + 1}</option>)}
                  </select>
                  <span className="text-gray-500">to</span>
                  <select className={`${inpBase} h-8 w-[56px] px-1 text-xs`} value={sel ? sel.c2 : ""} disabled={!sel} data-testid="merge-to"
                    onChange={(e) => setCellSel({ ...sel, c2: Math.max(Number(e.target.value), sel.c1) })}>
                    {T.columns.map((_, i) => <option key={i} value={i}>{i + 1}</option>)}
                  </select>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" disabled={!sel || sel.c2 <= sel.c1} onClick={() => mergeCells(sel.r, sel.c1, sel.c2)} data-testid="merge-btn"
                    className="h-8 px-2.5 rounded-lg bg-[#164FA3] text-white text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-40"><TableCellsMerge size={13} /> Merge</button>
                  <button type="button" disabled={!sel} onClick={() => mergeCells(sel.r, 0, T.columns.length - 1)} data-testid="merge-row-btn"
                    className="h-8 px-2.5 rounded-lg border border-gray-200 bg-white text-xs font-medium disabled:opacity-40">Merge whole row</button>
                  <button type="button" disabled={!sel} onClick={() => unmergeCells(sel.r, sel.c1, sel.c2)} data-testid="unmerge-btn"
                    className="h-8 px-2.5 rounded-lg border border-gray-200 bg-white text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40"><TableCellsSplit size={13} /> Unmerge</button>
                </div>
              </div>
              <button type="button" onClick={() => setPicker(true)} className="w-full h-9 rounded-lg bg-blue-50 text-[#164FA3] text-sm font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-blue-100" data-testid="letter-from-contacts">
                <Users size={14} /> Add people from Contacts</button>
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-gray-400">Type in the table cells directly on the page preview →</p>
                <button type="button" onClick={() => blockAction(pageIdx, "delete", tbl.id)} className="h-8 px-2.5 rounded-lg border border-red-200 text-red-600 text-xs font-medium inline-flex items-center gap-1 hover:bg-red-50 shrink-0" data-testid="letter-del-table"><Trash2 size={13} /> Delete table</button>
              </div>
            </>)}
          </Section>

          <Section title={`Photos & shapes · Page ${pageIdx + 1}${page.items.length ? ` · ${page.items.length}` : ""}`} open={open.items} onToggle={() => tog("items")} testId="letter-items-section" right={<Shapes size={14} className="text-gray-400" />}>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="h-9 rounded-lg bg-blue-50 text-[#164FA3] text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer hover:bg-blue-100">
                <ImageIcon size={14} /> Upload photo
                <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" data-testid="letter-add-photo"
                  onChange={upload((url, img) => { const w = 160; addItem({ type: "image", src: url, w, h: Math.max(20, Math.round(w * img.h / img.w)), sw: 0 }); }, 1400)} />
              </label>
              <button type="button" onClick={() => addItem({ type: "rect" })} className="h-9 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center justify-center gap-1 hover:bg-gray-50" data-testid="letter-add-rect"><Square size={14} /> Box</button>
              <button type="button" onClick={() => addItem({ type: "rect", radius: 12, fill: "#EAF1FB", text: "Text", w: 180, h: 60 })} className="h-9 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center justify-center gap-1 hover:bg-gray-50" data-testid="letter-add-textbox"><Type size={14} /> Text box</button>
              <button type="button" onClick={() => addItem({ type: "ellipse", w: 100, h: 100 })} className="h-9 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center justify-center gap-1 hover:bg-gray-50" data-testid="letter-add-circle"><Circle size={14} /> Circle</button>
              <button type="button" onClick={() => addItem({ type: "line", w: 200, h: 6, sw: 1.5 })} className="h-9 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center justify-center gap-1 hover:bg-gray-50 col-span-2" data-testid="letter-add-line"><Minus size={14} /> Line</button>
            </div>
            {page.items.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {page.items.map((x, i) => (
                  <button key={x.id} type="button" onClick={() => setSelItem(x.id)}
                    className={`h-7 px-2 rounded-md text-[11px] font-medium border ${x.id === selItem ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}>
                    {i + 1}. {{ image: "Photo", rect: x.text ? "Text box" : "Box", ellipse: "Circle", line: "Line" }[x.type]}
                  </button>
                ))}
              </div>
            )}
            {item ? (
              <div className="rounded-lg border border-gray-100 p-2 space-y-2" data-testid="letter-item-props">
                <div className="grid grid-cols-4 gap-1.5">
                  {["x", "y", "w", "h"].map((k) => (
                    <label key={k} className="block"><span className="text-[10px] font-semibold text-gray-500 uppercase">{k === "w" ? "Width" : k === "h" ? "Height" : k}</span>
                      <input type="number" className={`${inpBase} h-8 w-full px-1.5 text-xs`} value={item[k]} onChange={(e) => updateItem(item.id, { [k]: Number(e.target.value) || 0 })} data-testid={`item-${k}`} /></label>
                  ))}
                </div>
                {item.type === "image" && (
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-gray-500">Fit</span>
                    <select className={`${inpBase} h-8 px-1.5 text-xs`} value={item.fit} onChange={(e) => updateItem(item.id, { fit: e.target.value })}><option value="contain">Whole photo</option><option value="cover">Fill the box (crop)</option></select>
                    <span className="text-gray-500">Corners</span>
                    <input type="number" min={0} className={`${inpBase} h-8 w-14 px-1.5 text-xs`} value={item.radius} onChange={(e) => updateItem(item.id, { radius: Number(e.target.value) || 0 })} />
                  </div>
                )}
                {(item.type === "rect" || item.type === "ellipse") && (
                  <div className="flex items-center gap-2 text-xs flex-wrap">
                    <span className="text-gray-500">Fill</span>
                    <input type="color" value={item.fill === "transparent" ? "#ffffff" : item.fill} onChange={(e) => updateItem(item.id, { fill: e.target.value })} className="w-8 h-7 rounded border border-gray-200" data-testid="item-fill" />
                    <Toggle checked={item.fill === "transparent"} onChange={(v) => updateItem(item.id, { fill: v ? "transparent" : "#EAF1FB" })} label="No fill" />
                    {item.type === "rect" && <><span className="text-gray-500">Corners</span><input type="number" min={0} className={`${inpBase} h-8 w-14 px-1.5 text-xs`} value={item.radius} onChange={(e) => updateItem(item.id, { radius: Number(e.target.value) || 0 })} /></>}
                  </div>
                )}
                <div className="flex items-center gap-2 text-xs flex-wrap">
                  <span className="text-gray-500">{item.type === "line" ? "Colour" : "Border"}</span>
                  <input type="color" value={item.stroke} onChange={(e) => updateItem(item.id, { stroke: e.target.value })} className="w-8 h-7 rounded border border-gray-200" data-testid="item-stroke" />
                  <span className="text-gray-500">{item.type === "line" ? "Thickness" : "Width"}</span>
                  <input type="number" min={0} max={12} step={0.5} className={`${inpBase} h-8 w-14 px-1.5 text-xs`} value={item.sw} onChange={(e) => updateItem(item.id, { sw: Number(e.target.value) || 0 })} data-testid="item-sw" />
                  <span className="text-gray-500">Opacity</span>
                  <input type="range" min={0.1} max={1} step={0.05} value={item.opacity} onChange={(e) => updateItem(item.id, { opacity: Number(e.target.value) })} className="w-20" />
                </div>
                {(item.type === "rect" || item.type === "ellipse") && (
                  <div className="space-y-1.5">
                    <textarea rows={2} className={area} placeholder="Text inside the shape (optional)" value={item.text} onChange={(e) => updateItem(item.id, { text: e.target.value })} data-testid="item-text" />
                    <div className="flex items-center gap-1.5 text-xs">
                      <input type="color" value={item.color} onChange={(e) => updateItem(item.id, { color: e.target.value })} className="w-8 h-7 rounded border border-gray-200" title="Text colour" />
                      <select className={`${inpBase} h-8 w-[64px] px-1 text-xs`} value={item.size} onChange={(e) => updateItem(item.id, { size: Number(e.target.value) })}>
                        {[8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32].map((n) => <option key={n} value={n}>{n} pt</option>)}
                      </select>
                      <button type="button" onClick={() => updateItem(item.id, { bold: !item.bold })} aria-pressed={item.bold}
                        className={`w-7 h-7 rounded-md border inline-flex items-center justify-center ${item.bold ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600"}`}><Bold size={13} /></button>
                      {["left", "center", "right"].map((a) => { const Icon = ALIGN_ICON[a]; return (
                        <button key={a} type="button" onClick={() => updateItem(item.id, { align: a })} aria-pressed={item.align === a}
                          className={`w-7 h-7 rounded-md border inline-flex items-center justify-center ${item.align === a ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600"}`}><Icon size={13} /></button>); })}
                    </div>
                  </div>
                )}
                <div className="flex gap-1.5">
                  <button type="button" onClick={() => duplicateItem(item.id)} className="h-8 px-2.5 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center gap-1 hover:bg-gray-50"><Copy size={13} /> Duplicate</button>
                  <button type="button" onClick={() => removeItem(item.id)} className="h-8 px-2.5 rounded-lg border border-red-200 text-red-600 text-xs font-medium inline-flex items-center gap-1 hover:bg-red-50" data-testid="item-delete"><Trash2 size={13} /> Delete</button>
                </div>
              </div>
            ) : <p className="text-[11px] text-gray-400">Add a photo or shape, then drag it on the page to place it; drag its blue corner to resize.</p>}
          </Section>

          <Section title="Fonts & alignment" open={open.style} onToggle={() => tog("style")} testId="letter-style-section" right={<Type size={14} className="text-gray-400" />}>
            <Field label="Document font (used wherever a block says “Document font”)">
              <select className={inp} value={doc.font} onChange={(e) => set({ font: e.target.value })} data-testid="letter-doc-font"
                style={{ fontFamily: `'${fontFamilyName(doc.font)}', sans-serif` }}>
                {FONTS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </select>
            </Field>
            <div className="flex flex-wrap gap-1.5">
              {FONTS.map((f) => (
                <button key={f.key} type="button" onClick={() => set({ font: f.key })} title={f.label}
                  className={`px-2 py-1 rounded-md border text-xs ${doc.font === f.key ? "border-[#164FA3] bg-blue-50 text-[#164FA3]" : "border-gray-200 text-gray-700 hover:bg-gray-50"}`}
                  style={{ fontFamily: `'${fontFamilyName(f.key)}', sans-serif` }}>आम आदमी · Aa</button>
              ))}
            </div>
            {STYLE_BLOCKS.map((b) => <StyleRow key={b.key} doc={doc} block={b} setStyle={setStyle} />)}
            <button type="button" onClick={() => set({ styles: {}, font: "noto" })} className="text-xs text-gray-500 hover:text-gray-800 inline-flex items-center gap-1"><RotateCcw size={12} /> Reset all fonts & alignment</button>
          </Section>

          <Section title={`Signatures · ${doc.signatures.length} of ${MAX_SIGNATURES}`} open={open.sign} onToggle={() => tog("sign")} testId="letter-sign-section"
            right={<Toggle checked={page.show_signature} onChange={(v) => setPage({ show_signature: v })} label={`On page ${pageIdx + 1}`} testId="letter-show-sign" />}>
            <div className="rounded-lg border border-gray-100 bg-gray-50/60 p-2 space-y-1.5">
              <div className="text-xs font-semibold text-gray-700">Signature line (all signatures side by side)</div>
              <div className="grid grid-cols-2 gap-1.5">
                <label className="block"><span className="text-[10px] font-semibold text-gray-500">Arrangement</span>
                  <select className={`${inpBase} h-8 w-full px-1.5 text-xs`} value={doc.sig_layout.arrange} onChange={(e) => setSigLayout({ arrange: e.target.value })} data-testid="sig-arrange">
                    <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option><option value="spread">Spread evenly</option>
                  </select></label>
                <label className="block"><span className="text-[10px] font-semibold text-gray-500">Gap between (pt)</span>
                  <input type="number" min={0} max={200} className={`${inpBase} h-8 w-full px-1.5 text-xs`} value={doc.sig_layout.gap} onChange={(e) => setSigLayout({ gap: Number(e.target.value) || 0 })} data-testid="sig-gap" /></label>
                <label className="block"><span className="text-[10px] font-semibold text-gray-500">Space above (pt)</span>
                  <input type="number" min={0} max={300} className={`${inpBase} h-8 w-full px-1.5 text-xs`} value={doc.sig_layout.margin_top} onChange={(e) => setSigLayout({ margin_top: Number(e.target.value) || 0 })} /></label>
                <label className="block"><span className="text-[10px] font-semibold text-gray-500">Signature height (pt)</span>
                  <input type="number" min={20} max={120} className={`${inpBase} h-8 w-full px-1.5 text-xs`} value={doc.sig_layout.img_h} onChange={(e) => setSigLayout({ img_h: Number(e.target.value) || 42 })} /></label>
              </div>
              <div className="flex items-center gap-1.5 text-xs flex-wrap">
                <span className="text-gray-600 font-semibold">Signature area (no image yet)</span>
                {SIG_AREAS.map((a) => (
                  <button key={a.key} type="button" onClick={() => setSigLayout({ area: a.key })} aria-pressed={doc.sig_layout.area === a.key} data-testid={`sig-area-${a.key}`}
                    className={`h-7 px-2.5 rounded-md border text-xs font-medium ${doc.sig_layout.area === a.key ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}>{a.label}</button>
                ))}
                {doc.sig_layout.area === "box" && (
                  <label className="inline-flex items-center gap-1 ml-1 text-gray-600" title="Box colour">
                    <input type="color" value={doc.sig_layout.box_color} onChange={(e) => setSigLayout({ box_color: e.target.value })} className="w-7 h-7 rounded border border-gray-200" data-testid="sig-box-color" /> Colour
                    {doc.sig_layout.box_color !== "#e5e7eb" && <button type="button" onClick={() => setSigLayout({ box_color: "#e5e7eb" })} className="text-[10px] text-gray-500 hover:text-gray-800 ml-1">Grey</button>}
                  </label>
                )}
                <span className="text-[10px] text-gray-400 w-full">Shown on the page and printed in the PDF, so it can be signed by hand. Click the area on the page to add a signature image.</span>
                {doc.sig_layout.area === "box" && (
                  <div className="flex items-center gap-1.5 w-full flex-wrap">
                    <span className="text-gray-600 font-semibold">Signature image</span>
                    {SIG_IMG_POS.map((a) => (
                      <button key={a.key} type="button" onClick={() => setSigLayout({ img_pos: a.key })} aria-pressed={doc.sig_layout.img_pos === a.key} data-testid={`sig-imgpos-${a.key}`}
                        className={`h-7 px-2.5 rounded-md border text-xs font-medium ${doc.sig_layout.img_pos === a.key ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50"}`}>{a.label}</button>
                    ))}
                    {doc.sig_layout.img_pos === "covered" && (
                      <button type="button" onClick={() => setSigLayout({ reveal: !doc.sig_layout.reveal })} aria-pressed={doc.sig_layout.reveal} data-testid="sig-reveal"
                        className={`h-7 px-2.5 rounded-md border text-xs font-semibold inline-flex items-center gap-1 ${doc.sig_layout.reveal ? "bg-emerald-600 border-emerald-600 text-white" : "border-gray-200 text-gray-700 hover:bg-gray-50"}`}>
                        {doc.sig_layout.reveal ? <><EyeOff size={13} /> Hide signature</> : <><Eye size={13} /> Show signature</>}
                      </button>
                    )}
                    {doc.sig_layout.img_pos === "covered" && <span className="text-[10px] text-gray-400 w-full">{doc.sig_layout.reveal ? "Signature shown — on the page and in the PDF." : "Signature covered by the grey box (only its edges show) — on the page and in the PDF. Click Show signature to display it."}</span>}
                  </div>
                )}
              </div>
            </div>
            {doc.signatures.map((g, i) => (
              <div key={g.id} className="rounded-lg border border-gray-100 p-2 space-y-1.5" data-testid="sig-card">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-gray-700">Signature {i + 1}</span>
                  <button type="button" onClick={() => moveSig(i, -1)} disabled={i === 0} className="ml-auto text-gray-400 hover:text-gray-700 disabled:opacity-30" aria-label="Move left"><ArrowLeft size={14} /></button>
                  <button type="button" onClick={() => moveSig(i, 1)} disabled={i === doc.signatures.length - 1} className="text-gray-400 hover:text-gray-700 disabled:opacity-30" aria-label="Move right"><ArrowRight size={14} /></button>
                  <button type="button" onClick={() => removeSig(i)} className="text-red-400 hover:text-red-600" aria-label="Remove signature" data-testid="sig-remove"><Trash2 size={14} /></button>
                </div>
                <div className="flex items-center gap-2">
                  {g.img ? <img src={g.img} alt="" className="h-9 max-w-[110px] object-contain border border-gray-100 rounded" /> : <span className="text-[11px] text-gray-400">No signature image</span>}
                  <label className="ml-auto h-8 px-2.5 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center gap-1 cursor-pointer hover:bg-gray-50">
                    <ImagePlus size={13} /> Upload<input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={upload(async (u) => { putSigImg(i, await cleanSignature(u)); setDirty(true); }, 1200)} data-testid={i === 0 ? "letter-sign-upload" : `sig-upload-${i}`} />
                  </label>
                  {g.img && <button type="button" onClick={() => setSig(i, { img: "" })} className="text-red-400 hover:text-red-600" aria-label="Remove image"><Trash2 size={13} /></button>}
                </div>
                <input className={`${inpBase} h-8 w-full text-xs`} placeholder="Name" value={g.name} onChange={(e) => setSig(i, { name: e.target.value })} data-testid={`sig-name-${i}`} />
                <input className={`${inpBase} h-8 w-full text-xs`} placeholder="Designation" value={g.designation} onChange={(e) => setSig(i, { designation: e.target.value })} data-testid={`sig-desig-${i}`} />
                <div className="flex items-center gap-1 flex-wrap text-[10px] text-gray-500">
                  {["left", "center", "right"].map((a) => { const Icon = ALIGN_ICON[a]; return (
                    <button key={a} type="button" onClick={() => setSig(i, { align: a })} aria-pressed={g.align === a} title={`Align ${a}`} data-testid={`sig-align-${i}-${a}`}
                      className={`w-7 h-7 rounded-md border inline-flex items-center justify-center ${g.align === a ? "bg-[#164FA3] border-[#164FA3] text-white" : "border-gray-200 text-gray-600"}`}><Icon size={13} /></button>); })}
                  <span className="ml-1">Width</span>
                  <input type="number" min={0} max={500} className={`${inpBase} h-7 w-[60px] px-1 text-xs`} value={g.width || ""} placeholder="Auto" onChange={(e) => setSig(i, { width: Number(e.target.value) || 0 })} title="Width in pt (empty = automatic)" />
                  <span title="Move left (−) / right (+), in pt">↔</span>
                  <input type="number" min={-200} max={200} className={`${inpBase} h-7 w-[52px] px-1 text-xs`} value={g.dx} onChange={(e) => setSig(i, { dx: Number(e.target.value) || 0 })} title="Move left (−) / right (+), in pt" data-testid={`sig-dx-${i}`} />
                  <span title="Move up (−) / down (+), in pt">↕</span>
                  <input type="number" min={-200} max={200} className={`${inpBase} h-7 w-[52px] px-1 text-xs`} value={g.dy} onChange={(e) => setSig(i, { dy: Number(e.target.value) || 0 })} title="Move up (−) / down (+), in pt" />
                </div>
              </div>
            ))}
            <button type="button" onClick={addSig} disabled={doc.signatures.length >= MAX_SIGNATURES} data-testid="sig-add"
              className="w-full h-9 rounded-lg bg-blue-50 text-[#164FA3] text-sm font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-blue-100 disabled:opacity-40">
              <PenLine size={14} /> {doc.signatures.length >= MAX_SIGNATURES ? `Maximum ${MAX_SIGNATURES} signatures` : "Add signature"}</button>
          </Section>

          <Section title="Copy to" open={open.copy} onToggle={() => tog("copy")} right={<Toggle checked={page.show_copy_to} onChange={(v) => setPage({ show_copy_to: v })} label={`On page ${pageIdx + 1}`} />}>
            <input className={inp} value={doc.copy_to_label} onChange={(e) => set({ copy_to_label: e.target.value })} aria-label="Copy to heading" />
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600" data-testid="theme-color-row">
              <span className="font-medium">Theme colour</span>
              <input type="color" value={doc.theme_color || "#ffffff"} onChange={(e) => set({ theme_color: e.target.value })} className="w-8 h-7 rounded border border-gray-200" data-testid="theme-color" aria-label="Theme colour" />
              <span className="text-gray-500">{doc.theme_color ? `Copy heading filled ${doc.theme_color}` : "None — heading has no fill"}</span>
              <button type="button" onClick={() => set({ theme_color: doc.title_bg })} className="text-[#164FA3] hover:underline">Same as title</button>
              {doc.theme_color && <button type="button" onClick={() => set({ theme_color: "" })} className="text-gray-500 hover:text-gray-800 inline-flex items-center gap-1" data-testid="theme-color-none"><RotateCcw size={11} /> None</button>}
            </div>
            {doc.copy_to.map((x, i) => (
              <div key={i} className="flex items-center gap-1.5">
                <span className="text-xs text-gray-400 w-4">{i + 1}.</span>
                <input className={`${inpBase} h-8 flex-1 min-w-0`} value={x} onChange={(e) => set({ copy_to: doc.copy_to.map((y, j) => (j === i ? e.target.value : y)) })} />
                <button type="button" onClick={() => set({ copy_to: doc.copy_to.filter((_, j) => j !== i) })} className="text-red-400 hover:text-red-600" aria-label="Remove"><Trash2 size={14} /></button>
              </div>
            ))}
            <button type="button" onClick={() => set({ copy_to: [...doc.copy_to, ""] })} className="text-xs font-semibold text-[#164FA3] inline-flex items-center gap-1"><Plus size={13} /> Add line</button>
          </Section>

          <Section title="Letterhead & header" open={open.lh} onToggle={() => tog("lh")} testId="letter-lh-section" right={<PanelTop size={14} className="text-gray-400" />}>
            <Field label="Header design">
              <select className={inp} value={doc.letterhead.layout} onChange={(e) => setLh({ layout: e.target.value })} data-testid="letter-lh-layout">
                {HEADER_LAYOUTS.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
              </select>
            </Field>
            {doc.letterhead.layout === "image" && (
              <div className="rounded-lg border border-dashed border-gray-300 p-2 space-y-1.5">
                {doc.letterhead.header_img ? <img src={doc.letterhead.header_img} alt="" className="w-full max-h-24 object-contain" /> : <p className="text-[11px] text-gray-500">Upload a full-width header picture (e.g. your printed letterhead top, about 2480 × 500 px).</p>}
                <div className="flex gap-1.5">
                  <label className="h-8 px-2.5 rounded-lg bg-blue-50 text-[#164FA3] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer hover:bg-blue-100">
                    <ImagePlus size={13} /> {doc.letterhead.header_img ? "Change" : "Upload"} header image
                    <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" data-testid="letter-lh-header-img"
                      onChange={upload((url, img) => setLh({ header_img: url, header_img_h: Math.min(260, Math.round(PAGE_W * img.h / img.w)) }), 2000)} />
                  </label>
                  {doc.letterhead.header_img && <button type="button" onClick={() => setLh({ header_img: "", header_img_h: 0 })} className="h-8 px-2 rounded-lg border border-red-200 text-red-600 text-xs"><Trash2 size={13} /></button>}
                </div>
              </div>
            )}
            {["classic", "centered", "minimal"].includes(doc.letterhead.layout) && (
              <div className="flex items-center gap-3 text-xs flex-wrap">
                <label className="inline-flex items-center gap-1.5"><input type="color" value={doc.letterhead.color_a} onChange={(e) => setLh({ color_a: e.target.value })} className="w-8 h-7 rounded border border-gray-200" data-testid="letter-lh-color-a" /> Colour 1</label>
                <label className="inline-flex items-center gap-1.5"><input type="color" value={doc.letterhead.color_b} onChange={(e) => setLh({ color_b: e.target.value })} className="w-8 h-7 rounded border border-gray-200" /> Colour 2</label>
                <Toggle checked={doc.letterhead.show_arc} onChange={(v) => setLh({ show_arc: v })} label="Grey arc" />
                <button type="button" onClick={() => setLh({ color_a: DEFAULT_LETTERHEAD.color_a, color_b: DEFAULT_LETTERHEAD.color_b })} className="text-gray-500 hover:text-gray-800 inline-flex items-center gap-1"><RotateCcw size={12} /> Colours</button>
              </div>
            )}
            <Toggle checked={doc.letterhead.show_footer} onChange={(v) => setLh({ show_footer: v })} label="Show footer" testId="letter-lh-footer" />
            {doc.letterhead.show_footer && (
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-gray-500">Footer picture (optional)</span>
                {doc.letterhead.footer_img && <img src={doc.letterhead.footer_img} alt="" className="h-6 max-w-[90px] object-contain" />}
                <label className="ml-auto h-8 px-2.5 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center gap-1 cursor-pointer hover:bg-gray-50">
                  <ImagePlus size={13} /> Upload<input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={upload((url, img) => setLh({ footer_img: url, footer_img_h: Math.min(140, Math.round(PAGE_W * img.h / img.w)) }), 2000)} />
                </label>
                {doc.letterhead.footer_img && <button type="button" onClick={() => setLh({ footer_img: "", footer_img_h: 0 })} className="text-red-400 hover:text-red-600" aria-label="Remove footer picture"><Trash2 size={14} /></button>}
              </div>
            )}
            <Field label="Party name"><input className={inp} value={doc.letterhead.party_name} onChange={(e) => setLh({ party_name: e.target.value })} data-testid="letter-lh-name" /></Field>
            <Field label="Address"><input className={inp} value={doc.letterhead.address} onChange={(e) => setLh({ address: e.target.value })} /></Field>
            <Field label="Phone / Email line"><input className={inp} value={doc.letterhead.contact} onChange={(e) => setLh({ contact: e.target.value })} /></Field>
            <Field label="Symbol caption"><input className={inp} value={doc.letterhead.symbol_label} onChange={(e) => setLh({ symbol_label: e.target.value })} /></Field>
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">Symbol image</span>
              {doc.letterhead.symbol_img ? <img src={doc.letterhead.symbol_img} alt="" className="h-7 max-w-[90px] object-contain" /> : <img src="/letter/broom.png" alt="Broom" className="h-6 max-w-[90px] object-contain" title="Party broom symbol (default)" />}
              <label className="ml-auto h-8 px-2.5 rounded-lg border border-gray-200 text-xs font-medium inline-flex items-center gap-1 cursor-pointer hover:bg-gray-50">
                <ImagePlus size={13} /> Upload<input type="file" accept="image/png,image/jpeg" className="hidden" onChange={upload((u) => setLh({ symbol_img: u }), 600)} />
              </label>
              {doc.letterhead.symbol_img && <button type="button" onClick={() => setLh({ symbol_img: "" })} className="text-red-400 hover:text-red-600" aria-label="Remove symbol"><Trash2 size={14} /></button>}
            </div>
            <Field label="Footer line 1"><input className={inp} value={doc.letterhead.footer1} onChange={(e) => setLh({ footer1: e.target.value })} /></Field>
            <Field label="Footer line 2"><input className={inp} value={doc.letterhead.footer2} onChange={(e) => setLh({ footer2: e.target.value })} /></Field>
            <details className="rounded-lg border border-gray-100" data-testid="lh-text-styles">
              <summary className="cursor-pointer px-2 py-1.5 text-xs font-semibold text-gray-700">Letterhead text sizes &amp; style (each line separately)</summary>
              <div className="p-1.5 space-y-1.5">
                {LETTERHEAD_LINES.map(({ key, label }) => (
                  <StyleEditor key={key} label={label} value={doc.letterhead.text_styles?.[key]} base={letterheadBase(doc.letterhead, key)}
                    onChange={(v) => setLh({ text_styles: { ...(doc.letterhead.text_styles || {}), [key]: v } })} testId={`style-lh-${key}`} />
                ))}
              </div>
            </details>
            <button type="button" onClick={saveDefaultLetterhead} disabled={!!busy} className="w-full h-9 rounded-lg border border-gray-200 text-sm font-medium hover:bg-gray-50 disabled:opacity-50" data-testid="letter-lh-default">
              {busy === "lh" ? <Loader2 size={14} className="animate-spin inline" /> : "Use this letterhead for all new documents"}</button>
          </Section>
        </div>

        {/* Live preview — every page */}
        <div className="bg-gray-100 rounded-2xl p-3 sm:p-5 min-w-0">
          <div className="sticky top-0 z-30 -mx-3 sm:-mx-5 -mt-3 sm:-mt-5 mb-4 px-2 py-1.5 bg-white/95 backdrop-blur border-b border-gray-200 rounded-t-2xl shadow-sm">
            <FormatToolbar editor={editor} baseSize={active ? blockStyle(doc, active.key === "cell" ? "table" : active.key === "flow" ? "body" : active.key).size : 10.5}
              cell={cellTargetValid ? { r: cellTarget.r, c: cellTarget.c1 } : null}
              cellBg={cellTargetValid ? targetTable.cell_bg[`${cellTarget.r}:${cellTarget.c1}`] : null}
              onCellBg={setCellBg}
              cellNowrap={cellTargetValid ? !!targetTable.cell_nowrap[`${cellTarget.r}:${cellTarget.c1}`] : false} onCellNowrap={setCellNowrap}
              onMessage={(m) => flash(m)} />
          </div>
          <PhotoCtx.Provider value={photoCtx}>
          <div className="space-y-6" ref={wrapRef} onPasteCapture={onPreviewPaste}>
          {doc.pages.map((p, i) => (
            <PagePreview key={i} doc={doc} page={p} index={i} total={doc.pages.length} scale={scale} selected={i === pageIdx}
              onSelect={() => setPi(i)} setPage={(patch) => setPageAt(i, patch)} setCell={(t, ri, ci, v) => setCellAt(i, t, ri, ci, v)} setDoc={set}
              setBlock={(id, patch) => setBlockAt(i, id, patch)} onBlock={(action, id) => blockAction(i, action, id)}
              selTableId={i === pageIdx ? (tbl?.id || null) : null} onSelectTable={(t) => { setPi(i); setSelTable(t); }}
              selSrl={selSrl && selSrl.page === i ? selSrl : null} onSrl={(t, r, d) => onSrl(i, t, r, d)}
              onMeasure={(hNat) => setDoc((d) => ({ ...d, pages: d.pages.map((pg, j) => (j === i ? { ...pg, layout: { ...normalizePageLayout(pg.layout), measured_h: hNat } } : pg)) }))}
              cellSel={cellSel} onCell={(t, r, c, n, ext) => onCell(i, t, r, c, n, ext)}
              selItem={i === pageIdx ? selItem : null} onSelectItem={setSelItem} onItemChange={updateItemAt(i)}
              active={active} setActive={(a) => { setActive(a); setSelItem(null); }} onEditor={setEditor}
              onSigUpload={(si) => upload(async (u) => { putSigImg(si, await cleanSignature(u)); setDirty(true); }, 1200)} />
          ))}
          <button type="button" onClick={() => addPage("text")} className="w-full h-12 rounded-xl border-2 border-dashed border-gray-300 text-gray-500 text-sm font-semibold inline-flex items-center justify-center gap-1.5 hover:border-[#164FA3] hover:text-[#164FA3]">
            <Plus size={16} /> Add page</button>
          </div>
          </PhotoCtx.Provider>
        </div>
      </div>

      {picker && <ContactPicker onClose={() => setPicker(false)} onAdd={addContacts} />}
    </div>
  );
}
