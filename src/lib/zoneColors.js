// ZONE COLOURS — one fixed colour per Zone NUMBER (Zone 1 … Zone 15, the Master Data sequence = locations.sort_order), shared by
// every Zone-wise page (Designation Vacancies Tree Map, Incomplete Designation) so a Zone is always the same colour everywhere,
// on every open / refresh. Plain red is left out (red means a vacant post); neighbouring Zones get strongly different colours.
export const ZONE_COLORS = ["#EA580C", "#2563EB", "#16A34A", "#DB2777", "#CA8A04", "#7C3AED", "#0D9488", "#92400E", "#0284C7", "#65A30D", "#A21CAF", "#475569", "#BE123C", "#4F46E5", "#0891B2"];
export const zoneColor = (no) => (Number(no) > 0 ? ZONE_COLORS[(Number(no) - 1) % ZONE_COLORS.length] : null);
