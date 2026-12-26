"use client";

import { useEffect, useState, useMemo, useRef } from "react";
import { Map as MapIcon, Loader2, Users, Network, PhoneCall, Activity, X, Contact, UserCog, TrendingUp, TrendingDown, Minus, ExternalLink } from "lucide-react";
import FloatingPopover from "@/components/FloatingPopover";
import CommonPrintButton from "@/components/common/CommonPrintButton";
import CommonPDFExportButton from "@/components/common/CommonPDFExportButton";

// The Organization Map, extracted from the former standalone /dashboard/map
// page so it can be embedded as a section of the dashboard. Same data source
// (/api/map), same tiles / detail panel / hover popover / auto-refresh — no
// duplicate implementation. Role access is unchanged: /api/map is oversight-
// gated and this only renders inside the oversight dashboards (SummaryDashboard).

const BAND_COLOR = {
  strong: "bg-emerald-500 hover:bg-emerald-600",
  medium: "bg-amber-500 hover:bg-amber-600",
  weak: "bg-red-500 hover:bg-red-600",
};

// Worker count, required target and Strength % all come from the SAME shared
// backend service (/api/map → districtWorkerStats) that powers Strength, Area
// Ranking and the Workers-by-District tree map — so the Organization Map always
// agrees with them. No hardcoded targets or client-side strength maths here.
// A district with no configured target is shown explicitly (hasTarget=false).
function targetInfo(district) {
  const workers = Number(district?.worker_count) || 0;
  const target = Number(district?.required_workers) || 0;
  if (!target) {
    return { workers, target: null, pct: null, band: "weak", label: null, hasTarget: false };
  }
  const pct = district?.strength_pct != null ? Number(district.strength_pct) : (workers / target) * 100;
  const band = pct >= 60 ? "strong" : pct >= 35 ? "medium" : "weak";
  const label = Number(pct.toFixed(2));
  return { workers, target, pct, band, label, hasTarget: true };
}

export default function TerritoryMap() {
  const [districts, setDistricts] = useState([]);
  const [zoneList, setZoneList] = useState([]); // live Zones in the Master Data (Excel) sequence, from /api/map
  const [unmapped, setUnmapped] = useState(null); // workers / calls still saved on a hidden older District (one figure)
  const [overall, setOverall] = useState(null); // overall unique workers vs the district figures (roles that see every district)
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [hoveredId, setHoveredId] = useState(null);
  const tileRefs = useRef({});

  useEffect(() => { load(); }, []);
  async function load() {
    const r = await fetch("/api/map");
    if (r.ok) {
      const d = await r.json();
      setDistricts(d.districts || []); setZoneList(d.zones || []); setUnmapped(d.unmapped || null); setOverall(d.workers_overall || null);
    }
    setLoading(false);
  }
  // Keep the map current without a manual refresh.
  useEffect(() => {
    const onFocus = () => { if (document.visibilityState === "visible") load(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => { window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus); };
  }, []);

  // Zones are the primary grouping, in the Master Data (Excel) sequence; under each Zone exactly the live Districts whose
  // parent is that Zone (grouped by zone ID, never by name). Inside a Zone, the district with the HIGHEST Strength % comes
  // first (then more workers, then by name); a district with no target (no %) goes last. A live District whose Zone is not a
  // current Zone is shown under "Not under a current Zone" instead of disappearing.
  const byStrength = (a, b) => {
    const ta = targetInfo(a), tb = targetInfo(b);
    const pa = ta.hasTarget ? ta.pct : -1, pb = tb.hasTarget ? tb.pct : -1;
    return (pb - pa) || (tb.workers - ta.workers) || String(a.name || "").localeCompare(String(b.name || ""));
  };
  const zones = useMemo(() => {
    const byZone = new Map();
    districts.forEach((d) => {
      const k = d.zone_id == null ? "none" : String(d.zone_id);
      if (!byZone.has(k)) byZone.set(k, []);
      byZone.get(k).push(d);
    });
    const out = zoneList.map((z) => ({ id: z.id, name: z.name, items: [...(byZone.get(String(z.id)) || [])].sort(byStrength) }));
    const known = new Set(zoneList.map((z) => String(z.id)));
    // Districts whose Zone id is not in the list (not a current Zone): one clearly labelled group, last.
    const orphans = [...byZone.entries()].filter(([k]) => !known.has(k)).flatMap(([, items]) => items);
    if (orphans.length) out.push({ id: "none", name: "Not under a current Zone", items: orphans.sort(byStrength) });
    return out;
  }, [districts, zoneList]);

  const hovered = hoveredId ? districts.find((d) => d.id === hoveredId) : null;

  return (
    <div className="bg-white rounded-2xl p-4 sm:p-6 shadow-sm border border-gray-100 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-full bg-[#164FA3]/10 text-[#164FA3] flex items-center justify-center"><MapIcon size={20} /></div>
          <div>
            <span className="font-bold text-lg text-gray-900">Organization Map</span>
            <p className="text-xs text-gray-400">Districts colored by organizational strength. Hover for a quick look, click a tile to drill down.</p>
          </div>
        </div>
        {/* Legend + Print / Export wrap onto further lines on a phone instead of pushing the page wider than the screen. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <Legend color="bg-emerald-500" label="Strong" />
          <Legend color="bg-amber-500" label="Medium" />
          <Legend color="bg-red-500" label="Weak" />
          <div className="flex flex-wrap items-center gap-2">
            <CommonPrintButton title="Organization Map" />
            <CommonPDFExportButton
              filename="organization-map.pdf"
              getPayload={() => ({
                title: "Organization Map",
                subtitle: `Districts by organizational strength · ${districts.length} districts · ${new Date().toLocaleString("en-GB")}`,
                orientation: "portrait",
                table: {
                  columns: [
                    { header: "Zone", flex: 1.2 },
                    { header: "District", flex: 1.6 },
                    { header: "Workers", flex: 1, align: "right" },
                    { header: "Target", flex: 1, align: "right" },
                    { header: "Strength %", flex: 1, align: "right" },
                    { header: "Band", flex: 1 },
                  ],
                  // Same order as the screen: Division by Division, highest Strength % first.
                  rows: zones.flatMap((z) => z.items).map((d) => {
                    const t = targetInfo(d);
                    return [
                      d.zone_name || "Not under a current Zone",
                      d.name || "—",
                      t.workers,
                      t.hasTarget ? t.target : "—",
                      t.hasTarget ? `${t.label}%` : "—",
                      t.hasTarget ? t.band : "no target",
                    ];
                  }).concat(unmapped && unmapped.worker_count > 0
                    ? [["—", unmapped.label || "Not mapped to a current District", unmapped.worker_count, "—", "—", "—"]]
                    : []),
                },
              })}
            />
          </div>
        </div>
      </div>

      {overall && (
        <p className="-mt-2 mb-4 text-xs text-gray-600" data-testid="map-worker-reconciliation">
          Total workers <strong className="text-gray-900" data-testid="orgmap-total">{overall.total.toLocaleString("en-IN")}</strong> = in a current district{" "}
          <strong className="text-gray-900" data-testid="orgmap-sum-districts">{overall.sum_of_districts.toLocaleString("en-IN")}</strong>
          {" "}+ on an older District no longer in the master{" "}
          <strong className="text-gray-900" data-testid="orgmap-unmapped-total">{(overall.on_hidden_district || 0).toLocaleString("en-IN")}</strong>
          {" "}+ no District recorded{" "}
          <strong className="text-gray-900" data-testid="orgmap-no-district">{overall.unmapped.toLocaleString("en-IN")}</strong>
          {overall.unmapped > 0 ? ` (${overall.no_district.toLocaleString("en-IN")} with no district/assembly, ${overall.invalid_district.toLocaleString("en-IN")} with an invalid one)` : ""}.
          {overall.duplicates_excluded > 0 ? ` Counted once per person: ${overall.duplicates_excluded.toLocaleString("en-IN")} repeat contact record${overall.duplicates_excluded === 1 ? "" : "s"} of the same number not counted.` : ""}
        </p>
      )}

      {loading ? (
        <div className="flex h-48 items-center justify-center"><Loader2 className="animate-spin text-[#164FA3]" /></div>
      ) : districts.length === 0 && zones.length === 0 ? (
        <div className="text-center py-12 text-gray-400"><MapIcon size={36} className="mx-auto text-gray-300 mb-3" />No territory data available.</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-6">
            {zones.map(({ id: zoneId, name: zone, items }) => (
              <div key={zoneId} data-testid={`orgmap-zone-${zoneId}`}>
                <h3 className="text-sm font-bold text-gray-500 uppercase tracking-wide mb-3">{zone}</h3>
                {items.length === 0 && <p className="text-xs text-gray-400" data-testid={`orgmap-zone-${zoneId}-empty`}>No District under this Zone in the Master Data.</p>}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {items.map((d) => {
                    const t = targetInfo(d);
                    return (
                    <button
                      key={d.id}
                      data-testid={`orgmap-district-${d.id}`}
                      ref={(el) => { tileRefs.current[d.id] = el; }}
                      onClick={() => setSelected(d)}
                      onMouseEnter={() => setHoveredId(d.id)}
                      onMouseLeave={() => setHoveredId((cur) => (cur === d.id ? null : cur))}
                      className={`${BAND_COLOR[t.band]} ${selected?.id === d.id ? "ring-4 ring-[#164FA3]/30" : ""} text-white rounded-xl p-4 text-left transition-all shadow-sm`}
                    >
                      <div className="font-bold text-sm leading-tight">{d.name}</div>
                      <div className="text-2xl font-bold mt-2">{t.hasTarget ? `${t.label}%` : "—"}</div>
                      <div className="text-xs opacity-90">{t.workers.toLocaleString("en-IN")} / {t.hasTarget ? t.target.toLocaleString("en-IN") : "—"} workers</div>
                    </button>
                    );
                  })}
                </div>
              </div>
            ))}
            {/* Workers still saved on a hidden older (legacy / removed) District — one labelled tile, never a tile per hidden
                District, so nothing silently drops out of the totals. */}
            {unmapped && (unmapped.worker_count > 0 || unmapped.call_count > 0) && (
              <div data-testid="orgmap-unmapped" className="rounded-xl border-2 border-dashed border-gray-300 bg-gray-50 p-4 text-sm text-gray-700">
                <div className="font-bold">{unmapped.label || "Not mapped to a current District"}</div>
                <div className="text-xs text-gray-500 mt-0.5">Saved on an older District that is no longer in the District master.</div>
                <div className="mt-2 text-xs">
                  Workers <strong className="text-gray-900" data-testid="orgmap-unmapped-workers">{Number(unmapped.worker_count || 0).toLocaleString("en-IN")}</strong>
                  {" · "}Calls <strong className="text-gray-900">{Number(unmapped.call_count || 0).toLocaleString("en-IN")}</strong>
                </div>
              </div>
            )}
          </div>

          {/* Detail panel */}
          <div className="lg:col-span-1">
            <div className="bg-gray-50 rounded-2xl border border-gray-100 p-6 sticky top-4">
              {!selected ? (
                <div className="text-center py-12 text-gray-400">
                  <MapIcon size={36} className="mx-auto text-gray-300 mb-3" />
                  Click a district tile to see its details.
                </div>
              ) : (() => {
                const ti = targetInfo(selected);
                return (
                <>
                  <div className="flex items-start justify-between">
                    <div>
                      <h3 className="text-xl font-bold text-gray-900">{selected.name}</h3>
                      <p className="text-sm text-gray-500">{selected.zone_name || "Not under a current Zone"}</p>
                    </div>
                    <button onClick={() => setSelected(null)} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
                  </div>
                  <div className={`mt-4 inline-block text-xs font-bold uppercase px-3 py-1 rounded-full text-white ${BAND_COLOR[ti.band].split(" ")[0]}`}>
                    {ti.band}{ti.hasTarget ? ` · ${ti.label}% of target` : " · no target set"}
                  </div>
                  {/* Worker target progress against this district's own goal. */}
                  <div className="mt-4">
                    <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
                      <span>Workers: <strong className="text-gray-800">{ti.workers.toLocaleString("en-IN")} / {ti.hasTarget ? ti.target.toLocaleString("en-IN") : "—"}</strong></span>
                      <span>Target Completion: <strong className="text-gray-800">{ti.hasTarget ? `${ti.label}%` : "—"}</strong></span>
                    </div>
                    <div className="h-2.5 bg-gray-200 rounded-full overflow-hidden">
                      <div className={`h-full ${BAND_COLOR[ti.band].split(" ")[0]}`} style={{ width: `${ti.hasTarget ? Math.min(100, ti.pct) : 0}%` }} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4 mt-6">
                    <Detail icon={Users} label="Workers" value={selected.worker_count} />
                    <Detail icon={Network} label="Teams" value={selected.team_count} />
                    <Detail icon={UserCog} label="Callers" value={selected.caller_count} />
                    <Detail icon={Contact} label="Contacts" value={selected.contact_count} />
                    <Detail icon={PhoneCall} label="Call Completion" value={`${selected.call_completion_pct}%`} />
                  </div>
                  {ti.hasTarget && ti.band === "weak" && (
                    <div className="mt-5 bg-red-50 border border-red-200 text-red-700 rounded-xl p-3 text-sm">
                      ⚠ Weak area — below the {ti.target.toLocaleString("en-IN")}-worker target; needs more workers and team coverage.
                    </div>
                  )}
                  <a href="/dashboard/reports?module=workers" className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-[#164FA3] hover:underline">
                    View full report <ExternalLink size={13} />
                  </a>
                </>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      <FloatingPopover
        anchorRef={{ current: hoveredId ? tileRefs.current[hoveredId] : null }}
        open={!!hovered}
        onClose={() => setHoveredId(null)}
        width={220}
        estimatedHeight={190}
      >
        {hovered && (() => {
          const ht = targetInfo(hovered);
          return (
          <div className="p-3 text-sm space-y-1">
            <div className="font-bold text-gray-900">{hovered.name}</div>
            <div className="text-xs text-gray-400 mb-1.5">{hovered.zone_name || "Not under a current Zone"}{ht.hasTarget ? ` · ${ht.label}% of target` : ""}</div>
            <div className="flex justify-between"><span className="text-gray-500">Workers</span><strong className="text-gray-800">{ht.workers.toLocaleString("en-IN")} / {ht.hasTarget ? ht.target.toLocaleString("en-IN") : "—"}</strong></div>
            <div className="flex justify-between"><span className="text-gray-500">Target Completion</span><strong className="text-gray-800">{ht.hasTarget ? `${ht.label}%` : "—"}</strong></div>
            <div className="flex justify-between"><span className="text-gray-500">Contacts</span><strong className="text-gray-800">{hovered.contact_count}</strong></div>
            <div className="flex justify-between"><span className="text-gray-500">Callers</span><strong className="text-gray-800">{hovered.caller_count}</strong></div>
            <div className="flex justify-between"><span className="text-gray-500">Call completion</span><strong className="text-gray-800">{hovered.call_completion_pct}%</strong></div>
          </div>
          );
        })()}
      </FloatingPopover>
    </div>
  );
}

function Legend({ color, label }) {
  return <span className="inline-flex items-center gap-1.5"><span className={`w-3 h-3 rounded ${color}`} /><span className="text-gray-600">{label}</span></span>;
}
function Detail({ icon: Icon, label, value }) {
  return (
    <div>
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1"><Icon size={13} /> {label}</div>
      <div className="text-2xl font-bold text-gray-900">{value}</div>
    </div>
  );
}
function GrowthDetail({ value }) {
  const Icon = value > 0 ? TrendingUp : value < 0 ? TrendingDown : Minus;
  const color = value > 0 ? "text-emerald-600" : value < 0 ? "text-red-500" : "text-gray-400";
  return (
    <div>
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-gray-400 mb-1"><Icon size={13} /> Growth (30d)</div>
      <div className={`text-2xl font-bold ${color}`}>{value > 0 ? "+" : ""}{value}%</div>
    </div>
  );
}
