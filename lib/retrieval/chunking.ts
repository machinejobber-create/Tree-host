// Splits a document into passages for search, following its sections.
//
// Headings are found in the text: level 1 = an ALL-CAPS title ("EXPERIENCE") or "# Title";
// level 2 = an entry such as a job or project ("Northwind Payments - Senior Engineer
// (2021 - 2024)", "1. Card settlement rewrite", "## Title"). Each level-2 entry (with the text
// under it) is one unit, so a job or project is never cut in half when it fits in a passage
// (CHUNK_WORDS). Longer units are split with overlap; small neighbouring units are packed
// together. Every passage records its section path ("Experience › Northwind Payments - ..."),
// which is embedded with it (embeddingText) so a passage is found, and understood, together
// with the job, project or section it belongs to. Text without headings is split exactly as
// before: 220-word passages overlapping by 40 words.

export const CHUNK_WORDS = 220;
export const OVERLAP_WORDS = 40;
// A unit smaller than this is packed together with the next unit of the same section.
const MIN_WORDS = 60;
const SMALL_PAIR_WORDS = 120;
// A title line this short before any section ("PROJECT NOTES - Daniel Okafor") joins the next unit.
const PREAMBLE_WORDS = 15;
// Entries smaller than this (a certification, a degree) are packed with the next entry.
const TINY_ENTRY_WORDS = 15;
// Version of the passage format, stored with each passage.
export const CHUNK_FORMAT = 2;

// An extracted document (lib/documentText.ts); only its pages are used here.
export interface ChunkSource {
  pages: string[];
}

export interface Chunk {
  text: string;
  startPage: number;
  endPage: number;
  // Leading words repeated from the previous passage.
  overlap: number;
  // Section path, e.g. "Experience › Northwind Payments - Senior Backend Engineer (2021 - 2024)"; "" when none.
  section: string;
}

interface Word { word: string; page: number }
// `titled`: the entry came from a paragraph title ("Salary expectations"), so a sibling title may follow.
interface Unit { top: string; entry: string; words: Word[]; titled?: boolean }

const BULLET = /^\s*([-•*▪●◦–]|\d+[.)]\s+\S+[^.]*\.\s)/;

function letters(text: string) {
  return text.replace(/[^A-Za-z]/g, "");
}

function titleCase(text: string) {
  return text.toLowerCase().replace(/(^|[\s/&(-])([a-z])/g, (_, before: string, c: string) => before + c.toUpperCase());
}

/** 1 for a section title, 2 for an entry (job, project, degree), 0 for ordinary text. */
export function headingLevel(line: string): 0 | 1 | 2 {
  const text = line.trim();
  if (!text || text.length > 120) return 0;
  if (/^#\s+\S/.test(text)) return 1;
  if (/^#{2,3}\s+\S/.test(text)) return 2;
  if (/^[-•*▪●◦–]\s/.test(text)) return 0;
  if (/[.,;:!?]$/.test(text)) return 0;
  const words = text.split(/\s+/).length;
  const caps = letters(text);
  if (caps.length >= 3 && words <= 6 && text.length <= 60 && caps.replace(/[^A-Z]/g, "").length / caps.length >= 0.8) return 1;
  if (/^\d{1,2}[.)]\s+\S/.test(text) && words <= 14) return 2;
  const dated = /\b(19|20)\d{2}\b/.test(text) || /\b(present|current)\b/i.test(text);
  if (dated && words <= 16 && /\s[-–—|]\s|\(.*\)|,/.test(text)) return 2;
  return 0;
}

function cleanHeading(line: string, level: number) {
  const text = line.trim().replace(/^#+\s+/, "");
  return level === 1 && letters(text) === letters(text).toUpperCase() ? titleCase(text) : text;
}

function units(doc: ChunkSource): Unit[] {
  const result: Unit[] = [];
  let top = "";
  let current: Unit = { top, entry: "", words: [] };
  const push = () => { if (current.words.length) result.push(current); };
  doc.pages.forEach((pageText, pageIndex) => {
    const lines = pageText.split(/\r?\n/);
    lines.forEach((line, i) => {
      let level = BULLET.test(line) ? 0 : headingLevel(line);
      // A short title on its own paragraph ("Salary expectations") starts an entry, but only
      // directly under a section: inside a job or project it stays text ("Challenges").
      let titled = false;
      if (!level && (!current.entry || current.titled) && isParagraphTitle(line, lines[i - 1], lines[i + 1])) {
        level = 2;
        titled = true;
      }
      if (level === 1) {
        push();
        top = cleanHeading(line, 1);
        current = { top, entry: "", words: [] };
        return;
      }
      if (level === 2) {
        push();
        current = { top, entry: cleanHeading(line, 2), words: [], titled };
      }
      // An entry's own line is part of its text ("Northwind Payments - Senior Engineer (2021 - 2024)").
      for (const word of line.split(/\s+/)) if (word) current.words.push({ word, page: pageIndex + 1 });
    });
  });
  push();
  return result;
}

/** A 1-5 word title alone between a blank line and its text (PDF text rarely has blank lines). */
function isParagraphTitle(line: string, before: string | undefined, after: string | undefined) {
  const text = line.trim();
  if (!text || (before !== undefined && before.trim()) || !after?.trim() || headingLevel(after)) return false;
  const words = text.split(/\s+/).length;
  return words <= 5 && /^[A-Z]/.test(text) && !/[.,;:!?]$/.test(text) && !text.includes(":");
}

const pathOf = (unit: Unit) => [unit.top, unit.entry].filter(Boolean).join(" › ");

function joinPaths(group: Unit[]) {
  const paths = Array.from(new Set(group.map(pathOf).filter(Boolean)));
  if (paths.length <= 1) return paths[0] ?? "";
  // Several entries of one section: "Certifications › A · B".
  const tops = Array.from(new Set(group.map(u => u.top)));
  if (tops.length === 1 && tops[0]) return `${tops[0]} › ${group.map(u => u.entry).filter(Boolean).join(" · ")}`;
  return paths.join(" · ");
}

/** Packs small units with their neighbours: within one section, or two short untitled sections. */
function pack(list: Unit[]): Unit[][] {
  const groups: Unit[][] = [];
  for (const unit of list) {
    const group = groups[groups.length - 1];
    const size = group?.reduce((sum, u) => sum + u.words.length, 0) ?? 0;
    // Entries (jobs, projects) stay apart unless tiny, like one-line certifications.
    const sameSection = group && group[0].top === unit.top && group.every(u => u.entry) === !!unit.entry
      && (!unit.entry || size < TINY_ENTRY_WORDS);
    const shortSections = group && group.every(u => !u.entry) && !unit.entry && size + unit.words.length <= SMALL_PAIR_WORDS;
    const preamble = group && size < PREAMBLE_WORDS && group.every(u => !u.top && !u.entry);
    if (group && size < MIN_WORDS && size + unit.words.length <= CHUNK_WORDS && (sameSection || shortSections || preamble)) group.push(unit);
    else groups.push([unit]);
  }
  return groups;
}

function windows(words: Word[], section: string): Chunk[] {
  const chunks: Chunk[] = [];
  for (let start = 0; start < words.length; start += CHUNK_WORDS - OVERLAP_WORDS) {
    const slice = words.slice(start, start + CHUNK_WORDS);
    chunks.push({
      text: slice.map(w => w.word).join(" "),
      startPage: slice[0].page,
      endPage: slice[slice.length - 1].page,
      overlap: start === 0 ? 0 : OVERLAP_WORDS,
      section,
    });
    if (start + CHUNK_WORDS >= words.length) break;
  }
  return chunks;
}

export function chunkDocument<T extends ChunkSource>(doc: T): Chunk[] {
  return pack(units(doc)).flatMap(group => windows(group.flatMap(u => u.words), joinPaths(group)));
}

/** What is embedded for a passage: the document and section it belongs to, then its text. */
export function embeddingText(filename: string, section: string | undefined, text: string) {
  const title = filename.replace(/\.[a-z0-9]+$/i, "");
  return `${title}${section ? ` › ${section}` : ""}\n${text}`;
}
