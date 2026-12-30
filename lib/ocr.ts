// Reading scanned PDF pages (images with no text) in the page itself, before upload: pdf.js
// finds the pages without text and draws them, tesseract.js reads them. The images never
// leave this computer; the first use downloads the text-recognition model (about 10 MB, then
// cached by the browser). The recognized text is sent with the file, and the server uses it
// for those pages (lib/documentText.ts). Browser only.

// A page with fewer characters of text than this is treated as an image (as on the server).
const IMAGE_PAGE_CHARS = 20;
// At most this many pages are read, so a large scanned book does not run for many minutes.
export const MAX_OCR_PAGES = 40;
// Pages are drawn at this scale for recognition (about 150-200 dpi for a normal page).
const RENDER_SCALE = 2;

export type OcrProgress =
  | { step: "checking" }
  | { step: "loading" }
  | { step: "reading"; page: number; done: number; total: number };

export interface OcrResult {
  // Text read from each scanned page, by page number.
  pages: Record<number, string>;
  // Scanned pages left unread because of MAX_OCR_PAGES.
  skipped: number[];
}

/** Reads the scanned pages of a PDF. Returns no pages when every page has text. */
export async function readScannedPages(file: File, onProgress?: (progress: OcrProgress) => void): Promise<OcrResult> {
  onProgress?.({ step: "checking" });
  const pdfjs = await import("pdfjs-dist");
  // Served as a static file (public/), the same version as the package: bundling it breaks the build.
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  try {
    const scanned: number[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const content = await (await pdf.getPage(n)).getTextContent();
      const text = content.items.map(item => ("str" in item ? item.str : "")).join("");
      if (text.replace(/\s/g, "").length < IMAGE_PAGE_CHARS) scanned.push(n);
    }
    if (!scanned.length) return { pages: {}, skipped: [] };

    const toRead = scanned.slice(0, MAX_OCR_PAGES);
    onProgress?.({ step: "loading" });
    const { createWorker } = await import("tesseract.js");
    const worker = await createWorker("eng");
    try {
      const pages: Record<number, string> = {};
      for (let i = 0; i < toRead.length; i++) {
        onProgress?.({ step: "reading", page: toRead[i], done: i, total: toRead.length });
        const page = await pdf.getPage(toRead[i]);
        const viewport = page.getViewport({ scale: RENDER_SCALE });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext("2d");
        if (!context) continue;
        await page.render({ canvasContext: context, viewport }).promise;
        const { data } = await worker.recognize(canvas);
        const text = data.text.trim();
        if (text) pages[toRead[i]] = text;
        canvas.width = canvas.height = 0;
      }
      return { pages, skipped: scanned.slice(MAX_OCR_PAGES) };
    } finally {
      await worker.terminate();
    }
  } finally {
    await pdf.destroy();
  }
}
