// ANNOUNCEMENT / LETTERHEAD documents — shared (client + server, no DB / no Node APIs) so the on-screen editor preview and the
// exported PDF are built from exactly the same document object.
//
// A document = letterhead + document-wide settings (Ref. No., Dated, signature, copy-to, font, text styles) + one or more
// PAGES. Each page has its own content blocks (title, subtitle, To, Subject, body, table) and its own switches for the
// Ref./Dated line, signature and copy-to. Every page is printed on the letterhead. The "templates" are ready-made starting
// points; every block can be switched on/off and edited, so any other form can be built from the same editor.

import { toDoc, docToText, isRichDoc, normalizeRichDoc, textToDoc } from "@/lib/richText";

export const DEFAULT_LETTERHEAD = {
  party_name: "Aam Aadmi Party",
  address: "1, Pandit Ravi Shankar Shukla Lane, New Delhi, Delhi 110001",
  contact: "Phone : +91 9718500606, Email : info@aamaadmiparty.org",
  symbol_label: "Election Symbol : Broom",
  symbol_img: "",              // optional uploaded image (data URL); empty = the built-in broom drawing
  footer1: "Phone : +91 9718500606 | Email : contact@aamaadmiparty.org",
  footer2: "www.aamaadmiparty.org | Facebook : AamAadmiParty | Twitter : @AamAadmiParty",
  // Header design: classic (saffron + green swooshes) | centered | minimal | image (your own uploaded header) | none
  // (plain page — for printing on pre-printed letterhead paper).
  layout: "classic",
  color_a: "#FF7A00",          // saffron
  color_b: "#139A2E",          // green
  show_arc: true,              // grey arc on the right
  header_img: "",              // layout "image": full-width header picture (data URL)
  header_img_h: 0,             // its height in points at full page width
  show_footer: true,
  footer_img: "",              // optional full-width footer picture instead of the two footer lines
  footer_img_h: 0,
  // Per-line text style of the letterhead (size, bold, italic, colour, wrap) — independent of the letter itself.
  text_styles: {},
};
export const LETTERHEAD_LINES = [
  { key: "party_name", label: "Party name" }, { key: "address", label: "Address" }, { key: "contact", label: "Phone / Email line" },
  { key: "symbol_label", label: "Symbol caption" }, { key: "footer1", label: "Footer line 1" }, { key: "footer2", label: "Footer line 2" },
];
// Base size of each letterhead line for a header design (before the user's own size).
export function letterheadBase(lh, key) {
  const L = lh?.layout || "classic";
  const size = key === "party_name" ? (L === "centered" ? 24 : L === "minimal" ? 18 : 22)
    : key === "symbol_label" ? 6 : key === "address" && L === "minimal" ? 7 : 7.5;
  return { family: "LF-noto", size, bold: key === "party_name", italic: false, underline: false, color: key.startsWith("footer") ? "#333333" : key === "party_name" ? "#111111" : "#222222", align: "left", wrap: true };
}
export const HEADER_LAYOUTS = [
  { key: "classic", label: "Classic — saffron & green swoosh" },
  { key: "centered", label: "Centered — name in the middle, straight bands" },
  { key: "minimal", label: "Minimal — name with a thin line" },
  { key: "image", label: "My own header image (upload)" },
  { key: "none", label: "No header (pre-printed paper)" },
];
// Space the header and footer take on every sheet → where the page content starts / must stop.
export function headerMetrics(lh) {
  const L = lh?.layout || "classic";
  const imgH = Math.max(0, Math.min(260, Number(lh?.header_img_h) || 0));
  const top = L === "centered" ? 118 : L === "minimal" ? 96 : L === "image" ? (lh?.header_img ? imgH + 18 : 40) : L === "none" ? 40 : 122;
  const fImgH = Math.max(0, Math.min(140, Number(lh?.footer_img_h) || 0));
  const bottom = !lh?.show_footer ? 36 : lh?.footer_img ? fImgH + 16 : 66;
  return { top, bottom, imgH, fImgH };
}
export const isHexColor = (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);

// Fonts bundled in public/fonts — every one carries Hindi (Devanagari) + English and a real Bold. Same files are used by the
// screen preview (@font-face) and the PDF, so what you see is what is exported.
export const FONTS = [
  { key: "noto", label: "Noto Sans", regular: "NotoSansDevanagari_400Regular.ttf", bold: "NotoSansDevanagari_700Bold.ttf" },
  { key: "hind", label: "Hind", regular: "Hind-Regular.ttf", bold: "Hind-Bold.ttf" },
  { key: "mukta", label: "Mukta", regular: "Mukta-Regular.ttf", bold: "Mukta-Bold.ttf" },
  { key: "poppins", label: "Poppins (default)", regular: "Poppins-Regular.ttf", bold: "Poppins-Bold.ttf" },
  { key: "martel", label: "Martel (serif)", regular: "Martel-Regular.ttf", bold: "Martel-Bold.ttf" },
  { key: "laila", label: "Laila", regular: "Laila-Regular.ttf", bold: "Laila-Bold.ttf" },
  { key: "kalam", label: "Kalam (handwriting)", regular: "Kalam-Regular.ttf", bold: "Kalam-Bold.ttf" },
];
export const fontFamilyName = (key) => `LF-${FONTS.some((f) => f.key === key) ? key : "noto"}`;
// Italic text uses Poppins Italic (it has a real slant for Hindi and English; the other families have no italic).
export const ITALIC_FAMILY = "LF-italic";
export const ITALIC_FONT = { regular: "Poppins-Italic.ttf", bold: "Poppins-BoldItalic.ttf" };
export const FONT_FAMILY_KEYS = FONTS.map((f) => fontFamilyName(f.key));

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

// ---- INDIVIDUAL ELEMENT STYLES — every element (Ref. No., Dated, each page's Title and Heading, each table's heading
// and SRL numbers, each letterhead line) can carry its own override: { font, size, bold, italic, underline, color,
// align, wrap }. Missing keys fall back to the element's base style. wrap === false → the text stays on ONE line and is
// shrunk just enough to fit its space (never cut off); wrap true → it wraps onto more lines.
export function normalizeTextStyle(s) {
  if (!s || typeof s !== "object") return {};
  const o = {};
  if (typeof s.font === "string" && (s.font === "" || FONTS.some((f) => f.key === s.font))) o.font = s.font;
  if (s.size !== "" && s.size != null && Number.isFinite(Number(s.size))) o.size = Math.max(5, Math.min(72, Number(s.size)));
  for (const k of ["bold", "italic", "underline", "wrap"]) if (typeof s[k] === "boolean") o[k] = s[k];
  if (isHexColor(s.color)) o.color = s.color.toLowerCase();
  if (ALIGNS.includes(s.align)) o.align = s.align;
  return o;
}
export function resolveTextStyle(base, override) {
  const o = override || {};
  return {
    family: o.font ? fontFamilyName(o.font) : base.family,
    size: o.size ?? base.size,
    bold: o.bold ?? !!base.bold,
    italic: o.italic ?? !!base.italic,
    underline: o.underline ?? !!base.underline,
    color: o.color ?? base.color ?? null,
    align: o.align ?? base.align ?? "left",
    wrap: o.wrap ?? (base.wrap ?? true),
  };
}

// Ref. No. / Dated → which slot each goes in.
export function refSlots(doc) {
  const slots = { left: [], center: [], right: [] };
  slots[doc.ref_pos || "left"].push(["ref", doc.ref_label ?? "Ref. No.", doc.ref_no]);
  slots[doc.dated_pos || "right"].push(["dated", doc.dated_label ?? "Dated", doc.dated]);
  return slots;
}
// Base style of the Ref. No. / Dated fields (the label is always bold).
export const refBase = (body) => ({ family: body.family, size: 10.5, bold: false, align: "left", wrap: true });
export const CONTENT_W = 519;     // text width between the page margins (points)
export const TITLE_LINE_W = 96;   // a centred title's side line + gap
// Width a title's text may use inside its badge.
export const titleAvail = (align) => CONTENT_W - (align === "center" ? 2 * TITLE_LINE_W : 0) - 28;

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
export const PAGE_KEYS = ["show_ref", "title", "subtitle", "show_to", "to", "show_subject", "subject", "show_signature",
  "show_copy_to", "items", "to_doc", "subject_doc", "flow", "title_style", "subtitle_style", "layout"];

// CONTENT BLOCKS — after the heading (Ref., title, To, Subject) every page has a FLOW: text blocks and tables in any order
// and any number (table, text, table, text…). Each table is independent: columns, rows, merges, cell colours, wrap,
// heading colours.
export const TABLE_HEAD_BG = "#0B3A9A";      // blue — what letters saved before the grey default keep
// NEW LETTER DEFAULTS (Announcement page): grey Title / Table-heading backgrounds, Poppins, size 12 everywhere. Saved letters
// keep what they were saved with; every element can still be changed on its own.
export const DEFAULT_GREY = "#6b7280";
export const NEW_DOC_FONT = "poppins";
export const NEW_DOC_SIZE = 12;
const bid = () => Math.random().toString(36).slice(2, 10);
export const newTextBlock = (doc = null) => ({ id: bid(), type: "text", doc: doc || { type: "doc", content: [{ type: "paragraph" }] } });
export const newTable = (over = {}) => {
  const columns = over.columns || [{ label: "नाम", width: 3 }, { label: "पद नाम", width: 2 }, { label: "विधानसभा", width: 2 }];
  const n = over.rowsCount || 5;
  return {
    id: bid(), type: "table", serial: true, serial_label: "क्रम संख्या", columns,
    rows: Array.from({ length: n }, () => columns.map(() => "")), merges: [], cell_bg: {}, cell_nowrap: {},
    head_bg: DEFAULT_GREY, head_color: "#ffffff",
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== "rowsCount")),
  };
};

export const blankPage = (over = {}) => ({
  show_ref: false, title: "", subtitle: "",
  show_to: false, to: "", show_subject: false, subject: "",
  flow: [newTextBlock()],
  show_signature: false, show_copy_to: false,
  items: [],                    // photos / shapes placed anywhere on the page
  ...over,
});

export const MAX_SIGNATURES = 5;
export const newSignature = (over = {}) => ({ id: Math.random().toString(36).slice(2, 10), img: "", name: "", designation: "", align: "center", width: 0, dx: 0, dy: 0, ...over });
// area = what shows (on the page AND in the PDF / print) where a signature has no image yet:
// "box" a light bordered box to sign in by hand, "line" a signature line, "none" just space.
// img_pos = where an uploaded signature image goes when the area is a Box:
//   "covered"  the signature sits exactly in the CENTRE of the grey box and the box covers it — only about 5% of it shows at
//              each side (90% hidden). It never moves. `reveal` (Show signature) lifts the cover; off = covered (default).
//   "fill"     the image in place of the box (the older look).
// ("overlap", a short-lived earlier option, now reads as "covered".)
export const DEFAULT_SIG_LAYOUT = { arrange: "left", gap: 24, margin_top: 40, img_h: 42, area: "box", box_color: "#e5e7eb", img_pos: "covered", reveal: false };
export const SIG_IMG_POS = [{ key: "covered", label: "Covered by box (centre)" }, { key: "fill", label: "In place of box" }];
// Geometry of a "covered" signature (pt): box W wide; the image is W / 0.9 wide (≈5% sticks out at each side), centred,
// its height from its own aspect ratio (ar = width / height); the box is tall enough to cover it fully top to bottom.
export const SIG_COVER_W = 120;
export function coveredSigGeometry(L, ar) {
  const W = SIG_COVER_W, r = Number(ar) > 0.3 ? Number(ar) : 2.5;
  const imgW = W / 0.9, imgH = imgW / r;
  const boxH = Math.min(140, Math.max(Number(L?.img_h) || 42, imgH + 4));
  return { W, boxH, imgW, imgH: Math.min(imgH, boxH), left: -(imgW - W) / 2, top: (boxH - Math.min(imgH, boxH)) / 2 };
}
export const SIG_AREAS = [{ key: "box", label: "Box" }, { key: "line", label: "Line" }, { key: "none", label: "None" }];
const baseDoc = () => ({
  ref_no: "",
  dated: today(),
  // Up to 5 signatures, side by side on one line (each: image, name, designation, its own alignment / width / nudge).
  signatures: [newSignature({ name: "Mukesh Kumar Ahlawat", designation: "State Incharge" })],
  sig_layout: { ...DEFAULT_SIG_LAYOUT },
  // legacy single-signature fields (older saves) — migrated into `signatures` by normalizeDocument
  signature_img: "",
  signatory_name: "",
  signatory_designation: "",
  signature_align: "left",
  copy_to_label: "Copy to:",
  copy_to: ["Hon'ble National Convenor, Aam Aadmi Party.", "National Secretary, Aam Aadmi Party."],
  font: NEW_DOC_FONT,
  styles: Object.fromEntries(STYLE_BLOCKS.map((b) => [b.key, { size: NEW_DOC_SIZE }])),
  ref_label: "Ref. No.", dated_label: "Dated",
  ref_pos: "left", dated_pos: "right",          // left | center | right on the Ref./Dated line
  ref_style: { size: NEW_DOC_SIZE }, dated_style: { size: NEW_DOC_SIZE },   // individual text style (size, bold, colour, wrap…)
  title_bg: DEFAULT_GREY,      // Title heading (badge) background
  title_color: "#ffffff",      // and its text colour
  theme_color: "",             // Theme colour (v0.1.749): "" = none → the प्रतिलिपि (Copy to) heading has no fill
});
const firstPage = (over) => blankPage({ show_ref: true, show_signature: true, show_copy_to: true, ...over });

export const TEMPLATES = [
  {
    key: "announcement",
    label: "Announcement (घोषणा)",
    make: () => ({ ...baseDoc(), pages: [firstPage({
      title: "घोषणा",
      subtitle: "आम आदमी पार्टी के निम्नलिखित पदाधिकारियों की घोषणा करती है",
      flow: [newTable({ rowsCount: 10 })],
    })] }),
  },
  {
    key: "letter",
    label: "Letter (पत्र)",
    make: () => ({ ...baseDoc(), pages: [firstPage({
      show_to: true, to: "प्रति,\nश्रीमान ________\n________",
      show_subject: true, subject: "",
      flow: [newTextBlock(textToDoc("महोदय,\n\n"))],
    })] }),
  },
  {
    key: "appointment",
    label: "Appointment Letter (नियुक्ति पत्र)",
    make: () => ({ ...baseDoc(), pages: [firstPage({
      title: "नियुक्ति पत्र",
      show_to: true, to: "प्रति,\nश्री/श्रीमती ________\n________ विधानसभा",
      flow: [newTextBlock(textToDoc("आम आदमी पार्टी आपको ________ विधानसभा के ________ पद पर तत्काल प्रभाव से नियुक्त करती है।\n\nहमें विश्वास है कि आप पार्टी की नीतियों एवं सिद्धांतों के अनुरूप संगठन को मजबूत करने में अपना पूर्ण योगदान देंगे।\n\nशुभकामनाओं सहित,"))],
    })] }),
  },
  {
    key: "notice",
    label: "Notice (सूचना)",
    make: () => ({ ...baseDoc(), pages: [firstPage({
      title: "सूचना",
      flow: [newTextBlock(textToDoc("सभी पदाधिकारियों एवं कार्यकर्ताओं को सूचित किया जाता है कि ________\n\n"))],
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
  return normalizeDocument({ template: t.key, letterhead: normalizeLetterhead(letterhead), ...t.make() });
}

const cellMap = (obj, nRows, nCols, ok) => {
  const out = {};
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      const m = /^(\d+):(\d+)$/.exec(k);
      if (m && Number(m[1]) < nRows && Number(m[2]) < nCols && ok(v)) out[k] = v === true ? true : String(v).toLowerCase();
    }
  }
  return out;
};
// ---- CONTACT PHOTOS in letter tables (v0.1.748). A row's person can be linked, by phone number, to a contact of the Contact
// page; only the link is saved on the table (row_photos: { [row]: { contact_id, name, phone } }) — never a copy of the photo.
// The photo itself is always read live from that contact (editor and PDF), so Contact Page stays the single source of truth.
// `name` = the Name cell's text when the photo was fetched: a link is shown only on the row whose Name still matches it (so a
// row moved / pasted / removed never shows someone else's photo; a moved row finds its photo again by its unique name).
export const NAME_COLUMN_RE = /\bname\b|\bnaam\b|नाम/i;
export function nameColumnIndex(t) {
  const cols = t?.columns || [];
  const i = cols.findIndex((c) => NAME_COLUMN_RE.test(String(c?.label || "")));
  return i >= 0 ? i : (cols.length ? 0 : -1);
}
const cellPlain = (v) => (isRichDoc(v) ? docToText(v) : String(v ?? ""));
export const personKey = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
export function rowNameText(t, ri) {
  const nc = nameColumnIndex(t);
  return nc < 0 ? "" : cellPlain(t?.rows?.[ri]?.[nc]).replace(/\s+/g, " ").trim();
}
// The photo link of row ri ({ contact_id, name, phone }) or null.
export function rowPhotoFor(t, ri) {
  const map = t?.row_photos || {};
  const name = personKey(rowNameText(t, ri));
  if (!name) return null;
  const own = map[ri];
  if (own && personKey(own.name) === name) return own;
  const same = Object.values(map).filter((x) => personKey(x.name) === name);
  return same.length && same.every((x) => x.contact_id === same[0].contact_id) ? same[0] : null;
}
function normalizeRowPhotos(v) {
  const out = {};
  if (!v || typeof v !== "object") return out;
  for (const [k, x] of Object.entries(v).slice(0, 300)) {
    const id = Number(x?.contact_id);
    if (!/^\d+$/.test(k) || Number(k) >= 300 || !Number.isInteger(id) || id <= 0) continue;
    out[k] = { contact_id: id, name: String(x?.name ?? "").slice(0, 255), phone: String(x?.phone ?? "").replace(/\D/g, "").slice(0, 15) };
  }
  return out;
}

// ALTERNATE ROW SHADING (v0.1.749) of every letter table: 1st row white, 2nd very light grey, 3rd white… (editor and PDF).
// A cell's own background colour (cell_bg) still wins over the shading.
export const ROW_SHADE = "#f3f3f3";
export const rowShade = (ri) => (ri % 2 === 1 ? ROW_SHADE : "#ffffff");
// Readable text colour on a filled heading: white on dark fills, near-black on light ones.
export function textOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!m) return "#111111";
  const n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 160 ? "#111111" : "#ffffff";
}

// Srl. No. column width (v0.1.752), chosen per letter (the editor applies it to every table):
//   "fit" (default) — only the space the column really needs: the widest serial number or the longest word of the heading
//                      (the heading wraps word by word, "क्रम / संख्या"), whichever is wider, at their normal sizes;
//   1 — the standard width (flex 0.9, as before);   2 — exactly double the standard printed width.
// The other columns share the rest of the table width automatically. The editor and the PDF use the same maths.
export const SERIAL_WIDTHS = ["fit", 1, 2];
export const SERIAL_PAD = 2;            // side padding of the serial cells (pt)
export const TABLE_W = CONTENT_W - 16;  // printed table width (pt), editor and PDF
export const normSerialW = (v) => (v === "fit" || v == null || v === "" ? "fit" : Number(v) === 2 ? 2 : 1);
export const longestWord = (text) => String(text || "").split(/\s+/).reduce((a, w) => (w.length > a.length ? w : a), "");
const otherFlex = (t) => (t?.columns || []).reduce((a, c) => a + (Number(c?.width) || 1), 0);
// flex of the serial column. needW(t) = the printed width (pt) the heading and numbers need, measured by the caller (canvas /
// PDF fonts). v0.1.753: EVERY setting is at least that wide — the heading and the numbers are never shrunk, cut or hidden:
//   fit → exactly the need;  1x / 2x → the standard / double width, or the need when that is wider.
const flexFor = (W, S) => (W * S) / (TABLE_W - W);   // share x/(x+S) = W / TABLE_W
export function serialFlex(t, needW) {
  const w = normSerialW(t?.serial_w);
  const S = otherFlex(t);
  if (S <= 0) return 0.9;   // no other columns: the serial column is the whole table anyway
  const need = Math.min(TABLE_W * 0.6, Math.max(8, needW ? needW(t) : 24));
  const base = w === 1 ? (0.9 * TABLE_W) / (0.9 + S) : w === 2 ? (2 * 0.9 * TABLE_W) / (0.9 + S) : 0;   // printed pt
  return flexFor(Math.max(need, Math.min(base, TABLE_W * 0.6)), S);
}
// The heading's pieces that must each fit on a line: every word when the heading wraps, the WHOLE heading when wrap is off.
export const serialHeadPieces = (label, wrap) => {
  const txt = String(label || "").replace(/\s+/g, " ").trim();
  if (!txt) return [];
  return wrap ? txt.split(" ") : [txt];
};
// Text widths the column must hold (pt): every serial number and the heading pieces, plus padding, border and a safety margin.
export function serialNeed(t, measure, headRs, srlRs) {
  const n = Math.max(1, (t?.rows || []).length);
  let w = 0;
  for (let i = 1; i <= n; i += 1) {
    const sz = t?.serial_sizes?.[i - 1] ?? srlRs.size;
    w = Math.max(w, measure(String(i), { ...srlRs, size: sz }));
  }
  for (const piece of serialHeadPieces(t?.serial_label, headRs.wrap !== false)) w = Math.max(w, measure(piece, headRs));
  return w + 2 * SERIAL_PAD + 0.8 + 3;   // + border and a 3 pt safety margin, so nothing ever touches the lines
}

export function normalizeTable(t) {
  const columns = Array.isArray(t?.columns) ? t.columns.slice(0, 20).map((c) => ({ label: String(c?.label ?? ""), width: Math.max(1, Math.min(10, Number(c?.width) || 1)) })) : [];
  const rows = (Array.isArray(t?.rows) ? t.rows.slice(0, 300) : []).map((r) => columns.map((_, i) => {
    const v = Array.isArray(r) ? r[i] : "";
    return isRichDoc(v) ? normalizeRichDoc(v, FONT_FAMILY_KEYS) : String(v ?? "");   // plain text, or a rich doc once formatted
  }));
  return {
    id: String(t?.id || bid()).slice(0, 20), type: "table",
    serial: t?.serial !== false, serial_label: String(t?.serial_label ?? "क्रम संख्या"),
    serial_w: normSerialW(t?.serial_w),
    columns, rows,
    merges: normalizeMerges(t?.merges, rows.length, columns.length),
    cell_bg: cellMap(t?.cell_bg, rows.length, columns.length, isHexColor),
    cell_nowrap: cellMap(t?.cell_nowrap, rows.length, columns.length, (v) => v === true),
    head_bg: isHexColor(t?.head_bg) ? t.head_bg.toLowerCase() : TABLE_HEAD_BG.toLowerCase(),
    head_color: isHexColor(t?.head_color) ? t.head_color.toLowerCase() : "#ffffff",
    head_style: normalizeTextStyle(t?.head_style),        // this table's heading text style (size, bold, align, wrap…)
    serial_style: normalizeTextStyle(t?.serial_style),    // all SRL numbers of this table
    serial_sizes: Object.fromEntries(Object.entries(t?.serial_sizes && typeof t.serial_sizes === "object" ? t.serial_sizes : {})
      .filter(([k, v]) => /^\d+$/.test(k) && Number(k) < rows.length && Number.isFinite(Number(v)))
      .map(([k, v]) => [k, Math.max(5, Math.min(48, Number(v)))])),   // one SRL number's own size: { row: size }
    row_photos: normalizeRowPhotos(t?.row_photos),
    // People pasted from Announcement Pending (their RfA review ids). Marking the letter Final removes them from Pending.
    pending_refs: (Array.isArray(t?.pending_refs) ? t.pending_refs.slice(0, 300) : [])
      .map((x) => ({ id: Number(x?.id) || 0, name: String(x?.name ?? "").slice(0, 255), ...(x?.name_hi ? { name_hi: String(x.name_hi).slice(0, 255) } : {}) })).filter((x) => x.id > 0),
  };
}
function normalizeBlock(b) {
  if (b?.type === "table") return normalizeTable(b);
  if (b?.type === "text") return { id: String(b.id || bid()).slice(0, 20), type: "text", doc: toDoc(b.doc, FONT_FAMILY_KEYS) };
  return null;
}

// ---- SINGLE-PAGE LAYOUT — every page of the letter is one fixed A4 sheet (595 × 842 pt) in the editor, in print and in the PDF.
//   mode "fit"    (default): the whole content is shrunk evenly (never cut, never moved to a second sheet) just enough to fit;
//   mode "manual": the content is drawn at a chosen size (scale %) — the editor warns if it runs past the page;
//   mode "flow"  : the old behaviour — content longer than a sheet continues on the next sheet.
// margin_x = left/right page margin, space_top / space_bottom = extra space below the letterhead / above the footer,
// gap = spacing between the sections (%). measured_h = the content's natural height (points at 100%), measured by the editor —
// the PDF uses it to apply exactly the same scale as the screen.
export const LAYOUT_MODES = [
  { key: "fit", label: "Fit to one page" }, { key: "manual", label: "Fixed size" }, { key: "flow", label: "Continue on next sheet" },
];
export const DEFAULT_LAYOUT = { mode: "fit", scale: 100, margin_x: 38, space_top: 0, space_bottom: 0, gap: 100, measured_h: null };
const clampN = (v, lo, hi, d) => { const n = Number(v); return v !== null && v !== "" && Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
export function normalizePageLayout(l) {
  const o = l && typeof l === "object" ? l : {};
  return {
    mode: LAYOUT_MODES.some((m) => m.key === o.mode) ? o.mode : "fit",
    scale: clampN(o.scale, 40, 100, 100),
    margin_x: clampN(o.margin_x, 16, 70, 38),
    space_top: clampN(o.space_top, 0, 120, 0),
    space_bottom: clampN(o.space_bottom, 0, 120, 0),
    gap: clampN(o.gap, 40, 200, 100),
    measured_h: Number.isFinite(Number(o.measured_h)) && Number(o.measured_h) > 0 ? Math.round(Number(o.measured_h) * 10) / 10 : null,
  };
}
// Where and how big the content is drawn on the A4 sheet (shared by the editor and the PDF so both are identical).
// hm = headerMetrics(letterhead). k = scale (1 = 100%); content is laid out CONTENT_W wide and scaled by k, centred between the margins.
export const FIT_SAFETY = 0.985;
export function pageFit(layout, hm) {
  const L = normalizePageLayout(layout);
  const wOut = 595 - 2 * L.margin_x;
  const k0 = wOut / CONTENT_W;
  const top = hm.top + L.space_top;
  const availH = 842 - hm.top - hm.bottom - L.space_top - L.space_bottom;
  let k = k0;
  if (L.mode === "manual") k = k0 * (L.scale / 100);
  else if (L.mode === "fit" && L.measured_h) k = Math.min(k0, (availH / L.measured_h) * FIT_SAFETY);
  const usedH = L.measured_h ? L.measured_h * k : null;
  return {
    mode: L.mode, k, k0, top, availH, left: L.margin_x + (wOut - CONTENT_W * k) / 2,
    gap: L.gap / 100, overflow: usedH != null ? Math.max(0, usedH - availH) : 0, measured: !!L.measured_h,
  };
}

function normalizePage(src) {
  const p = blankPage();
  for (const k of PAGE_KEYS) if (src && k in src) p[k] = src[k];
  for (const k of ["title", "subtitle", "to", "subject"]) p[k] = String(p[k] ?? "");
  for (const k of ["show_ref", "show_to", "show_subject", "show_signature", "show_copy_to"]) p[k] = !!p[k];
  // Rich text (To / Subject): stored as rich docs; plain text from older saves is converted. The plain strings are kept in
  // step (used for the saved-list title and search).
  for (const k of ["to", "subject"]) {
    const d = src && isRichDoc(src[`${k}_doc`]) ? normalizeRichDoc(src[`${k}_doc`], FONT_FAMILY_KEYS) : toDoc(p[k], FONT_FAMILY_KEYS);
    p[`${k}_doc`] = d;
    p[k] = docToText(d);
  }
  // Content blocks. Documents from before multiple tables had ONE body text and ONE table (body above the table).
  if (Array.isArray(src?.flow)) {
    p.flow = src.flow.slice(0, 40).map(normalizeBlock).filter(Boolean);
  } else {
    const flow = [];
    const hadBody = src?.show_body !== undefined ? !!src.show_body : true;
    if (hadBody) flow.push(newTextBlock(src && isRichDoc(src.body_doc) ? normalizeRichDoc(src.body_doc, FONT_FAMILY_KEYS) : textToDoc(src?.body ?? "")));
    if (src?.show_table && Array.isArray(src.columns) && src.columns.length) {
      flow.push(normalizeTable({ serial: src.serial, serial_label: src.serial_label, columns: src.columns, rows: src.rows, merges: src.merges, cell_bg: src.cell_bg, cell_nowrap: src.cell_nowrap }));
    }
    p.flow = flow;
  }
  p.items = Array.isArray(p.items) ? p.items.slice(0, 60).map(normalizeItem).filter(Boolean) : [];
  p.layout = normalizePageLayout(src?.layout);
  p.title_style = normalizeTextStyle(src?.title_style);       // this page's Title — independent of other pages
  p.subtitle_style = normalizeTextStyle(src?.subtitle_style); // this page's Heading line under the title
  return p;
}

// Merged table cells: { r: row, c: first column, n: how many columns } — horizontal merges, no overlaps.
export function normalizeMerges(list, nRows, nCols) {
  const out = [];
  const taken = new Set();
  for (const m of Array.isArray(list) ? list : []) {
    const r = Math.trunc(Number(m?.r)), c = Math.trunc(Number(m?.c));
    let n = Math.trunc(Number(m?.n));
    if (!(r >= 0 && r < nRows && c >= 0 && c < nCols && n >= 2)) continue;
    n = Math.min(n, nCols - c);
    if (n < 2) continue;
    let clash = false;
    for (let k = c; k < c + n; k++) if (taken.has(`${r}:${k}`)) clash = true;
    if (clash) continue;
    for (let k = c; k < c + n; k++) taken.add(`${r}:${k}`);
    out.push({ r, c, n });
  }
  return out.sort((a, b) => a.r - b.r || a.c - b.c);
}
// For one row: [{ c, n }] cells to draw (merged cells span n columns, the rest n = 1).
export function rowCells(merges, r, nCols) {
  const cells = [];
  for (let c = 0; c < nCols;) {
    const m = merges.find((x) => x.r === r && x.c === c);
    const n = m ? m.n : 1;
    cells.push({ c, n });
    c += n;
  }
  return cells;
}

// Photos & shapes on a page — positioned in page points (A4 = 595 × 842).
export const ITEM_TYPES = [
  { key: "image", label: "Photo / image" },
  { key: "rect", label: "Rectangle / box" },
  { key: "ellipse", label: "Circle / oval" },
  { key: "line", label: "Line" },
];
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const col = (v, d) => (v === "transparent" || isHexColor(v) ? v : d);
export function normalizeItem(it) {
  if (!it || typeof it !== "object" || !ITEM_TYPES.some((t) => t.key === it.type)) return null;
  if (it.type === "image" && !/^data:image\/(png|jpe?g);base64,/i.test(String(it.src || ""))) return null;
  return {
    id: String(it.id || Math.random().toString(36).slice(2, 10)).slice(0, 20),
    type: it.type,
    x: num(it.x, 60, -200, 795), y: num(it.y, 200, -200, 1042),
    w: num(it.w, 120, 4, 800), h: num(it.h, it.type === "line" ? 4 : 80, 2, 1100),
    src: it.type === "image" ? String(it.src) : "",
    fit: it.fit === "cover" ? "cover" : "contain",
    fill: col(it.fill, it.type === "rect" || it.type === "ellipse" ? "transparent" : "transparent"),
    stroke: col(it.stroke, "#0B3A9A"),
    sw: num(it.sw, it.type === "image" ? 0 : 1.5, 0, 12),
    radius: num(it.radius, 0, 0, 200),
    opacity: num(it.opacity, 1, 0.05, 1),
    text: it.type === "rect" || it.type === "ellipse" ? String(it.text || "") : "",
    color: col(it.color, "#111111"),
    size: num(it.size, 11, 6, 48),
    bold: !!it.bold,
    align: ["left", "center", "right"].includes(it.align) ? it.align : "center",
  };
}

// Bring any stored / posted / uploaded document to the full current shape. Documents saved before pages existed (all
// content at the top level) become a one-page document, so older saves and older exported PDFs keep opening.
export function normalizeDocument(d) {
  const src = d && typeof d === "object" ? d : {};
  const base = baseDoc();
  const out = { ...base };
  for (const k of Object.keys(base)) if (k in src) out[k] = src[k];
  out.template = String(src.template || "custom").slice(0, 40);
  out.letterhead = normalizeLetterhead(src.letterhead);
  const pages = Array.isArray(src.pages) && src.pages.length ? src.pages : [src];
  out.pages = pages.slice(0, 50).map(normalizePage);
  out.copy_to = Array.isArray(out.copy_to) ? out.copy_to.map((x) => String(x ?? "")) : [];
  for (const k of ["ref_no", "dated", "signatory_name", "signatory_designation", "copy_to_label", "signature_img"]) out[k] = String(out[k] ?? "");
  out.signature_align = out.signature_align === "right" ? "right" : "left";
  // Signatures (max 5). Older documents had ONE signature in signature_img / signatory_name / signatory_designation.
  let sigs = Array.isArray(src.signatures) ? src.signatures : null;
  if (!sigs) sigs = [newSignature({ img: out.signature_img, name: out.signatory_name || (src.signatory_name === undefined ? "Mukesh Kumar Ahlawat" : ""), designation: out.signatory_designation || (src.signatory_designation === undefined ? "State Incharge" : ""), align: "center" })];
  out.signatures = sigs.slice(0, MAX_SIGNATURES).map((g) => ({
    id: String(g?.id || Math.random().toString(36).slice(2, 10)).slice(0, 20),
    img: /^data:image\/(png|jpe?g);base64,/i.test(String(g?.img || "")) ? String(g.img) : "",
    name: String(g?.name ?? "").slice(0, 200),
    designation: String(g?.designation ?? "").slice(0, 200),
    align: ["left", "center", "right"].includes(g?.align) ? g.align : "center",
    width: Math.max(0, Math.min(500, Number(g?.width) || 0)),
    dx: Math.max(-200, Math.min(200, Number(g?.dx) || 0)),
    dy: Math.max(-200, Math.min(200, Number(g?.dy) || 0)),
    clean: g?.clean === true,            // background already made transparent (see the editor's cleanSignature)
    ar: Number(g?.ar) > 0.3 && Number(g?.ar) < 30 ? Math.round(Number(g.ar) * 1000) / 1000 : 0,   // image width / height (0 = not measured)
  }));
  const sl = src.sig_layout && typeof src.sig_layout === "object" ? src.sig_layout : (Array.isArray(src.signatures) ? {} : { arrange: out.signature_align });
  out.sig_layout = {
    arrange: ["spread", "left", "center", "right"].includes(sl.arrange) ? sl.arrange : DEFAULT_SIG_LAYOUT.arrange,
    gap: Math.max(0, Math.min(200, Number(sl.gap ?? DEFAULT_SIG_LAYOUT.gap) || 0)),
    margin_top: Math.max(0, Math.min(300, Number(sl.margin_top ?? DEFAULT_SIG_LAYOUT.margin_top) || 0)),
    img_h: Math.max(20, Math.min(120, Number(sl.img_h ?? DEFAULT_SIG_LAYOUT.img_h) || DEFAULT_SIG_LAYOUT.img_h)),
    area: ["box", "line", "none"].includes(sl.area) ? sl.area : DEFAULT_SIG_LAYOUT.area,
    box_color: isHexColor(sl.box_color) ? sl.box_color.toLowerCase() : DEFAULT_SIG_LAYOUT.box_color,   // fill of the signature box
    // Letters saved before this option keep their look (image in place of the box); new letters start with "overlap".
    img_pos: sl.img_pos === "covered" || sl.img_pos === "overlap" ? "covered" : sl.img_pos === "fill" ? "fill" : "fill",
    reveal: sl.reveal === true,          // Show signature (cover lifted); default covered
  };
  out.signature_img = ""; out.signatory_name = ""; out.signatory_designation = "";
  out.font = FONTS.some((f) => f.key === out.font) ? out.font : "noto";
  out.title_bg = isHexColor(out.title_bg) ? out.title_bg.toLowerCase() : TABLE_HEAD_BG.toLowerCase();
  out.title_color = isHexColor(out.title_color) ? out.title_color.toLowerCase() : "#ffffff";
  out.theme_color = isHexColor(src.theme_color) ? String(src.theme_color).toLowerCase() : "";
  out.ref_label = String(src.ref_label ?? "Ref. No.").slice(0, 60);
  out.dated_label = String(src.dated_label ?? "Dated").slice(0, 60);
  out.ref_pos = ["left", "center", "right"].includes(src.ref_pos) ? src.ref_pos : "left";
  out.dated_pos = ["left", "center", "right"].includes(src.dated_pos) ? src.dated_pos : "right";
  out.ref_style = normalizeTextStyle(src.ref_style);
  out.dated_style = normalizeTextStyle(src.dated_style);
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

export function normalizeLetterhead(lh) {
  const o = { ...DEFAULT_LETTERHEAD, ...(lh && typeof lh === "object" ? lh : {}) };
  for (const k of ["party_name", "address", "contact", "symbol_label", "footer1", "footer2", "symbol_img", "header_img", "footer_img"]) o[k] = String(o[k] ?? "");
  if (!HEADER_LAYOUTS.some((x) => x.key === o.layout)) o.layout = "classic";
  o.color_a = isHexColor(o.color_a) ? o.color_a : DEFAULT_LETTERHEAD.color_a;
  o.color_b = isHexColor(o.color_b) ? o.color_b : DEFAULT_LETTERHEAD.color_b;
  o.show_arc = o.show_arc !== false;
  o.show_footer = o.show_footer !== false;
  o.header_img_h = Math.max(0, Math.min(260, Number(o.header_img_h) || 0));
  o.footer_img_h = Math.max(0, Math.min(140, Number(o.footer_img_h) || 0));
  const ts = lh?.text_styles && typeof lh.text_styles === "object" ? lh.text_styles : {};
  o.text_styles = Object.fromEntries(LETTERHEAD_LINES.map(({ key }) => [key, normalizeTextStyle(ts[key])]).filter(([, v]) => Object.keys(v).length));
  return o;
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
