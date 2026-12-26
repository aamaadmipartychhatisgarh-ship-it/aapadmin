"use client";

import { useEffect, useState } from "react";
import BlockSelect from "@/components/BlockSelect";

// ONE dependent location picker for the whole app: State → Zone → District → Assembly → Block (→ Member = the contact).
//   State     — every live State (pre-selected when there is exactly one; else the selected Zone's State)
//   Zone      — only the selected State's Zones (or only `lockedZone`, e.g. a caller's own Zone)
//   District  — only the selected Zone's Districts
//   Assembly  — only the selected District's Assemblies
//   Block     — only the selected Assembly's Blocks (with Add / Edit when allowed — BlockSelect)
// Changing a level clears every level below it (and the older Lok Sabha field). `value` = { state_id?, zone_id,
// district_id, assembly_id, ward_id, ward_name? }; onChange(patch). Records store no State: when `value` has no
// state_id key the State is derived from the Zone and kept here, and state_id is NEVER put in a patch; a caller that
// holds a state_id key in `value` gets it in the patches. A value that is no longer offered (e.g. an older District)
// stays visible as "(current)" so an untouched record is shown as saved.
// `blockValueKind="name"` stores the Block by name (ward_name) — the My Workspace edit form.
// `maxLevel` ("state" | "zone" | "district" | "assembly" | "block" | "member" | null): the deepest level the selected
// designation needs. Deeper fields are hidden — unless they already hold a value, then they stay visible (and editable)
// with a "not needed for this designation" hint; a hidden field's saved value is never cleared by hiding it.
// null = every field, as before.
export const jsonOr = (r, empty) => (r.ok ? r.json() : empty);
const LEVELS = ["state", "zone", "district", "assembly", "block"];
const levelIndex = (l) => (l === "member" ? 4 : LEVELS.indexOf(l));
export default function PoliticalLocationFields({ value, onChange, lockedZone = null, labels = {}, className = "", selectClass = "", cols = 2, showAssembly = true, showBlock = true, blockValueKind = "id", names = {}, disabled = false, testIdPrefix = "pl", maxLevel = null }) {
  const v = value || {};
  const [states, setStates] = useState([]);
  const [zones, setZones] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [assemblies, setAssemblies] = useState([]);
  const [pickedState, setPickedState] = useState("");
  const zoneId = lockedZone ? String(lockedZone.id) : String(v.zone_id || "");

  useEffect(() => {
    let alive = true;
    fetch("/api/locations?type=state").then((r) => jsonOr(r, { locations: [] })).then((d) => { if (alive) setStates(d.locations || []); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (lockedZone) { setZones([{ id: lockedZone.id, name: lockedZone.name, parent_id: lockedZone.parent_id ?? lockedZone.state_id ?? null }]); return; }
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

  // The State shown: the caller's state_id, else the selected Zone's State, else the user's pick, else the only State.
  const holdsState = "state_id" in v;
  const zoneRow = zones.find((z) => String(z.id) === zoneId);
  const stateId = String(
    (holdsState && v.state_id) || (zoneRow?.parent_id && states.some((s) => String(s.id) === String(zoneRow.parent_id)) ? zoneRow.parent_id : "")
    || pickedState || (states.length === 1 ? states[0].id : "") || ""
  );
  // Zones of the selected State (every Zone when no State exists yet).
  const stateZones = states.length && stateId ? zones.filter((z) => String(z.parent_id) === stateId) : zones;
  const withState = (patch) => (holdsState ? { state_id: stateId, ...patch } : patch);

  // Which fields are asked for (maxLevel), and which are shown only because they hold a saved value.
  const max = maxLevel ? levelIndex(maxLevel) : 99;
  const has = { state: !!stateId, zone: !!zoneId, district: !!v.district_id, assembly: !!v.assembly_id, block: !!(blockValueKind === "name" ? v.ward_name : v.ward_id) };
  const wanted = (lvl) => max < 0 || levelIndex(lvl) <= max;
  // The Zone is always offered: it is the operational assignment (callers' Zones, the calling queue — a contact with no
  // Zone is not callable), so a State-level post can still be given one. Optional (labelled) when not needed.
  const zoneOptional = !wanted("zone");
  const shown = (lvl) => wanted(lvl) || has[lvl] || lvl === "zone";
  const extra = (lvl) => !wanted(lvl) && has[lvl];
  const hint = (lvl) => (lvl === "zone" && zoneOptional && !has.zone ? <p className="text-[11px] text-gray-500 mt-0.5" data-testid={`${testIdPrefix}-zone-optional`}>Optional for this designation</p> : extra(lvl) ? <p className="text-[11px] text-amber-700 mt-0.5" data-testid={`${testIdPrefix}-${lvl}-not-needed`}>Not needed for this designation</p> : null);

  const keep = (list, id, name) => (id && !list.some((x) => String(x.id) === String(id)) ? [{ id, name: `${name || `#${id}`} (current)` }, ...list] : list);
  const lbl = "block text-xs font-medium text-gray-500 mb-1";
  const sel = selectClass || "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white disabled:bg-gray-50";
  const reset = {};
  const visible = ["state", "zone", "district", ...(showAssembly ? ["assembly"] : []), ...(showBlock ? ["block"] : [])].filter(shown).length;
  const grid = cols === 4 ? (visible >= 5 ? "grid-cols-2 md:grid-cols-5" : "grid-cols-2 md:grid-cols-4") : cols === 1 ? "grid-cols-1" : "grid-cols-2";
  return (
    <div className={`grid gap-3 ${grid} ${className}`} data-testid={`${testIdPrefix}-fields`}>
      <div>
        <label className={lbl}>{labels.state || "State"}</label>
        <select className={sel} value={stateId} disabled={disabled || !!lockedZone} data-testid={`${testIdPrefix}-state`}
          onChange={(e) => {
            const next = e.target.value;
            if (next === stateId) return;
            setPickedState(next);
            onChange({ ...(holdsState ? { state_id: next } : {}), zone_id: "", district_id: "", assembly_id: "", ward_id: "", ward_name: "" });
          }}>
          <option value="">Select State</option>
          {keep(states, stateId, names.state).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      {shown("zone") && (
        <div>
          <label className={lbl}>{labels.zone || "Zone"}</label>
          <select className={sel} value={zoneId} disabled={disabled || !!lockedZone || (states.length > 0 && !stateId)} data-testid={`${testIdPrefix}-zone`}
            onChange={(e) => onChange(withState({ ...reset, zone_id: e.target.value, district_id: "", assembly_id: "", ward_id: "", ward_name: "" }))}>
            <option value="">{states.length > 0 && !stateId ? "Select a State first" : "Select Zone"}</option>
            {keep(stateZones, zoneId, names.zone).map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
          {hint("zone")}
        </div>
      )}
      {shown("district") && (
        <div>
          <label className={lbl}>{labels.district || "District"}</label>
          <select className={sel} value={v.district_id || ""} disabled={disabled || !zoneId} data-testid={`${testIdPrefix}-district`}
            onChange={(e) => onChange({ ...reset, district_id: e.target.value, assembly_id: "", ward_id: "", ward_name: "" })}>
            <option value="">{zoneId ? "Select District" : "Select a Zone first"}</option>
            {keep(districts, v.district_id, names.district).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          {hint("district")}
        </div>
      )}
      {showAssembly && shown("assembly") && (
        <div>
          <label className={lbl}>{labels.assembly || "Assembly"}</label>
          <select className={sel} value={v.assembly_id || ""} disabled={disabled || !v.district_id} data-testid={`${testIdPrefix}-assembly`}
            onChange={(e) => onChange({ assembly_id: e.target.value, ward_id: "", ward_name: "" })}>
            <option value="">{v.district_id ? "Select Assembly" : "Select a District first"}</option>
            {keep(assemblies, v.assembly_id, names.assembly).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {hint("assembly")}
        </div>
      )}
      {showBlock && shown("block") && (
        <div>
          <label className={lbl}>{labels.block || "Block"}</label>
          <BlockSelect className={sel} assemblyId={v.assembly_id} disabled={disabled || !v.assembly_id} testId={`${testIdPrefix}-block`}
            valueKind={blockValueKind} value={blockValueKind === "name" ? (v.ward_name || "") : (v.ward_id || "")} currentName={names.block || ""}
            onChange={(x) => onChange(blockValueKind === "name" ? { ward_name: x } : { ward_id: x })} />
          {hint("block")}
        </div>
      )}
    </div>
  );
}
