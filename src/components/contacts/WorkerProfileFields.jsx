"use client";

import { OCCUPATIONS } from "@/lib/occupationOptions";

// Add / Edit Worker extras: Age, Occupation (Private / Business) with the matching remark, and the Permanent Caller Remark.
// `value` holds { age, occupation, private_remark, business_remark, permanent_caller_remark }; onChange gets a partial patch.
// Only the remark of the selected occupation is shown; the other one is kept as saved (never wiped).
export const workerProfileFrom = (c) => ({
  age: c?.age != null ? String(c.age) : "",
  occupation: c?.occupation || "",
  private_remark: c?.private_remark || "",
  business_remark: c?.business_remark || "",
  permanent_caller_remark: c?.permanent_caller_remark || "",
});
// Request payload for the form (age validated client-side too).
export const workerProfilePayload = (v) => ({
  age: String(v?.age ?? "").trim(),
  occupation: v?.occupation || "",
  private_remark: v?.private_remark || "",
  business_remark: v?.business_remark || "",
  permanent_caller_remark: v?.permanent_caller_remark || "",
});
// Only the fields the user actually changed (an edit never rewrites — or re-stamps — values it did not touch).
export const workerProfileChanges = (v, original) => {
  const now = workerProfilePayload(v), was = workerProfilePayload(workerProfileFrom(original));
  return Object.fromEntries(Object.entries(now).filter(([k, x]) => String(x ?? "").trim() !== String(was[k] ?? "").trim()));
};
export const workerAgeError = (v) => {
  const a = String(v?.age ?? "").trim();
  if (!a) return "";
  return /^\d{1,3}$/.test(a) && Number(a) >= 1 && Number(a) <= 120 ? "" : "Age must be a whole number between 1 and 120.";
};

const lbl = "block text-xs font-semibold text-gray-500 mb-1";
const box = "w-full border border-gray-200 rounded-lg px-3 py-2 text-sm bg-white";

export default function WorkerProfileFields({ value, onChange, className = "" }) {
  const v = value || {};
  const ageErr = workerAgeError(v);
  return (
    <div className={`space-y-2 ${className}`} data-testid="worker-profile-fields">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="wp-age" className={lbl}>Age</label>
          <input id="wp-age" type="number" inputMode="numeric" min={1} max={120} step={1} placeholder="Age in years"
            className={`${box} ${ageErr ? "border-red-400" : ""}`} value={v.age ?? ""} data-testid="wp-age"
            onChange={(e) => onChange({ age: e.target.value.replace(/[^\d]/g, "").slice(0, 3) })} />
          {ageErr && <div className="text-[11px] text-red-600 mt-0.5">{ageErr}</div>}
        </div>
        <div>
          <label htmlFor="wp-occupation" className={lbl}>Occupation</label>
          <select id="wp-occupation" className={box} value={v.occupation || ""} data-testid="wp-occupation" onChange={(e) => onChange({ occupation: e.target.value })}>
            <option value="">Select occupation</option>
            {OCCUPATIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      </div>
      {v.occupation === "private" && (
        <div>
          <label htmlFor="wp-private" className={lbl}>Private Remark</label>
          <textarea id="wp-private" rows={2} maxLength={2000} className={`${box} resize-none`} placeholder="Remark about the private job…"
            value={v.private_remark || ""} data-testid="wp-private-remark" onChange={(e) => onChange({ private_remark: e.target.value })} />
        </div>
      )}
      {v.occupation === "business" && (
        <div>
          <label htmlFor="wp-business" className={lbl}>Business Remark</label>
          <textarea id="wp-business" rows={2} maxLength={2000} className={`${box} resize-none`} placeholder="Remark about the business…"
            value={v.business_remark || ""} data-testid="wp-business-remark" onChange={(e) => onChange({ business_remark: e.target.value })} />
        </div>
      )}
      <div>
        <label htmlFor="wp-pcr" className={lbl}>Permanent Caller Remark</label>
        <textarea id="wp-pcr" rows={2} maxLength={2000} className={`${box} resize-none`} placeholder="Caller's remark about this worker (kept with the worker and shown in RfA Review)…"
          value={v.permanent_caller_remark || ""} data-testid="wp-caller-remark" onChange={(e) => onChange({ permanent_caller_remark: e.target.value })} />
      </div>
    </div>
  );
}
