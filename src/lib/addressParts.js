// ADDRESS FORMAT — a contact's address is entered and shown as three separate fields / lines, in this order:
//   1. House No.      contacts.house_no  (added once, never dropped)
//   2. Village Name   contacts.village   (the existing Village/City field)
//   3. Full Address   contacts.address   (the existing Address field — every saved address stays as it was)
// Pure (client-safe): no database access.
export const ADDRESS_PARTS = [
  { key: "house_no", label: "House No.", max: 100 },
  { key: "village", label: "Village Name", max: 255 },
  { key: "address", label: "Full Address", max: 5000 },
];

const clean = (v) => String(v ?? "").replace(/\r\n?/g, "\n").trim();

// The filled lines of a contact's address, labelled, in order: [{ key, label, value }].
export function addressLines(c) {
  return ADDRESS_PARTS.map((p) => ({ key: p.key, label: p.label, value: clean(c?.[p.key]) })).filter((l) => l.value);
}

// One-line text ("House No.: 12 · Village Name: Abhanpur · Full Address: Ward 4 …") for a tooltip / plain-text cell.
export function addressText(c, sep = " · ") {
  return addressLines(c).map((l) => `${l.label}: ${l.value}`).join(sep);
}

// A contact edit carries each part with the value the form was OPENED with ("house_no_prev", "village_prev"). A part the
// user did not change is dropped from the request, so an edit of another field never writes a stale copy back over a
// newer value. (The Full Address has its own compare-and-set guard: lib/contactAddress.) Mutates and returns data.
export function dropUneditedAddressParts(data) {
  if (!data || typeof data !== "object") return data;
  for (const k of ["house_no", "village"]) {
    const prevKey = `${k}_prev`;
    if (prevKey in data) {
      if (k in data && clean(data[k]).replace(/\s+/g, " ") === clean(data[prevKey]).replace(/\s+/g, " ")) delete data[k];
      delete data[prevKey];
    }
    if (k in data) {
      const max = ADDRESS_PARTS.find((p) => p.key === k).max;
      const v = clean(data[k]).slice(0, max);
      data[k] = v || null;
    }
  }
  return data;
}
