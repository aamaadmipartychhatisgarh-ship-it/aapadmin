"use client";

// The app's Bus picture (public/icons/bus.jpg) — used for the Bus toggle, the icon next to a contact's name and the Bus filter.
export function BusImg({ size = 16, className = "" }) {
  return <img src="/icons/bus.jpg" alt="Bus" width={size} height={size} draggable={false}
    style={{ width: size, height: size, objectFit: "contain" }} className={`inline-block shrink-0 rounded-sm ${className}`} />;
}

// "Bus" toggle — bottom-left of the contact Edit / Add forms. On = the contact is marked Bus (contacts.has_bus): the bus
// picture shows next to their name in the Contact List / Zone Contacts and the "Bus" filter finds them.
export default function BusToggle({ value, onChange, disabled = false }) {
  const on = !!Number(value);
  return (
    <button type="button" onClick={() => !disabled && onChange(on ? 0 : 1)} disabled={disabled} aria-pressed={on} data-testid="contact-bus-toggle"
      title={on ? "Marked as Bus — click to remove" : "Mark this contact as Bus"}
      className={`h-9 pl-1.5 pr-3 rounded-lg border-2 text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 ${on ? "bg-amber-50 border-amber-500 text-amber-800" : "border-gray-200 text-gray-600 bg-white hover:bg-gray-50"}`}>
      <BusImg size={26} className={on ? "" : "opacity-60 grayscale"} /> Bus{on ? " ✓" : ""}
    </button>
  );
}

// The bus picture shown next to a contact's name.
export function BusBadge({ contact, size = 24 }) {
  if (!Number(contact?.has_bus)) return null;
  return (
    <span data-testid="contact-bus-icon" title="Bus" aria-label="Bus" className="inline-flex items-center justify-center shrink-0">
      <BusImg size={size} />
    </span>
  );
}
