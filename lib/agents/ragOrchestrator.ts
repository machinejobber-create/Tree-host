import { chunkId, fetchChunks, joinChunks, searchDocuments, type DocumentChunk } from '../documentStore';
import { webSearchAgent } from './simpleWebSearchAgent';
import { sourceTitle } from '../retrieval/labels';
import { rerankHits } from '../retrieval/rerank';
import { findLastQuestion, stripTimestamps, textBefore } from '../questionDetection';
import type { DocScope } from '../requestKeys';

/** The customer's own sources for one request (keys from their Settings). */
export interface SourceKeys {
  // The session's documents; null without a Pinecone key.
  docs: DocScope | null;
  tavily?: string;
  // Re-rank the search results with Pinecone's re-ranking model (Settings).
  rerank?: boolean;
}

export interface Citation {
  source: string;
  content: string;
  url?: string;
  score: number;
  page?: number;
  startPage?: number;
  endPage?: number;
  filename?: string;
  sourceType: 'pdf' | 'document' | 'web';
  contextSnippet?: string;
  pageRange?: string;
}

export interface RAGResponse {
  // What the interviewer said most recently (about the last 30 seconds).
  recent: string;
  // The newest question in that turn, if one was detected; a hint, not the only focus.
  question: string | null;
  // Numbered source blocks for the prompt; empty when nothing relevant was found.
  context: string;
  citations: Citation[];
  sourceKind: 'documents' | 'web' | 'none';
  rankedChunkIds?: string[];
  // What the search used: embedding tokens (about 4 characters each) and Tavily searches.
  usage?: { embedTokens: number; webSearches: number };
}

function envNumber(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// Cosine similarity below this is treated as unrelated to the question.
const MIN_SCORE = envNumber('RAG_MIN_SCORE', 0.25);
// Also unrelated: a passage scoring less than this share of the best passage's score. When
// one passage clearly answers the question, weak extras stay out of the prompt.
const RELATIVE_SCORE = Math.min(1, envNumber('RAG_RELATIVE_SCORE', 0.5));
// With re-ranking, a re-ranker score (0-1) below this is unrelated to the question.
const RERANK_MIN_SCORE = envNumber('RAG_RERANK_MIN_SCORE', 0.02);
// The best passages above the relevance cutoff (MIN_SCORE) that the relative cutoff never removes.
const ALWAYS_KEPT = 3;
// Upper bound on document text sent to the model per question.
export const MAX_CONTEXT_CHARS = envNumber('RAG_MAX_CONTEXT_CHARS', 48_948);
// Keeps one long source from crowding out the others.
const MAX_SECTION_CHARS = Math.min(30_000, MAX_CONTEXT_CHARS);
// Allow enough overlapping chunks for about ten pages when the joined text fits.
const FULL_DOCUMENT_CHUNKS = envNumber('RAG_FULL_DOCUMENT_CHUNKS', 30);
const TOP_K = 8;

// Open questions about the whole person, answered from several parts of the documents.
const BROAD = /\b(about yourself|yourself|your background|your resume|your cv|your career|your experience overall|walk me through your|introduce yourself|your strengths?|your weakness(es)?)\b/i;

const PERSONAL = /\b(you|your|yours|yourself|resume|cv|background|experience|project|projects|strength|weakness|career|achievement|worked|role|team|hire)\b/i;


function lastWords(text: string, count: number) {
  const words = text.split(/\s+/);
  return words.slice(-count).join(' ');
}

// Fallback size of the "recent turn" when the client sends no time-based window (typed text).
const RECENT_FALLBACK_WORDS = 90;

/** The interviewer's latest turn: text after the last INTERVIEWER label, else the last words. */
export function recentTurn(transcript: string): string {
  const text = stripTimestamps(transcript);
  const parts = text.split(/\s*---\s*(INTERVIEWER|ME)\s*---\s*/);
  for (let i = parts.length - 2; i >= 1; i -= 2) {
    if (parts[i] === 'INTERVIEWER' && parts[i + 1].trim()) return lastWords(parts[i + 1].trim(), RECENT_FALLBACK_WORDS);
  }
  return lastWords(text, RECENT_FALLBACK_WORDS);
}

// Words that point back to something said earlier.
const REFERS_BACK = /\b(that|this|it|its|those|these|them|there|more|elaborate|expand|example|deeper|further|why|how so)\b/i;
// Words of conversation before a follow-up that are searched with it.
const FOLLOW_UP_CONTEXT_WORDS = 50;

/**
 * For a short turn that refers back to what was said before it, a search query made of the
 * end of the earlier conversation plus the turn itself; otherwise null.
 */
export function followUpQuery(transcript: string, recent: string, question: string | null): string | null {
  const focus = (question ?? recent).trim();
  const words = focus.split(/\s+/).filter(Boolean).length;
  if (!words || words > 15 || (words > 6 && !REFERS_BACK.test(focus))) return null;
  const before = textBefore(stripTimestamps(transcript), recent);
  const context = before?.replace(/\s*---\s*(INTERVIEWER|ME)\s*---\s*/g, ' ').trim();
  return context ? `${lastWords(context, FOLLOW_UP_CONTEXT_WORDS)} ${focus}` : null;
}

interface Section {
  filename: string;
  text: string;
  score: number;
  snippet: string;
  startPage?: number;
  endPage?: number;
  paged: boolean;
  fullDocument: boolean;
  // The section path of the passage that matched best, and the kind of document.
  section?: string;
  docType?: string;
}

function pageRange(startPage?: number, endPage?: number) {
  if (!startPage) return undefined;
  return endPage && endPage !== startPage ? `Pages ${startPage}-${endPage}` : `Page ${startPage}`;
}

function spanOf(chunks: DocumentChunk[]) {
  const starts = chunks.map(c => c.startPage).filter((p): p is number => p !== undefined);
  const ends = chunks.map(c => c.endPage).filter((p): p is number => p !== undefined);
  return {
    startPage: starts.length ? Math.min(...starts) : undefined,
    endPage: ends.length ? Math.max(...ends) : undefined,
  };
}

async function buildSections(scope: DocScope, hits: DocumentChunk[]): Promise<Section[]> {
  const byFile = new Map<string, DocumentChunk[]>();
  for (const hit of hits) byFile.set(hit.filename, [...(byFile.get(hit.filename) ?? []), hit]);

  const sections: Section[] = [];
  for (const [filename, fileHits] of Array.from(byFile)) {
    const best = fileHits[0];
    const count = best.chunkCount;
    if (count === undefined) {
      // Legacy upload: no neighbours or ordering, use matched text as-is.
      for (const hit of fileHits) {
        sections.push({ filename, text: hit.content, score: hit.score, snippet: hit.content, paged: false, fullDocument: false, docType: hit.docType });
      }
      continue;
    }

    // Each hit widened by one chunk on each side, overlapping windows merged.
    const hitWindows = () => fileHits
      .filter(h => h.chunkIndex !== undefined)
      .map(h => [Math.max(0, h.chunkIndex! - 1), Math.min(count - 1, h.chunkIndex! + 1)] as [number, number])
      .sort((a, b) => a[0] - b[0])
      .reduce<[number, number][]>((merged, range) => {
        const last = merged[merged.length - 1];
        if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]);
        else merged.push([...range]);
        return merged;
      }, []);
    const idsOf = (ranges: [number, number][]) =>
      ranges.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => chunkId(filename, from + i)));

    // A short document (a resume) is included whole when it fits in one source block.
    // Otherwise only its first part would fit, and the matching parts later in it would be
    // lost, so it is treated like a long document: the parts around each hit.
    let ranges: [number, number][];
    let fullDocument = false;
    let fetched: Map<string, DocumentChunk>;
    if (count <= FULL_DOCUMENT_CHUNKS) {
      const ids = idsOf([[0, count - 1]]);
      fetched = await fetchChunks(scope, ids);
      const all = ids.map(id => fetched.get(id)).filter((c): c is DocumentChunk => !!c);
      fullDocument = all.length === count && joinChunks(all).length <= MAX_SECTION_CHARS;
      ranges = fullDocument ? [[0, count - 1]] : hitWindows();
    } else {
      ranges = hitWindows();
      fetched = await fetchChunks(scope, idsOf(ranges));
    }
    for (const [from, to] of ranges) {
      const chunks = Array.from({ length: to - from + 1 }, (_, i) => fetched.get(chunkId(filename, from + i)))
        .filter((c): c is DocumentChunk => !!c);
      if (!chunks.length) continue;
      const inRange = fileHits.filter(h => h.chunkIndex !== undefined && h.chunkIndex >= from && h.chunkIndex <= to);
      const top = inRange[0] ?? best;
      sections.push({
        filename,
        text: joinChunks(chunks),
        score: top.score,
        snippet: top.content,
        ...spanOf(chunks),
        paged: top.paged,
        fullDocument,
        section: fullDocument ? undefined : top.section,
        docType: top.docType,
      });
    }
  }
  return sections.sort((a, b) => b.score - a.score);
}

function documentSourceType(section: Section): Citation['sourceType'] {
  return /\.pdf$/i.test(section.filename) ? 'pdf' : 'document';
}

class RAGOrchestrator {
  /**
   * Retrieves sources for the interviewer's recent turn as a whole.
   * `recent` is the client's time-based window (captions from about the last 30 seconds);
   * `question` is the newest question it detected. Both are optional.
   */
  async processTranscript(transcript: string, hints: { recent?: string; question?: string }, sources: SourceKeys): Promise<RAGResponse> {
    const recent = stripTimestamps(hints.recent?.trim() || '') || recentTurn(transcript);
    const question = hints.question?.trim() || findLastQuestion(recent);
    // A follow-up ("Why that one?", "Can you elaborate?") names no topic, so it is also
    // searched together with what was said just before it.
    const followUp = followUpQuery(transcript, recent, question);
    const usage = { embedTokens: 0, webSearches: 0 };
    try {
      // Search with the whole recent turn and, separately, the newest question,
      // so multi-part turns and short direct questions both retrieve well.
      const queries = Array.from(new Set([recent, question, followUp].filter((q): q is string => !!q?.trim())));
      if (sources.docs) usage.embedTokens = queries.reduce((total, q) => total + Math.ceil(q.length / 4), 0);
      const t0 = Date.now();
      const results = sources.docs ? await searchDocuments(sources.docs, queries, TOP_K) : [];
      const t1 = Date.now();
      const best = new Map<string, DocumentChunk>();
      for (const hit of results.flat()) {
        if (!best.has(hit.id) || best.get(hit.id)!.score < hit.score) best.set(hit.id, hit);
      }
      const searched = Array.from(best.values()).sort((a, b) => b.score - a.score);
      // Optional (Settings): the re-ranker reads the turn with each passage and reorders them;
      // its scores (0-1) then decide relevance. Without it, or when it fails, search's own order.
      const reranked = sources.rerank && sources.docs && searched.length > 1
        ? await rerankHits(sources.docs.apiKey, followUp ?? recent, searched)
        : null;
      const hits = reranked ?? searched;
      const minScore = reranked ? RERANK_MIN_SCORE : MIN_SCORE;
      const personal = PERSONAL.test(question ?? recent) || (!!followUp && PERSONAL.test(followUp));

      // The best few passages always count; below them, the relative cutoff trims weak extras.
      // Broad questions ("tell me about yourself") draw on many passages: no relative cutoff.
      const broad = BROAD.test(question ?? recent);
      const relativeCutoff = broad ? 0 : (hits[0]?.score ?? 0) * RELATIVE_SCORE;
      let relevant = hits.filter((h, i) => h.score >= minScore && (i < ALWAYS_KEPT || h.score >= relativeCutoff));
      // Questions about the candidate should always use their documents, even on weak matches.
      if (!relevant.length && personal) relevant = hits.slice(0, 4);
      if (relevant.length) {
        const sections = await buildSections(sources.docs!, relevant);
        console.log(`[retrieval] search ${t1 - t0} ms, passages ${Date.now() - t1} ms`);
        return { recent, question, ...this.formatSections(sections), rankedChunkIds: relevant.map(hit => hit.id), sourceKind: 'documents', usage };
      }

      // Public web results cannot describe the candidate, so only use them for general questions.
      if (!personal) {
        if (sources.tavily) usage.webSearches = 1;
        const web = await webSearchAgent.searchWeb(followUp ? lastWords(followUp, 40) : question ?? lastWords(recent, 40), 3, sources.tavily);
        if (web.results.length) {
          return {
            recent,
            question,
            context: web.results.map((r, i) => `[Source ${i + 1}] ${r.title} (${r.link})\n${r.snippet}`).join('\n\n'),
            citations: web.results.map(r => ({
              source: r.source,
              filename: r.title,
              content: r.snippet,
              contextSnippet: r.snippet.slice(0, 220),
              url: r.link,
              score: r.score,
              sourceType: 'web' as const,
            })),
            sourceKind: 'web',
            usage,
          };
        }
      }
    } catch (error) {
      console.error('Retrieval failed:', error instanceof Error ? error.message : error);
    }
    return { recent, question, context: '', citations: [], sourceKind: 'none', usage };
  }

  private formatSections(sections: Section[]) {
    const blocks: string[] = [];
    const citations: Citation[] = [];
    let remaining = MAX_CONTEXT_CHARS;
    for (const section of sections) {
      if (remaining < 300) break;
      const limit = Math.min(remaining, MAX_SECTION_CHARS);
      const cut = section.text.length > limit;
      const text = cut ? `${section.text.slice(0, limit)} …` : section.text;
      remaining -= text.length;
      const range = pageRange(section.startPage, section.endPage);
      const n = blocks.length + 1;
      // "Complete" tells the model that what is missing here is not in the document, so it
      // is only said when the whole document is really shown.
      const title = sourceTitle({
        filename: section.filename, docType: section.docType, section: section.section, pages: range,
        completeness: cut ? 'excerpt' : section.fullDocument ? 'complete' : undefined,
      });
      blocks.push(`[Source ${n}] ${title}\n${text}`);
      citations.push({
        source: section.filename,
        filename: section.filename,
        content: text,
        contextSnippet: section.snippet.slice(0, 220) + (section.snippet.length > 220 ? '…' : ''),
        score: section.score,
        sourceType: documentSourceType(section),
        page: section.paged ? section.startPage : undefined,
        startPage: section.paged ? section.startPage : undefined,
        endPage: section.paged ? section.endPage : undefined,
        pageRange: section.paged ? range : undefined,
      });
    }
    return { context: blocks.join('\n\n'), citations };
  }
}

export const ragOrchestrator = new RAGOrchestrator();
