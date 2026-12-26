"use client";

import { useEffect, useState } from "react";
import BlockSelect from "@/components/BlockSelect";

// ONE dependent location picker for the whole app: Zone → District → Assembly → Block.
//   Zone      — every Zone (or only `lockedZone`, e.g. a caller's own Zone)
//   District  — only the selected Zone's Districts
//   Assembly  — only the selected District's Assemblies
//   Block     — only the selected Assembly's Blocks (with Add / Edit when allowed — BlockSelect)
// Changing a level clears every level below it (and the older Lok Sabha field). `value` = { zone_id, district_id,
// assembly_id, ward_id, ward_name? }; onChange(patch). A value that is no longer offered (e.g. an older District)
// stays visible as "(current)" so an untouched record is shown as saved.
// `fields` = the location fields the picked designation level needs (lib/designationLevels locationFieldsFor);
// the others are hidden, keeping their saved values, with a link to show them.
// `blockValueKind="name"` stores the Block by name (ward_name) — the My Workspace edit form.
export const jsonOr = (r, empty) => (r.ok ? r.json() : empty);
export default function PoliticalLocationFields({ value, onChange, lockedZone = null, labels = {}, className = "", selectClass = "", cols = 2, showAssembly = true, showBlock = true, blockValueKind = "id", names = {}, disabled = false, testIdPrefix = "pl", fields = null }) {
  const v = value || {};
  const [zones, setZones] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [assemblies, setAssemblies] = useState([]);
  const [showAll, setShowAll] = useState(false);
  const need = (f) => showAll || !fields || fields.includes(f);
  const hidden = !!fields && ["zone_id", "district_id", ...(showAssembly ? ["assembly_id"] : []), ...(showBlock ? ["ward_id"] : [])].some((f) => !fields.includes(f));
  const zoneId = lockedZone ? String(lockedZone.id) : String(v.zone_id || "");

  useEffect(() => {
    if (lockedZone) { setZones([{ id: lockedZone.id, name: lockedZone.name }]); return; }
    let alive = true;
    fetch("/api/locations?type=zone").then((r) => jsonOr(r, { locations: [] })).then((d) => { if (alive) setZones(d.locations || []); }).catch(() => {});
    return () => { alive = false; };
  }, [lockedZone?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let alive = true;
    if (!zoneId) { setDistricts([]); return; }
    fetch(`/api/locations?type=district&zone_id=${zoneId}`).then((r) => jsonOr(r, { locations: [] })).then((d) => { if (alive) setDistricts(d.locations || []); }).catch(() => {});
    return () => { alive = false; };
  }, [zoneId]);
  useEffect(() => {
    let alive = true;
    if (!v.district_id) { setAssemblies([]); return; }
    fetch(`/api/locations?type=assembly&parent_id=${v.district_id}`).then((r) => jsonOr(r, { locations: [] })).then((d) => { if (alive) setAssemblies(d.locations || []); }).catch(() => {});
    return () => { alive = false; };
  }, [v.district_id]);

  const keep = (list, id, name) => (id && !list.some((x) => String(x.id) === String(id)) ? [{ id, name: `${name || `#${id}`} (current)` }, ...list] : list);
  const lbl = "block text-xs font-medium text-gray-500 mb-1";
  const sel = selectClass || "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white disabled:bg-gray-50";
  const reset = {};
  return (
    <div className={`grid gap-3 ${cols === 4 ? "grid-cols-2 md:grid-cols-4" : cols === 1 ? "grid-cols-1" : "grid-cols-2"} ${className}`} data-testid={`${testIdPrefix}-fields`}>
      {need("zone_id") && <div>
        <label className={lbl}>{labels.zone || "Zone"}</label>
        <select className={sel} value={zoneId} disabled={disabled || !!lockedZone} data-testid={`${testIdPrefix}-zone`}
          onChange={(e) => onChange({ ...reset, zone_id: e.target.value, district_id: "", assembly_id: "", ward_id: "", ward_name: "" })}>
          <option value="">Select Zone</option>
          {keep(zones, zoneId, names.zone).map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </select>
      </div>}
      {need("district_id") && <div>
        <label className={lbl}>{labels.district || "District"}</label>
        <select className={sel} value={v.district_id || ""} disabled={disabled || !zoneId} data-testid={`${testIdPrefix}-district`}
          onChange={(e) => onChange({ ...reset, district_id: e.target.value, assembly_id: "", ward_id: "", ward_name: "" })}>
          <option value="">{zoneId ? "Select District" : "Select a Zone first"}</option>
          {keep(districts, v.district_id, names.district).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </div>}
      {showAssembly && need("assembly_id") && <div>
        <label className={lbl}>{labels.assembly || "Assembly"}</label>
        <select className={sel} value={v.assembly_id || ""} disabled={disabled || !v.district_id} data-testid={`${testIdPrefix}-assembly`}
          onChange={(e) => onChange({ assembly_id: e.target.value, ward_id: "", ward_name: "" })}>
          <option value="">{v.district_id ? "Select Assembly" : "Select a District first"}</option>
          {keep(assemblies, v.assembly_id, names.assembly).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </div>}
      {showBlock && need("ward_id") && (
        <div>
          <label className={lbl}>{labels.block || "Block"}</label>
          <BlockSelect className={sel} assemblyId={v.assembly_id} disabled={disabled || !v.assembly_id} testId={`${testIdPrefix}-block`}
            valueKind={blockValueKind} value={blockValueKind === "name" ? (v.ward_name || "") : (v.ward_id || "")} currentName={names.block || ""}
            onChange={(x) => onChange(blockValueKind === "name" ? { ward_name: x } : { ward_id: x })} />
        </div>
      )}
      {hidden && (
        <div className="col-span-full text-[11px] text-gray-500" data-testid={`${testIdPrefix}-level-note`}>
          {showAll ? "Showing all location fields. " : fields.length === 0 ? "State level — no location needed. " : "Showing the fields for this designation level. "}
          <button type="button" className="font-semibold text-[#164FA3] underline" onClick={() => setShowAll(!showAll)}>{showAll ? "Show only what is needed" : "Show all location fields"}</button>
        </div>
      )}
    </div>
  );
}
