// ANNOUNCEMENT / LETTERHEAD documents — shared (client + server, no DB / no Node APIs) so the on-screen editor preview and the
// exported PDF are built from exactly the same document object.
//
// A document is ONE generic shape; the "templates" are just ready-made starting points for it (Announcement table,
// plain Letter, Appointment Letter, Notice, Blank letterhead). Every block can be switched on/off and every text edited,
// so any other form can be built from the same editor.

export const DEFAULT_LETTERHEAD = {
  party_name: "Aam Aadmi Party",
  address: "1, Pandit Ravi Shankar Shukla Lane, New Delhi, Delhi 110001",
  contact: "Phone : +91 9718500606, Email : info@aamaadmiparty.org",
  symbol_label: "Election Symbol : Broom",
  symbol_img: "",              // optional uploaded image (data URL); empty = the built-in broom drawing
  footer1: "Phone : +91 9718500606 | Email : contact@aamaadmiparty.org",
  footer2: "www.aamaadmiparty.org | Facebook : AamAadmiParty | Twitter : @AamAadmiParty",
};

const today = () => {
  const d = new Date(Date.now() + 330 * 60000);
  return `${String(d.getUTCDate()).padStart(2, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${d.getUTCFullYear()}`;
};

const base = () => ({
  ref_no: "",
  dated: today(),
  show_ref: true,
  title: "",
  subtitle: "",
  show_to: false,
  to: "",
  show_subject: false,
  subject: "",
  show_body: false,
  body: "",
  show_table: false,
  serial: true,                // first column = auto serial number (क्रम संख्या)
  serial_label: "क्रम संख्या",
  columns: [],                 // [{ label, width }] width = relative share
  rows: [],                    // [[cell, …]] one entry per (non-serial) column
  show_signature: true,
  signature_img: "",           // data URL
  signatory_name: "Mukesh Kumar Ahlawat",
  signatory_designation: "State Incharge",
  signature_align: "left",     // left | right
  show_copy_to: true,
  copy_to_label: "Copy to:",
  copy_to: ["Hon'ble National Convenor, Aam Aadmi Party.", "National Secretary, Aam Aadmi Party."],
});

const emptyRows = (n, cols) => Array.from({ length: n }, () => Array.from({ length: cols }, () => ""));

export const TEMPLATES = [
  {
    key: "announcement",
    label: "Announcement (घोषणा)",
    make: () => ({
      ...base(),
      title: "घोषणा",
      subtitle: "आम आदमी पार्टी के निम्नलिखित पदाधिकारियों की घोषणा करती है",
      show_table: true,
      columns: [{ label: "नाम", width: 3 }, { label: "पद नाम", width: 2 }, { label: "विधानसभा", width: 2 }],
      rows: emptyRows(10, 3),
    }),
  },
  {
    key: "letter",
    label: "Letter (पत्र)",
    make: () => ({
      ...base(),
      show_to: true,
      to: "प्रति,\nश्रीमान ________\n________",
      show_subject: true,
      subject: "",
      show_body: true,
      body: "महोदय,\n\n",
    }),
  },
  {
    key: "appointment",
    label: "Appointment Letter (नियुक्ति पत्र)",
    make: () => ({
      ...base(),
      title: "नियुक्ति पत्र",
      show_to: true,
      to: "प्रति,\nश्री/श्रीमती ________\n________ विधानसभा",
      show_body: true,
      body: "आम आदमी पार्टी आपको ________ विधानसभा के ________ पद पर तत्काल प्रभाव से नियुक्त करती है।\n\nहमें विश्वास है कि आप पार्टी की नीतियों एवं सिद्धांतों के अनुरूप संगठन को मजबूत करने में अपना पूर्ण योगदान देंगे।\n\nशुभकामनाओं सहित,",
    }),
  },
  {
    key: "notice",
    label: "Notice (सूचना)",
    make: () => ({
      ...base(),
      title: "सूचना",
      show_body: true,
      body: "सभी पदाधिकारियों एवं कार्यकर्ताओं को सूचित किया जाता है कि ________\n\n",
    }),
  },
  {
    key: "blank",
    label: "Blank Letterhead",
    make: () => ({ ...base(), show_ref: false, show_signature: false, show_copy_to: false, show_body: true, body: "" }),
  },
];

export function newDocument(templateKey = "announcement", letterhead = null) {
  const t = TEMPLATES.find((x) => x.key === templateKey) || TEMPLATES[0];
  return { template: t.key, letterhead: { ...DEFAULT_LETTERHEAD, ...(letterhead || {}) }, ...t.make() };
}

// Bring any stored / posted document to the full current shape (older saves keep working when fields are added).
export function normalizeDocument(d) {
  const src = d && typeof d === "object" ? d : {};
  const out = { ...base(), ...src, letterhead: { ...DEFAULT_LETTERHEAD, ...(src.letterhead || {}) } };
  out.columns = Array.isArray(out.columns) ? out.columns.map((c) => ({ label: String(c?.label ?? ""), width: Math.max(1, Math.min(10, Number(c?.width) || 1)) })) : [];
  out.rows = Array.isArray(out.rows) ? out.rows.map((r) => out.columns.map((_, i) => String((Array.isArray(r) ? r[i] : "") ?? ""))) : [];
  out.copy_to = Array.isArray(out.copy_to) ? out.copy_to.map((x) => String(x ?? "")) : [];
  for (const k of ["ref_no", "dated", "title", "subtitle", "to", "subject", "body", "signatory_name", "signatory_designation", "serial_label", "copy_to_label"]) out[k] = String(out[k] ?? "");
  return out;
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
