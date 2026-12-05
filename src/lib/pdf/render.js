import { renderToBuffer as rpRenderToBuffer } from "@react-pdf/renderer";
import { ensureStdFonts } from "@/lib/pdf/stdFonts";

// Every PDF in the app is rendered through here: pdfkit's standard fonts (Helvetica…) are registered from the app's own
// copy first, so PDFs never depend on pdfkit's font files being present on the server (see stdFonts.js).
export async function renderToBuffer(element) {
  await ensureStdFonts();
  return rpRenderToBuffer(element);
}
