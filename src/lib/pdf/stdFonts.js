// PDF STANDARD FONTS (Helvetica family) — bundled with the app.
//
// Every react-pdf document opens with pdfkit's default font, Helvetica. pdfkit 0.21 (used by @react-pdf/renderer 4.9)
// loads that font's data from files next to its own code (node_modules/pdfkit/js/standard-fonts/*). On the live server
// those files were missing ("Cannot load the standard font "Helvetica" from pdfkit's package directory…"), so EVERY PDF
// export failed. The same data (from pdfkit, MIT licence — see stdfonts/LICENSE-pdfkit.txt) is shipped here and handed to
// pdfkit with registerStdFonts(), so PDFs never depend on those files.
//
// It must be registered on the SAME pdfkit module instance react-pdf uses: react-pdf imports pdfkit as a native ES module
// (pdfkit.node.mjs), so pdfkit is imported the same native way here (not through the bundler, which could load the
// separate CommonJS copy).
import Helvetica from "./stdfonts/Helvetica.mjs";
import HelveticaBold from "./stdfonts/HelveticaBold.mjs";
import HelveticaOblique from "./stdfonts/HelveticaOblique.mjs";
import HelveticaBoldOblique from "./stdfonts/HelveticaBoldOblique.mjs";

const nativeImport = new Function("s", "return import(s)");
let ready = null;

export function ensureStdFonts() {
  if (!ready) {
    ready = (async () => {
      const fonts = [Helvetica, HelveticaBold, HelveticaOblique, HelveticaBoldOblique];
      let done = 0;
      const ways = [["native", () => nativeImport("pdfkit")]];
      for (const [how, load] of ways) {
        try {
          const m = await load();
          const reg = m.registerStdFonts || m.default?.registerStdFonts;
          if (typeof reg === "function") { reg(...fonts); done += 1; }
        } catch (e) {
          console.error(`[pdf std fonts] ${how} pdfkit:`, e?.message || e);
        }
      }
      if (!done) ready = null;   // try again on the next PDF
      return done > 0;
    })();
  }
  return ready;
}
