import type { DocumentChunk } from '../documentStore';
import { embeddingText } from './chunking';
import { buildKeywordIndex, correctQuery, keywordScores, type KeywordIndex } from './keywords';

// Ranking of a session's passages against search queries, on the in-memory copy of the
// library. Pure functions (no Pinecone), so the evaluation in tests/eval runs the same code.
//
// Hybrid: a passage's score is its embedding similarity plus a bonus for matching the query's
// exact words (BM25, relative to the best keyword match of that query). Meaning still
// decides most of the order; the bonus lifts passages that name the exact technology,
// company or term asked about, which embeddings alone can rank too low. The score stays on the
// similarity scale, so the relevance cutoffs keep their meaning.

export interface RankEntry {
  chunk: DocumentChunk;
  values: number[];
  norm: number;
}

function envNumber(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

// Largest keyword bonus (for the passage with the best keyword match). 0 turns keywords off.
const KEYWORD_WEIGHT = envNumber('RAG_KEYWORD_WEIGHT', 0.15);

export function vectorNorm(values: number[]) {
  return Math.sqrt(values.reduce((sum, v) => sum + v * v, 0)) || 1;
}

export function rankEntry(chunk: DocumentChunk, values: number[]): RankEntry {
  return { chunk, values, norm: vectorNorm(values) };
}

function cosine(query: number[], queryNorm: number, entry: RankEntry) {
  let dot = 0;
  for (let i = 0; i < query.length; i++) dot += query[i] * entry.values[i];
  return dot / (queryNorm * entry.norm);
}

// One keyword index per loaded library (a new library array is built after every upload).
const indexes = new WeakMap<RankEntry[], KeywordIndex>();

function keywordIndex(entries: RankEntry[]) {
  let index = indexes.get(entries);
  if (!index) {
    index = buildKeywordIndex(entries.map(e => embeddingText(e.chunk.filename, e.chunk.section, e.chunk.content)));
    indexes.set(entries, index);
  }
  return index;
}

/**
 * The queries as they are searched: misheard words corrected against the documents' own
 * vocabulary ("cube ernetes" -> "... kubernetes"). Needs the loaded library; the same
 * queries when it is not loaded yet.
 */
export function prepareQueries(entries: RankEntry[] | null | undefined, queries: string[]): string[] {
  if (!entries?.length) return queries;
  const { vocabulary } = keywordIndex(entries);
  return queries.map(query => correctQuery(query, vocabulary));
}

// Questions about the role or the company, and questions about the candidate's own experience.
const ABOUT_JOB = /\b(why (do you want|would you like|are you interested|join|us\b)|why (our|this) (company|team|role|job|position)|what do you know about|about (our|the) (company|team|product)|our (company|team|product|platform|customers|merchants|users|mission)|this (role|position|job) (involves|requires|needs)|the role (involves|requires|needs)|requirements|responsibilities|what (we|the role|the job) (need|require))/i;
const ABOUT_EXPERIENCE = /\b(tell me about a time|have you (ever|worked|used|built|led|handled|done)|your experience|did you|you (built|led|worked|used|handled|designed|managed|did)|walk me through (your|the|a|how)|describe (a|your|the) (time|situation|project|experience))/i;
// Score added or removed by the kind of question and of document; small, so it only settles close calls.
const ROUTE_BONUS = envNumber('RAG_ROUTE_BONUS', 0.05);
// A passage sharing this much of its words with a better-ranked one adds nothing new.
const DUPLICATE_OVERLAP = 0.8;

/** Bonus for a document type given the question: the job description for questions about the role, never for experience. */
export function routeBonus(query: string, docType: string | undefined) {
  if (!ROUTE_BONUS || !docType) return 0;
  const aboutJob = ABOUT_JOB.test(query);
  const aboutExperience = !aboutJob && ABOUT_EXPERIENCE.test(query);
  if (docType === 'job_description') return aboutJob ? ROUTE_BONUS : aboutExperience ? -ROUTE_BONUS : 0;
  if (docType === 'study' && aboutExperience) return ROUTE_BONUS / 2;
  return 0;
}

function overlap(a: Map<string, number>, b: Map<string, number>) {
  if (!a.size || !b.size) return 0;
  // Words in common out of all their words (Jaccard): high only for near-identical passages,
  // not for a short passage that a long one happens to contain.
  let shared = 0;
  for (const word of Array.from(a.keys())) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared);
}

/**
 * Searches the in-memory library: for each query (and its embedding), the `topK` best
 * passages, best first, with their scores. The app and the evaluation both call this.
 * Near-duplicates of a better passage (the same text uploaded twice, a cover letter
 * repeating the resume) are skipped so the results cover more of the material.
 */
export function searchLibrary(entries: RankEntry[], queries: string[], queryVectors: number[][], topK: number): DocumentChunk[][] {
  const index = keywordIndex(entries);
  return queryVectors.map((vector, q) => {
    const norm = vectorNorm(vector);
    const query = queries[q] ?? '';
    const keywords = KEYWORD_WEIGHT > 0 && query ? keywordScores(index, query) : null;
    const bestKeyword = keywords ? Math.max(0, ...keywords) : 0;
    const ranked = entries
      .map((entry, i) => ({
        entry,
        i,
        score: cosine(vector, norm, entry)
          + (bestKeyword > 0 ? KEYWORD_WEIGHT * keywords![i] / bestKeyword : 0)
          + routeBonus(query, entry.chunk.docType),
      }))
      .sort((a, b) => b.score - a.score);
    const chosen: typeof ranked = [];
    for (const candidate of ranked) {
      if (chosen.length >= topK) break;
      const words = index.docs[candidate.i];
      if (chosen.some(c => overlap(index.docs[c.i], words) >= DUPLICATE_OVERLAP)) continue;
      chosen.push(candidate);
    }
    return chosen.map(({ entry, score }) => ({ ...entry.chunk, score }));
  });
}
