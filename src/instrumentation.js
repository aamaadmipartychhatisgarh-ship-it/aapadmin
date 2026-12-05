// Runs once when the server starts (Next.js instrumentation hook) — before any route loads @react-pdf/renderer, whose
// import already starts loading pdfkit's standard fonts. Registering the app's own copy first (lib/pdf/stdFonts.js) keeps
// that from failing on servers where pdfkit's font files are missing. Every PDF render also calls it (lib/pdf/render.js).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { ensureStdFonts } = await import("./lib/pdf/stdFonts");
    await ensureStdFonts();
  } catch (e) {
    console.error("[instrumentation] PDF standard fonts:", e?.message || e);
  }
}
