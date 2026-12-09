"use client";

import { Bus } from "lucide-react";

// "Bus" toggle — bottom-left of the contact Edit / Add forms. On = the contact is marked Bus (contacts.has_bus): a bus icon
// shows next to their name in the Contact List / Zone Contacts and the "Bus" filter finds them.
export default function BusToggle({ value, onChange, disabled = false }) {
  const on = !!Number(value);
  return (
    <button type="button" onClick={() => !disabled && onChange(on ? 0 : 1)} disabled={disabled} aria-pressed={on} data-testid="contact-bus-toggle"
      title={on ? "Marked as Bus — click to remove" : "Mark this contact as Bus"}
      className={`h-9 px-3 rounded-lg border text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 ${on ? "bg-amber-500 border-amber-500 text-white" : "border-gray-200 text-gray-600 bg-white hover:bg-gray-50"}`}>
      <Bus size={16} /> Bus{on ? " ✓" : ""}
    </button>
  );
}

// Small bus icon shown next to a contact's name.
export function BusBadge({ contact, size = 14 }) {
  if (!Number(contact?.has_bus)) return null;
  return (
    <span data-testid="contact-bus-icon" title="Bus" aria-label="Bus"
      className="inline-flex items-center justify-center w-6 h-6 rounded-md bg-amber-50 text-amber-600 border border-amber-200 shrink-0">
      <Bus size={size} />
    </span>
  );
}
