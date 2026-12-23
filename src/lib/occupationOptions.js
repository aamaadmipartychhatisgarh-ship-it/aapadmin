// Occupation options for Add / Edit Worker (client-safe: no database imports).
export const OCCUPATIONS = [
  { value: "private", label: "Private" },
  { value: "business", label: "Business" },
];
export const occupationLabel = (v) => OCCUPATIONS.find((o) => o.value === v)?.label || "";
