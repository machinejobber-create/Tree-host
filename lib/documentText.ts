import { convertToHtml, extractRawText } from 'mammoth';
import { safePdfParse } from './safePdfParse';
import { cleanPdfPages, guessDocumentType, htmlToText, imagePages, type UploadType } from './retrieval/documentClean';

export class DocumentInputError extends Error {}

export interface ExtractedDocument {
  extension: 'pdf' | 'txt' | 'docx';
  text: string;
  // One entry per PDF page; a single entry for formats without pages.
  pages: string[];
  paged: boolean;
  // A first guess at what the document is (resume, job description, notes).
  type: UploadType;
  // PDF pages that are images with no readable text (scanned), which were skipped.
  imagePages: number[];
  // Scanned pages whose text was read by OCR in the page before upload (lib/ocr.ts).
  ocrPages: number[];
}

// Most text accepted for one page read by OCR.
const MAX_OCR_PAGE_CHARS = 20_000;

/**
 * Text read by OCR for scanned pages, from the upload form ({"3": "page text", ...}); only
 * whole page numbers and text up to MAX_OCR_PAGE_CHARS. Anything else is ignored.
 */
export function parseOcrPages(raw: unknown): Record<number, string> {
  if (typeof raw !== 'string' || raw.length > 2_000_000) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  const pages: Record<number, string> = {};
  if (!data || typeof data !== 'object') return pages;
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    const page = Number(key);
    if (Number.isInteger(page) && page >= 1 && page <= 5000 && typeof value === 'string' && value.trim()) {
      pages[page] = value.trim().slice(0, MAX_OCR_PAGE_CHARS);
    }
  }
  return pages;
}

/** Word text with its headings, bullets and tables; the plain text if that fails. */
async function readDocx(buffer: Buffer) {
  try {
    const text = htmlToText((await convertToHtml({ buffer })).value);
    if (text.trim()) return text;
  } catch {
    // Fall back to plain text below.
  }
  return (await extractRawText({ buffer })).value;
}

/** The document's text; `ocr` fills PDF pages that have no text of their own (scanned pages). */
export async function extractDocumentText(file: File, ocr: Record<number, string> = {}): Promise<ExtractedDocument> {
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (extension !== 'pdf' && extension !== 'txt' && extension !== 'docx') {
    throw new DocumentInputError('Choose a PDF, TXT, or DOCX file.');
  }
  if (file.size > 10 * 1024 * 1024) throw new DocumentInputError('Files must be 10 MB or smaller.');
  const buffer = Buffer.from(await file.arrayBuffer());
  let pages: string[];
  try {
    if (extension === 'pdf') pages = cleanPdfPages((await safePdfParse(buffer)).pages);
    else if (extension === 'docx') pages = [await readDocx(buffer)];
    else pages = [new TextDecoder('utf-8', { fatal: true }).decode(buffer)];
  } catch {
    throw new DocumentInputError(`Could not read this ${extension.toUpperCase()} file. Check that it is valid${extension === 'txt' ? ' UTF-8 text' : ' and not password-protected'}.`);
  }
  // Scanned pages read by OCR in the page before upload: only pages without text of their own.
  const empty = new Set(extension === 'pdf' ? imagePages(pages) : []);
  const ocrPages = Object.keys(ocr).map(Number).filter(n => empty.has(n) && n <= pages.length).sort((a, b) => a - b);
  for (const n of ocrPages) pages[n - 1] = ocr[n];
  const text = pages.join('\n\n');
  if (!text.trim()) {
    throw new DocumentInputError(extension === 'pdf'
      ? 'This PDF has no readable text: its pages look like scanned images. Export it as a text PDF, or run OCR on it first.'
      : 'This document contains no readable text.');
  }
  return {
    extension,
    text,
    pages,
    paged: extension === 'pdf',
    type: guessDocumentType(file.name, text),
    imagePages: extension === 'pdf' ? imagePages(pages) : [],
    ocrPages,
  };
}
