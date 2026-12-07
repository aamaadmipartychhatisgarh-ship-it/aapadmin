// The ONE column configuration of the Worker-wise Performance table. The dashboard table, the
// Excel export and the PDF export are all generated from it, so what is exported is exactly what is
// displayed: add, remove, reorder or hide (visible: false) a column here and all three follow.
//   value(row)  - the plain value shown / exported ("" when unknown)
//   display     - hint for the screen's richer cell ("rank" badge, "name" with its Worker ID line)
//   pdfValue    - optional: the PDF shows this instead of value(row) (Excel / CSV keep value)
//   pdfFlex     - relative width in the PDF
//   numeric     - exported as a number in Excel
//   pdf         - false: not in the PDF (the Excel / CSV export and the screen keep it)
//   screen      - false: not shown in the dashboard TABLE (Excel / PDF / CSV still carry it); the phone number is shown under the name
//   w           - share of the dashboard table's width (%, sums to 100) so every column fits without scrolling
export const WORKER_PERFORMANCE_COLUMNS = [
  { key: "rank", w: 6, label: "Rank", value: (r) => r.rank, display: "rank", pdfFlex: 0.6, numeric: true },
  // The screen shows the Worker ID under the name, so the exported cell carries it too.
  { key: "name", w: 22, label: "Worker Name", value: (r) => (r.worker_code ? `${r.name} (${r.worker_code})` : r.name || ""), display: "name", pdfFlex: 2.2, bold: true,
    // The PDF shows the Worker Name only - no Worker ID.
    pdfValue: (r) => r.name || "" },
  { key: "mobile", screen: false, pdf: false, w: 0, label: "Mobile", value: (r) => r.mobile || "", pdfFlex: 1.15 },
  // The worker's Designation (from their Contact record).
  { key: "designation", w: 17, label: "Designation", value: (r) => r.designation || "", pdfFlex: 1.7 },
  { key: "lok_sabha", w: 12, label: "Lok Sabha", value: (r) => r.lok_sabha_name || "", pdfFlex: 1.2 },
  { key: "district", w: 12, label: "District", value: (r) => r.district_name || "", pdfFlex: 1.2 },
  { key: "assembly", w: 13, label: "Assembly", value: (r) => r.assembly_name || "", pdfFlex: 1.3 },
  // Voter Registration was removed: the count is Workers only (no Voters / Total columns — Total would equal Workers).
  { key: "workers", w: 18, label: "Workers", value: (r) => r.new_workers ?? 0, display: "total", pdfFlex: 0.8, bold: true, numeric: true },
];

// The PDF's columns: the displayed ones, minus those flagged pdf:false (the phone number is not printed in the PDF).
export const pdfWorkerColumns = () => visibleWorkerColumns().filter((c) => c.pdf !== false);
export const visibleWorkerColumns = () => WORKER_PERFORMANCE_COLUMNS.filter((c) => c.visible !== false);

// The columns of the dashboard table (the exports keep using visibleWorkerColumns).
export const screenWorkerColumns = () => visibleWorkerColumns().filter((c) => c.screen !== false);
