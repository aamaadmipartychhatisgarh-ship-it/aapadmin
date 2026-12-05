// ANNOUNCEMENT / LETTERHEAD documents — shared (client + server, no DB / no Node APIs) so the on-screen editor preview and the
// exported PDF are built from exactly the same document object.
//
// A document = letterhead + document-wide settings (Ref. No., Dated, signature, copy-to, font, text styles) + one or more
// PAGES. Each page has its own content blocks (title, subtitle, To, Subject, body, table) and its own switches for the
// Ref./Dated line, signature and copy-to. Every page is printed on the letterhead. The "templates" are ready-made starting
// points; every block can be switched on/off and edited, so any other form can be built from the same editor.

export const DEFAULT_LETTERHEAD = {
  party_name: "Aam Aadmi Party",
  address: "1, Pandit Ravi Shankar Shukla Lane, New Delhi, Delhi 110001",
  contact: "Phone : +91 9718500606, Email : info@aamaadmiparty.org",
  symbol_label: "Election Symbol : Broom",
  symbol_img: "",              // optional uploaded image (data URL); empty = the built-in broom drawing
  footer1: "Phone : +91 9718500606 | Email : contact@aamaadmiparty.org",
  footer2: "www.aamaadmiparty.org | Facebook : AamAadmiParty | Twitter : @AamAadmiParty",
};

// Fonts bundled in public/fonts — every one carries Hindi (Devanagari) + English and a real Bold. Same files are used by the
// screen preview (@font-face) and the PDF, so what you see is what is exported.
export const FONTS = [
  { key: "noto", label: "Noto Sans (default)", regular: "NotoSansDevanagari_400Regular.ttf", bold: "NotoSansDevanagari_700Bold.ttf" },
  { key: "hind", label: "Hind", regular: "Hind-Regular.ttf", bold: "Hind-Bold.ttf" },
  { key: "mukta", label: "Mukta", regular: "Mukta-Regular.ttf", bold: "Mukta-Bold.ttf" },
  { key: "poppins", label: "Poppins", regular: "Poppins-Regular.ttf", bold: "Poppins-Bold.ttf" },
  { key: "martel", label: "Martel (serif)", regular: "Martel-Regular.ttf", bold: "Martel-Bold.ttf" },
  { key: "laila", label: "Laila", regular: "Laila-Regular.ttf", bold: "Laila-Bold.ttf" },
  { key: "kalam", label: "Kalam (handwriting)", regular: "Kalam-Regular.ttf", bold: "Kalam-Bold.ttf" },
];
export const fontFamilyName = (key) => `LF-${FONTS.some((f) => f.key === key) ? key : "noto"}`;

// Text blocks whose font / size / bold / alignment can be set.
export const STYLE_BLOCKS = [
  { key: "title", label: "Title", aligns: ["left", "center", "right"] },
  { key: "subtitle", label: "Line under title", aligns: ["left", "center", "right"] },
  { key: "to", label: "To (address)", aligns: ["left", "center", "right"] },
  { key: "subject", label: "Subject", aligns: ["left", "center", "right", "justify"] },
  { key: "body", label: "Body text", aligns: ["left", "center", "right", "justify"] },
  { key: "table_head", label: "Table heading", aligns: ["left", "center", "right"] },
  { key: "table", label: "Table cells", aligns: ["left", "center", "right"] },
  { key: "signature", label: "Signature name", aligns: null },
  { key: "copy_to", label: "Copy to", aligns: ["left", "center", "right"] },
];
export const DEFAULT_STYLES = {
  title: { font: "", size: 17, bold: true, align: "center" },
  subtitle: { font: "", size: 12, bold: true, align: "center" },
  to: { font: "", size: 10.5, bold: false, align: "left" },
  subject: { font: "", size: 10.5, bold: true, align: "left" },
  body: { font: "", size: 10.5, bold: false, align: "justify" },
  table_head: { font: "", size: 9.5, bold: true, align: "center" },
  table: { font: "", size: 9.5, bold: false, align: "left" },
  signature: { font: "", size: 9.5, bold: true, align: "center" },
  copy_to: { font: "", size: 9, bold: false, align: "left" },
};
const ALIGNS = ["left", "center", "right", "justify"];

// Resolved style of a block: { family, size, bold, align }.
export function blockStyle(doc, key) {
  const s = { ...DEFAULT_STYLES[key], ...((doc.styles || {})[key] || {}) };
  return { family: fontFamilyName(s.font || doc.font), size: s.size, bold: !!s.bold, align: s.align };
}

// **bold** inside To / Subject / Body / Copy-to → bold words. Returns [{ t, b }].
export function boldRuns(text) {
  const out = [];
  String(text || "").split(/(\*\*[^*]+\*\*)/g).forEach((part) => {
    if (!part) return;
    if (/^\*\*[^*]+\*\*$/.test(part)) out.push({ t: part.slice(2, -2), b: true });
    else out.push({ t: part, b: false });
  });
  return out;
}

const today = () => {
  const d = new Date(Date.now() + 330 * 60000);
  return `${String(d.getUTCDate()).padStart(2, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${d.getUTCFullYear()}`;
};

// Keys that belong to a PAGE (everything else is document-wide).
export const PAGE_KEYS = ["show_ref", "title", "subtitle", "show_to", "to", "show_subject", "subject", "show_body", "body",
  "show_table", "serial", "serial_label", "columns", "rows", "show_signature", "show_copy_to"];

export const blankPage = (over = {}) => ({
  show_ref: false, title: "", subtitle: "",
  show_to: false, to: "", show_subject: false, subject: "", show_body: true, body: "",
  show_table: false, serial: true, serial_label: "क्रम संख्या", columns: [], rows: [],
  show_signature: false, show_copy_to: false,
  ...over,
});

const baseDoc = () => ({
  ref_no: "",
  dated: today(),
  signature_img: "",
  signatory_name: "Mukesh Kumar Ahlawat",
  signatory_designation: "State Incharge",
  signature_align: "left",
  copy_to_label: "Copy to:",
  copy_to: ["Hon'ble National Convenor, Aam Aadmi Party.", "National Secretary, Aam Aadmi Party."],
  font: "noto",
  styles: {},
});
const firstPage = (over) => blankPage({ show_ref: true, show_body: false, show_signature: true, show_copy_to: true, ...over });
const emptyRows = (n, cols) => Array.from({ length: n }, () => Array.from({ length: cols }, () => ""));

export const TEMPLATES = [
  {
    key: "announcement",
    label: "Announcement (घोषणा)",
    make: () => ({ ...baseDoc(), pages: [firstPage({
      title: "घोषणा",
      subtitle: "आम आदमी पार्टी के निम्नलिखित पदाधिकारियों की घोषणा करती है",
      show_table: true,
      columns: [{ label: "नाम", width: 3 }, { label: "पद नाम", width: 2 }, { label: "विधानसभा", width: 2 }],
      rows: emptyRows(10, 3),
    })] }),
  },
  {
    key: "letter",
    label: "Letter (पत्र)",
    make: () => ({ ...baseDoc(), pages: [firstPage({
      show_to: true, to: "प्रति,\nश्रीमान ________\n________",
      show_subject: true, subject: "",
      show_body: true, body: "महोदय,\n\n",
    })] }),
  },
  {
    key: "appointment",
    label: "Appointment Letter (नियुक्ति पत्र)",
    make: () => ({ ...baseDoc(), pages: [firstPage({
      title: "नियुक्ति पत्र",
      show_to: true, to: "प्रति,\nश्री/श्रीमती ________\n________ विधानसभा",
      show_body: true,
      body: "आम आदमी पार्टी आपको ________ विधानसभा के ________ पद पर तत्काल प्रभाव से नियुक्त करती है।\n\nहमें विश्वास है कि आप पार्टी की नीतियों एवं सिद्धांतों के अनुरूप संगठन को मजबूत करने में अपना पूर्ण योगदान देंगे।\n\nशुभकामनाओं सहित,",
    })] }),
  },
  {
    key: "notice",
    label: "Notice (सूचना)",
    make: () => ({ ...baseDoc(), pages: [firstPage({
      title: "सूचना", show_body: true,
      body: "सभी पदाधिकारियों एवं कार्यकर्ताओं को सूचित किया जाता है कि ________\n\n",
    })] }),
  },
  {
    key: "blank",
    label: "Blank Letterhead",
    make: () => ({ ...baseDoc(), pages: [blankPage()] }),
  },
];

export function newDocument(templateKey = "announcement", letterhead = null) {
  const t = TEMPLATES.find((x) => x.key === templateKey) || TEMPLATES[0];
  return normalizeDocument({ template: t.key, letterhead: { ...DEFAULT_LETTERHEAD, ...(letterhead || {}) }, ...t.make() });
}

function normalizePage(src) {
  const p = blankPage();
  for (const k of PAGE_KEYS) if (src && k in src) p[k] = src[k];
  p.columns = Array.isArray(p.columns) ? p.columns.map((c) => ({ label: String(c?.label ?? ""), width: Math.max(1, Math.min(10, Number(c?.width) || 1)) })) : [];
  p.rows = Array.isArray(p.rows) ? p.rows.map((r) => p.columns.map((_, i) => String((Array.isArray(r) ? r[i] : "") ?? ""))) : [];
  for (const k of ["title", "subtitle", "to", "subject", "body", "serial_label"]) p[k] = String(p[k] ?? "");
  for (const k of ["show_ref", "show_to", "show_subject", "show_body", "show_table", "serial", "show_signature", "show_copy_to"]) p[k] = !!p[k];
  return p;
}

// Bring any stored / posted / uploaded document to the full current shape. Documents saved before pages existed (all
// content at the top level) become a one-page document, so older saves and older exported PDFs keep opening.
export function normalizeDocument(d) {
  const src = d && typeof d === "object" ? d : {};
  const base = baseDoc();
  const out = { ...base };
  for (const k of Object.keys(base)) if (k in src) out[k] = src[k];
  out.template = String(src.template || "custom").slice(0, 40);
  out.letterhead = { ...DEFAULT_LETTERHEAD, ...(src.letterhead || {}) };
  const pages = Array.isArray(src.pages) && src.pages.length ? src.pages : [src];
  out.pages = pages.slice(0, 50).map(normalizePage);
  out.copy_to = Array.isArray(out.copy_to) ? out.copy_to.map((x) => String(x ?? "")) : [];
  for (const k of ["ref_no", "dated", "signatory_name", "signatory_designation", "copy_to_label", "signature_img"]) out[k] = String(out[k] ?? "");
  out.signature_align = out.signature_align === "right" ? "right" : "left";
  out.font = FONTS.some((f) => f.key === out.font) ? out.font : "noto";
  const styles = {};
  const srcStyles = src.styles && typeof src.styles === "object" ? src.styles : {};
  for (const k of Object.keys(DEFAULT_STYLES)) {
    const s = srcStyles[k];
    if (!s || typeof s !== "object") continue;
    const v = {};
    if (typeof s.font === "string" && (s.font === "" || FONTS.some((f) => f.key === s.font))) v.font = s.font;
    if (Number.isFinite(Number(s.size))) v.size = Math.max(6, Math.min(40, Number(s.size)));
    if (typeof s.bold === "boolean") v.bold = s.bold;
    if (ALIGNS.includes(s.align)) v.align = s.align;
    if (Object.keys(v).length) styles[k] = v;
  }
  out.styles = styles;
  return out;
}

// Name shown in the saved list: first page's title / subject.
export function docHeadline(doc) {
  const p = doc?.pages?.[0] || doc || {};
  return String(p.title || "").trim() || String(p.subject || "").trim() || "";
}

// The built-in broom symbol as plain line segments in a 100×30 box — drawn by both the screen preview (SVG) and the PDF.
export function broomLines() {
  const lines = [[100, 9.5, 50, 13.5]];                   // handle
  for (let i = 0; i <= 26; i++) {                         // bristles: bound at the handle, fanning out to the left
    const t = i / 26;
    lines.push([54, 11 + t * 4, 1 + Math.abs(t - 0.5) * 6, 1 + t * 28]);
  }
  lines.push([52, 9.5, 52, 16.5], [55, 9.8, 55, 16.2]);   // binding
  return lines;
}

// Page geometry (A4 portrait in PDF points) shared by the preview (scaled) and the PDF.
export const PAGE_W = 595;
export const PAGE_H = 842;
export const SWOOSH_ORANGE = "M0,62 C180,66 380,86 520,95 L540,96 C380,92 180,82 0,77 Z";
export const SWOOSH_GREEN = "M0,80 C200,86 400,100 555,104 C400,108 200,106 0,106 Z";
export const GREY_ARC = `M${PAGE_W},0 L430,0 Q700,421 420,${PAGE_H} L${PAGE_W},${PAGE_H} Z`;
