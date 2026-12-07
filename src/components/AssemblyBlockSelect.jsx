"use client";

import { useEffect, useState } from "react";

// Block dropdown that follows the chosen Assembly: lists ONLY that Assembly's Blocks (Master Data → Assembly-wise Blocks,
// /api/assemblies/{id}/blocks) and re-reads them when the Assembly changes. A block name saved earlier that is not in the
// master list stays selectable (marked), so opening a form never loses it. value / onChange use the block NAME (ward_name).
export default function AssemblyBlockSelect({ assemblyId, value, onChange, className = "", testId, hintClassName = "", optionClassName }) {
  const [blocks, setBlocks] = useState([]);   // null = loading
  useEffect(() => {
    if (!assemblyId) { setBlocks([]); return undefined; }
    let alive = true;
    setBlocks(null);
    fetch(`/api/assemblies/${assemblyId}/blocks`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { blocks: [] }))
      .then((d) => { if (alive) setBlocks((d.blocks || []).filter((b) => b.status !== "inactive")); })
      .catch(() => { if (alive) setBlocks([]); });
    return () => { alive = false; };
  }, [assemblyId]);
  if (!assemblyId) return <div className={hintClassName} data-testid={testId ? `${testId}-hint` : undefined}>Select an Assembly first</div>;
  const v = value || "";
  const known = (blocks || []).some((b) => String(b.name_en).toLowerCase() === v.toLowerCase());
  return (
    <select value={v} onChange={(e) => onChange(e.target.value)} disabled={blocks === null} className={className} aria-label="Block" data-testid={testId}>
      <option value="" className={optionClassName}>{blocks === null ? "Loading blocks…" : blocks.length ? "Select block" : "No blocks for this assembly"}</option>
      {(blocks || []).map((b) => <option key={b.id} value={b.name_en} className={optionClassName}>{b.name_en}{b.name_hi ? ` (${b.name_hi})` : ""}</option>)}
      {v && blocks && !known && <option value={v} className={optionClassName}>{v} (saved earlier — not in the block list)</option>}
    </select>
  );
}
