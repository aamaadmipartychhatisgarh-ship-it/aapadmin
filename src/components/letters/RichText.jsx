"use client";

import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { useEditor, EditorContent, Extension } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TextStyle, Color, FontFamily, FontSize } from "@tiptap/extension-text-style";
import TextAlign from "@tiptap/extension-text-align";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import {
  Bold, Italic, Underline, Subscript as SubIcon, Superscript as SupIcon, List, ListOrdered, AlignLeft, AlignCenter, AlignRight,
  AlignJustify, Scissors, Copy, ClipboardPaste, AArrowUp, AArrowDown, Baseline, PaintBucket, RemoveFormatting, WrapText,
} from "lucide-react";
import { FONTS, fontFamilyName, ITALIC_FAMILY } from "@/lib/letterTemplates";
import { isRichDoc, textToDoc, docIsEmpty, LINE_HEIGHTS, PARA_SPACINGS } from "@/lib/richText";

// Rich text on the Announcement page: click any text block (To / Subject / Body) or table cell on the page to edit it in
// place; the toolbar formats exactly the selected words / paragraph / cell. Only ONE editor is live at a time (the rest
// are drawn by RichView from the same JSON, exactly as the PDF draws them), so even big tables stay fast.

// Paragraph line spacing + space before / after (stored on each paragraph).
const ParagraphFormat = Extension.create({
  name: "paragraphFormat",
  addGlobalAttributes() {
    return [{
      types: ["paragraph"],
      attributes: {
        lineHeight: { default: null, renderHTML: (a) => (a.lineHeight ? { style: `line-height: ${a.lineHeight}` } : {}) },
        spaceBefore: { default: null, renderHTML: (a) => (a.spaceBefore ? { style: `margin-top: ${a.spaceBefore}px` } : {}) },
        spaceAfter: { default: null, renderHTML: (a) => (a.spaceAfter ? { style: `margin-bottom: ${a.spaceAfter}px` } : {}) },
        // Wrap text OFF for this line: stays on one line (shrunk to fit on the page and in the PDF).
        nowrap: { default: null, renderHTML: (a) => (a.nowrap ? { style: "white-space: nowrap", "data-nowrap": "true" } : {}) },
      },
    }];
  },
  addCommands() {
    return { setParagraphFormat: (attrs) => ({ commands }) => commands.updateAttributes("paragraph", attrs) };
  },
});

const EXTENSIONS = [
  StarterKit.configure({ heading: false, codeBlock: false, blockquote: false, code: false, horizontalRule: false, strike: false, link: false }),
  TextStyle, Color, FontFamily, FontSize,
  TextAlign.configure({ types: ["paragraph"], alignments: ["left", "center", "right", "justify"] }),
  Subscript, Superscript, ParagraphFormat,
];

// Same look in edit and view mode: paragraphs without browser margins, italic in the italic family.
export const RICH_CSS = `
.lf-rich p{margin:0;overflow-wrap:anywhere}
.lf-rich p[data-nowrap],.lf-nowrap .ProseMirror p{white-space:nowrap;overflow-wrap:normal}
.lf-nowrap .ProseMirror{overflow-x:auto}
.lf-rich em{font-family:'${ITALIC_FAMILY}',sans-serif;font-style:normal}
.lf-rich sub,.lf-rich sup{font-size:65%;line-height:0}
.lf-rich ul,.lf-rich ol{margin:0;padding-left:16px}
.lf-rich ul{list-style:disc}.lf-rich ol{list-style:decimal}
.lf-rich .ProseMirror{outline:none;white-space:pre-wrap;word-break:break-word}
.lf-rich .ProseMirror p.is-empty:first-child::before{content:attr(data-placeholder);color:#9ca3af;pointer-events:none;float:left;height:0}
`;

const runCss = (marks) => {
  const s = {};
  let italic = false;
  for (const m of marks || []) {
    if (m.type === "bold") s.fontWeight = 700;
    else if (m.type === "italic") italic = true;
    else if (m.type === "underline") s.textDecoration = "underline";
    else if (m.type === "textStyle") {
      const a = m.attrs || {};
      if (a.color) s.color = a.color;
      if (a.fontFamily) s.fontFamily = `'${a.fontFamily}', sans-serif`;
      if (a.fontSize) s.fontSize = a.fontSize;
    }
  }
  if (italic) s.fontFamily = `'${ITALIC_FAMILY}', sans-serif`;
  return s;
};
function Runs({ nodes }) {
  return (nodes || []).map((n, i) => {
    if (n.type === "hardBreak") return <br key={i} />;
    const sub = (n.marks || []).some((m) => m.type === "subscript"), sup = (n.marks || []).some((m) => m.type === "superscript");
    const el = <span key={i} style={runCss(n.marks)}>{n.text}</span>;
    return sub ? <sub key={i}>{el}</sub> : sup ? <sup key={i}>{el}</sup> : el;
  });
}
// A no-wrap line in view mode: one line, zoomed down just enough to fit its box (the PDF shrinks it the same way).
function FitPara({ nowrap, style, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.zoom = "";
    if (!nowrap) return;
    const avail = el.clientWidth, need = el.scrollWidth;
    if (need > avail + 0.5 && avail > 0) el.style.zoom = String(Math.max(0.2, (avail / need) * 0.99));
  });
  return <p ref={ref} data-nowrap={nowrap ? "true" : undefined} style={nowrap ? { ...style, whiteSpace: "nowrap", overflowWrap: "normal" } : style}>{children}</p>;
}

// Static drawing of a rich doc (mirrors the PDF renderer).
export function RichView({ doc, align, lineHeight = 1.4, prefix, nowrapAll = false }) {
  const top = isRichDoc(doc) ? doc.content : textToDoc(doc).content;
  const firstPara = top.findIndex((b) => b.type === "paragraph");   // the prefix (e.g. "विषय : ") goes before it
  const blocks = (list, depth) => (list || []).map((b, i) => {
    if (b.type === "paragraph") {
      const a = b.attrs || {};
      const pre = depth === 0 && i === firstPara && prefix ? <b>{prefix}</b> : null;
      return (
        <FitPara key={i} nowrap={!!(a.nowrap || nowrapAll)} style={{ margin: 0, textAlign: a.textAlign || align, lineHeight: a.lineHeight || lineHeight, marginTop: a.spaceBefore || 0, marginBottom: a.spaceAfter || 0, minHeight: "1em" }}>
          {pre}<Runs nodes={b.content} />{!b.content?.length && !pre ? " " : null}
        </FitPara>
      );
    }
    const ordered = b.type === "orderedList", start = ordered ? (b.attrs?.start || 1) : 1;
    return (
      <div key={i} style={{ marginLeft: depth ? 12 : 4 }}>
        {(b.content || []).map((li, j) => (
          <div key={j} style={{ display: "flex" }}>
            <span style={{ width: ordered ? 18 : 12, flexShrink: 0, lineHeight, fontWeight: 400 }}>{ordered ? `${start + j}.` : depth % 2 ? "◦" : "•"}</span>
            <div style={{ flex: 1, minWidth: 0 }}>{blocks(li.content, depth + 1)}</div>
          </div>
        ))}
      </div>
    );
  });
  return <div className="lf-rich">{blocks(top, 0)}</div>;
}

function LiveEditor({ doc, onChange, onEditor, style, placeholder, testId }) {
  const changeRef = useRef(onChange);
  useEffect(() => { changeRef.current = onChange; }, [onChange]);
  const editor = useEditor({
    extensions: EXTENSIONS,
    content: isRichDoc(doc) ? doc : textToDoc(doc),
    immediatelyRender: false,
    autofocus: "end",
    onUpdate: ({ editor: ed }) => changeRef.current(ed.getJSON()),
    editorProps: { attributes: { "data-testid": testId || "", "data-placeholder": placeholder || "" } },
  });
  useEffect(() => { if (editor) onEditor(editor); return () => onEditor(null); }, [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="lf-rich" style={style}><EditorContent editor={editor} /></div>;
}

// A rich text block on the page: static until clicked, then edited in place.
export function RichField({ doc, onChange, active, onActivate, onEditor, style, align, lineHeight, prefix, placeholder, testId, emptyHint, nowrapAll = false }) {
  if (active) {
    return (
      <div style={{ ...style, lineHeight }} className={`ring-1 ring-[#164FA3]/50 rounded-sm bg-yellow-50/40 ${nowrapAll ? "lf-nowrap" : ""}`}>
        {prefix && <b style={{ float: "left", marginRight: 4 }}>{prefix}</b>}
        <style>{`.lf-rich .ProseMirror p{text-align:${align}}`}</style>
        <LiveEditor doc={doc} onChange={onChange} onEditor={onEditor} style={{ textAlign: align }} placeholder={placeholder} testId={`${testId}-editor`} />
      </div>
    );
  }
  const empty = docIsEmpty(doc);
  return (
    <div style={style} onMouseDown={(e) => { e.preventDefault(); onActivate(); }} data-testid={testId}
      className={`cursor-text rounded-sm hover:bg-yellow-50/60 ${empty && emptyHint ? "border border-dashed border-gray-300" : ""}`} title="Click to edit and format">
      {empty && emptyHint ? <span style={{ color: "#9ca3af", fontStyle: "italic", fontSize: 10 }}>{emptyHint}</span>
        : <RichView doc={doc} align={align} lineHeight={lineHeight} prefix={prefix} nowrapAll={nowrapAll} />}
    </div>
  );
}

// ---- Toolbar ---------------------------------------------------------------------------------------------------------
const SIZES = [7, 8, 9, 9.5, 10, 10.5, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36];
function Btn({ on, title, onClick, disabled, children, testId }) {
  return (
    <button type="button" title={title} aria-label={title} aria-pressed={!!on} disabled={disabled} data-testid={testId}
      onMouseDown={(e) => e.preventDefault()} onClick={onClick}
      className={`h-8 min-w-8 px-1.5 rounded-md inline-flex items-center justify-center text-gray-700 disabled:opacity-35 ${on ? "bg-[#164FA3] text-white" : "hover:bg-gray-100"}`}>
      {children}
    </button>
  );
}
const Sep = () => <span className="w-px h-6 bg-gray-200 mx-0.5" />;
const sel = "h-8 rounded-md border border-gray-200 bg-white text-xs px-1 disabled:opacity-40";

export function FormatToolbar({ editor, baseSize, cell, cellBg, onCellBg, cellNowrap, onCellNowrap, onMessage }) {
  const [, force] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    if (!editor) return undefined;
    editor.on("transaction", force); editor.on("selectionUpdate", force); editor.on("focus", force);
    return () => { editor.off("transaction", force); editor.off("selectionUpdate", force); editor.off("focus", force); };
  }, [editor]);
  const [color, setColor] = useState("#d00000");
  const [bg, setBg] = useState("#fff3c4");
  const ed = editor && !editor.isDestroyed ? editor : null;
  const c = () => ed.chain().focus();
  const ts = ed ? ed.getAttributes("textStyle") : {};
  const para = ed ? ed.getAttributes("paragraph") : {};
  const curSize = Number.parseFloat(ts.fontSize) || baseSize || 10.5;
  const stepSize = (dir) => {
    const i = SIZES.findIndex((x) => x >= curSize - 0.01);
    const next = dir > 0 ? SIZES[Math.min(SIZES.length - 1, (SIZES[i] > curSize ? i : i + 1))] : SIZES[Math.max(0, (i < 0 ? SIZES.length : i) - 1)];
    c().setFontSize(`${next}px`).run();
  };
  async function clip(kind) {
    if (!ed) return;
    ed.commands.focus();
    if (kind === "paste") {
      try {
        const text = await navigator.clipboard.readText();
        if (text) c().insertContent(text.replace(/\r\n/g, "\n").split("\n").map((t) => ({ type: "paragraph", content: t ? [{ type: "text", text: t }] : [] }))).run();
      } catch { onMessage?.("Your browser blocked the Paste button — press Ctrl+V (⌘V on Mac) instead."); }
      return;
    }
    const okCmd = document.execCommand(kind);
    if (!okCmd) onMessage?.(`Press Ctrl+${kind === "cut" ? "X" : "C"} to ${kind}.`);
  }
  const dis = !ed;
  return (
    <div className="flex flex-wrap items-center gap-0.5" data-testid="format-toolbar">
      <Btn title="Cut" onClick={() => clip("cut")} disabled={dis}><Scissors size={15} /></Btn>
      <Btn title="Copy" onClick={() => clip("copy")} disabled={dis}><Copy size={15} /></Btn>
      <Btn title="Paste" onClick={() => clip("paste")} disabled={dis}><ClipboardPaste size={15} /></Btn>
      <Sep />
      <select className={`${sel} w-[118px]`} disabled={dis} value={ts.fontFamily || ""} data-testid="fmt-font" aria-label="Font"
        onChange={(e) => (e.target.value ? c().setFontFamily(e.target.value).run() : c().unsetFontFamily().run())}>
        <option value="">Font…</option>
        {FONTS.map((f) => <option key={f.key} value={fontFamilyName(f.key)}>{f.label}</option>)}
      </select>
      <select className={`${sel} w-[62px]`} disabled={dis} value={ts.fontSize ? String(Number.parseFloat(ts.fontSize)) : ""} data-testid="fmt-size" aria-label="Font size"
        onChange={(e) => (e.target.value ? c().setFontSize(`${e.target.value}px`).run() : c().unsetFontSize().run())}>
        <option value="">Size</option>
        {SIZES.map((n) => <option key={n} value={String(n)}>{n}</option>)}
      </select>
      <Btn title="Increase font size" onClick={() => stepSize(1)} disabled={dis} testId="fmt-grow"><AArrowUp size={16} /></Btn>
      <Btn title="Decrease font size" onClick={() => stepSize(-1)} disabled={dis}><AArrowDown size={16} /></Btn>
      <Sep />
      <Btn title="Bold" on={ed?.isActive("bold")} onClick={() => c().toggleBold().run()} disabled={dis} testId="fmt-bold"><Bold size={15} /></Btn>
      <Btn title="Italic" on={ed?.isActive("italic")} onClick={() => c().toggleItalic().run()} disabled={dis} testId="fmt-italic"><Italic size={15} /></Btn>
      <Btn title="Underline" on={ed?.isActive("underline")} onClick={() => c().toggleUnderline().run()} disabled={dis} testId="fmt-underline"><Underline size={15} /></Btn>
      <Btn title="Subscript" on={ed?.isActive("subscript")} onClick={() => c().toggleSubscript().run()} disabled={dis} testId="fmt-sub"><SubIcon size={15} /></Btn>
      <Btn title="Superscript" on={ed?.isActive("superscript")} onClick={() => c().toggleSuperscript().run()} disabled={dis} testId="fmt-sup"><SupIcon size={15} /></Btn>
      <Sep />
      <span className="inline-flex items-center" title="Font colour">
        <Btn title="Font colour" onClick={() => c().setColor(color).run()} disabled={dis} testId="fmt-color">
          <span className="flex flex-col items-center leading-none"><Baseline size={14} /><span className="block w-4 h-1 rounded-sm mt-px" style={{ background: color }} /></span>
        </Btn>
        <input type="color" value={color} disabled={dis} onMouseDown={(e) => e.stopPropagation()} onChange={(e) => { setColor(e.target.value); if (ed) c().setColor(e.target.value).run(); }}
          className="w-5 h-7 p-0 border-0 bg-transparent cursor-pointer disabled:opacity-40" aria-label="Choose font colour" data-testid="fmt-color-pick" />
      </span>
      <Btn title="Clear formatting" onClick={() => c().unsetAllMarks().setParagraphFormat({ lineHeight: null, spaceBefore: null, spaceAfter: null }).unsetTextAlign().run()} disabled={dis}><RemoveFormatting size={15} /></Btn>
      <Sep />
      <Btn title="Bullets" on={ed?.isActive("bulletList")} onClick={() => c().toggleBulletList().run()} disabled={dis} testId="fmt-bullets"><List size={16} /></Btn>
      <Btn title="Numbering" on={ed?.isActive("orderedList")} onClick={() => c().toggleOrderedList().run()} disabled={dis} testId="fmt-numbers"><ListOrdered size={16} /></Btn>
      <Sep />
      {[["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight], ["justify", AlignJustify]].map(([a, Icon]) => (
        <Btn key={a} title={`Align ${a}`} on={ed?.isActive({ textAlign: a })} onClick={() => c().setTextAlign(a).run()} disabled={dis} testId={`fmt-align-${a}`}><Icon size={15} /></Btn>
      ))}
      <Sep />
      <label className="inline-flex items-center gap-1 text-[11px] text-gray-500" title="Line spacing">
        Line
        <select className={`${sel} w-[56px]`} disabled={dis} value={para.lineHeight ? String(para.lineHeight) : ""} data-testid="fmt-line"
          onChange={(e) => c().setParagraphFormat({ lineHeight: e.target.value ? Number(e.target.value) : null }).run()}>
          <option value="">Auto</option>
          {LINE_HEIGHTS.map((n) => <option key={n} value={String(n)}>{n}</option>)}
        </select>
      </label>
      <label className="inline-flex items-center gap-1 text-[11px] text-gray-500" title="Space before the paragraph (pt)">
        Before
        <select className={`${sel} w-[48px]`} disabled={dis} value={String(para.spaceBefore || 0)} data-testid="fmt-before"
          onChange={(e) => c().setParagraphFormat({ spaceBefore: Number(e.target.value) || null }).run()}>
          {PARA_SPACINGS.map((n) => <option key={n} value={String(n)}>{n}</option>)}
        </select>
      </label>
      <label className="inline-flex items-center gap-1 text-[11px] text-gray-500" title="Space after the paragraph (pt)">
        After
        <select className={`${sel} w-[48px]`} disabled={dis} value={String(para.spaceAfter || 0)} data-testid="fmt-after"
          onChange={(e) => c().setParagraphFormat({ spaceAfter: Number(e.target.value) || null }).run()}>
          {PARA_SPACINGS.map((n) => <option key={n} value={String(n)}>{n}</option>)}
        </select>
      </label>
      <Sep />
      <Btn title={para.nowrap ? "Wrap text is OFF for this line (one line, shrunk to fit) — click to wrap" : "Wrap text is ON for this line — click to keep it on one line"}
        on={!!ed && !para.nowrap} onClick={() => c().setParagraphFormat({ nowrap: para.nowrap ? null : true }).run()} disabled={dis} testId="fmt-wrap-line">
        <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold"><WrapText size={14} /> Line</span>
      </Btn>
      <Btn title={!cell ? "Wrap text for a table cell — click a cell first" : cellNowrap ? "Wrap text is OFF for this cell (one line, shrunk to fit) — click to wrap" : "Wrap text is ON for this cell — click to keep it on one line"}
        on={!!cell && !cellNowrap} onClick={() => onCellNowrap(!cellNowrap)} disabled={!cell} testId="fmt-wrap-cell">
        <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold"><WrapText size={14} /> Cell</span>
      </Btn>
      <Sep />
      <span className={`inline-flex items-center gap-0.5 ${cell ? "" : "opacity-40"}`} title={cell ? `Cell colour — row ${cell.r + 1}, column ${cell.c + 1}` : "Cell colour — click a table cell first"}>
        <Btn title="Cell colour" onClick={() => onCellBg(bg)} disabled={!cell} testId="fmt-cellbg">
          <span className="flex flex-col items-center leading-none"><PaintBucket size={14} /><span className="block w-4 h-1 rounded-sm mt-px" style={{ background: cellBg || bg }} /></span>
        </Btn>
        <input type="color" value={bg} disabled={!cell} onChange={(e) => { setBg(e.target.value); onCellBg(e.target.value); }}
          className="w-5 h-7 p-0 border-0 bg-transparent cursor-pointer" aria-label="Choose cell colour" data-testid="fmt-cellbg-pick" />
        {cell && cellBg && <button type="button" onClick={() => onCellBg(null)} className="text-[10px] text-gray-500 hover:text-gray-800 px-1" data-testid="fmt-cellbg-clear">No colour</button>}
      </span>
      {!ed && <span className="ml-1 text-[11px] text-gray-400">Click text or a table cell on the page to edit & format it</span>}
    </div>
  );
}
