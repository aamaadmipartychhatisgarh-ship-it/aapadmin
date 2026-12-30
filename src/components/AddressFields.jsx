"use client";
import { ADDRESS_PARTS, addressLines, addressText } from "@/lib/addressParts";

// The three address fields of a contact — House No., Village Name, Full Address — as separate inputs.
//   value     { house_no, village, address }
//   onChange  (patch) => void
//   inp       input class;  lbl  label class (labels are shown when given)
export function AddressFields({ value, onChange, inp, lbl, testIdPrefix = "addr" }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" data-testid={`${testIdPrefix}-fields`}>
      {ADDRESS_PARTS.map((p) => (
        <div key={p.key} className={p.key === "address" ? "sm:col-span-3" : ""}>
          {lbl ? <label className={lbl}>{p.label}</label> : null}
          {p.key === "address" ? (
            <textarea rows={2} className={`${inp} resize-none`} placeholder={p.label} aria-label={p.label} maxLength={p.max}
              value={value?.[p.key] ?? ""} onChange={(e) => onChange({ [p.key]: e.target.value })} data-testid={`${testIdPrefix}-${p.key}`} />
          ) : (
            <input className={inp} placeholder={p.label} aria-label={p.label} maxLength={p.max}
              value={value?.[p.key] ?? ""} onChange={(e) => onChange({ [p.key]: e.target.value })} data-testid={`${testIdPrefix}-${p.key}`} />
          )}
        </div>
      ))}
    </div>
  );
}

// The address shown as three labelled lines (only the filled ones). `empty` when none is filled.
export function AddressLines({ c, className = "", labelClass = "text-gray-400", empty = "—", clamp = false }) {
  const lines = addressLines(c);
  if (!lines.length) return <span className={className}>{empty}</span>;
  return (
    <div className={`space-y-0.5 ${className}`} title={addressText(c, "\n")} data-testid="address-lines">
      {lines.map((l) => (
        <div key={l.key} className={clamp ? "truncate" : "whitespace-pre-line break-words"}>
          <span className={labelClass}>{l.label}: </span>{l.value}
        </div>
      ))}
    </div>
  );
}
