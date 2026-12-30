// Cleaner text from uploaded files, keeping the structure search and the study rely on:
// headings, bullets and tables from Word files; PDF pages without repeated headers, footers,
// page numbers or words split across lines. Also: which pages are images (scanned), and what
// kind of document it is. Pure functions.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

function decode(text: string) {
  return text
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, name: string) => ENTITIES[name])
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
}

const inline = (html: string) => decode(html.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

/**
 * Word document HTML (from mammoth) as text with its structure: headings as "# Title" (main)
 * or "## Title" (sub), list items as "- item", table rows as "cell | cell", paragraphs
 * separated by blank lines.
 */
export function htmlToText(html: string): string {
  const blocks: string[] = [];
  const pattern = /<(h[1-6]|p|li|tr)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  for (const match of Array.from(html.matchAll(pattern))) {
    const tag = match[1].toLowerCase();
    if (tag === "tr") {
      const cells = Array.from(match[2].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)).map(cell => inline(cell[1])).filter(Boolean);
      if (cells.length) blocks.push(cells.join(" | "));
      continue;
    }
    // A paragraph inside a list item or table cell is already part of that block.
    const text = inline(match[2]);
    if (!text) continue;
    if (tag === "li") blocks.push(`- ${text}`);
    else if (tag === "h1" || tag === "h2") blocks.push(`\n# ${text}\n`);
    else if (tag.startsWith("h")) blocks.push(`\n## ${text}\n`);
    else blocks.push(`\n${text}\n`);
  }
  // Tags nested in list items and cells (<li><p>..</p></li>) would be read twice; the pattern
  // above is non-greedy per tag, so remove exact repeats that follow each other.
  const lines = blocks.join("\n").split("\n");
  return lines.filter((line, i) => !line.trim() || line.replace(/^- /, "") !== lines[i - 1]?.replace(/^- /, "")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const PAGE_NUMBER = /^\s*(page\s*)?\d{1,4}(\s*(of|\/)\s*\d{1,4})?\s*$/i;

/**
 * PDF pages without what repeats on every page (running headers and footers, page numbers)
 * and with words split across lines rejoined ("engin-\neering" -> "engineering").
 */
export function cleanPdfPages(pages: string[]): string[] {
  const edgeLines = (page: string) => {
    const lines = page.split("\n").map(l => l.trim()).filter(Boolean);
    return [...lines.slice(0, 2), ...lines.slice(-2)];
  };
  // A line at the top or bottom of at least half the pages (and 3 or more) repeats.
  const counts = new Map<string, number>();
  for (const page of pages) for (const line of Array.from(new Set(edgeLines(page)))) counts.set(line, (counts.get(line) ?? 0) + 1);
  const repeated = new Set(Array.from(counts).filter(([line, n]) => pages.length >= 3 && n >= Math.max(3, pages.length / 2) && line.length < 120).map(([line]) => line));
  return pages.map(page => {
    const lines = page.split("\n");
    const edges = new Set(edgeLines(page));
    return lines
      .filter(line => !(edges.has(line.trim()) && (repeated.has(line.trim()) || PAGE_NUMBER.test(line))))
      .join("\n")
      .replace(/([a-z])-\n([a-z])/g, "$1$2");
  });
}

/** Pages with (almost) no text: usually scanned images, which need OCR to be read. */
export function imagePages(pages: string[]): number[] {
  return pages.map((page, i) => (page.replace(/\s/g, "").length < 20 ? i + 1 : 0)).filter(Boolean);
}

export type UploadType = "resume" | "job_description" | "notes";

const JOB_SIGNS = /\b(requirements|responsibilities|qualifications|what you will do|what you'll do|we are looking for|we're looking for|about the role|the role|nice to have|what we offer|benefits|you will|apply)\b/gi;
const RESUME_SIGNS = /\b(experience|education|skills|certifications?|projects|summary|employment|work history)\b/gi;

/** A first guess at what the document is, from its name and words (the study refines it). */
export function guessDocumentType(filename: string, text: string): UploadType {
  const name = filename.toLowerCase();
  if (/\b(cv|resume|résumé)\b|lebenslauf/.test(name.replace(/[_-]/g, " "))) return "resume";
  if (/\b(jd|job|position|vacancy|role|posting)\b/.test(name.replace(/[_.-]/g, " "))) return "job_description";
  const head = text.slice(0, 6000);
  const job = new Set((head.match(JOB_SIGNS) ?? []).map(s => s.toLowerCase())).size;
  const resume = new Set((head.match(RESUME_SIGNS) ?? []).map(s => s.toLowerCase())).size;
  const contact = /@[a-z0-9-]+\.[a-z]{2,}|\+?\d[\d\s().-]{7,}\d/i.test(head.slice(0, 600));
  if (job >= 3 && job > resume) return "job_description";
  if (resume >= 3 && (contact || resume > job)) return "resume";
  return "notes";
}
