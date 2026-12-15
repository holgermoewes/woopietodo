// PDF-Seiten als Bild: für die QR-Suche und ein Vorschaubild.
// pdf.js zeichnet die Seiten, @napi-rs/canvas liefert die Leinwand.
import { createCanvas } from '@napi-rs/canvas';

let pdfjsPromise = null;
const loadPdfjs = () => (pdfjsPromise ||= import('pdfjs-dist/legacy/build/pdf.mjs'));

/**
 * Zeichnet die ersten Seiten eines PDFs als PNG.
 * width: Zielbreite in Pixeln (A4 bei 1600 px entspricht etwa 190 dpi).
 * Liefert [] bei Fehlern, damit eine kaputte Datei nichts aufhält.
 */
export async function renderPdfPages(buffer, { maxPages = 4, width = 1600 } = {}) {
  const pages = [];
  let doc = null;
  try {
    const pdfjs = await loadPdfjs();
    doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0,
    }).promise;
    const count = Math.min(doc.numPages, maxPages);
    for (let n = 1; n <= count; n += 1) {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(width / base.width, 4);
      const vp = page.getViewport({ scale });
      const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;
      pages.push(await canvas.encode('png'));
      page.cleanup();
    }
  } catch (err) {
    console.error('PDF zeichnen:', err.message);
  } finally {
    try { await doc?.destroy(); } catch { /* egal */ }
  }
  return pages;
}
