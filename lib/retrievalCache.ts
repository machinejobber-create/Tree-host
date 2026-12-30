import { ragOrchestrator, type RAGResponse, type SourceKeys } from './agents/ragOrchestrator';
import { findLastQuestion } from './questionDetection';
import { hashKey } from './requestKeys';

// Retrieval results for a given recent conversation window. Filled early by prefetch
// requests while the interviewer is still speaking, and reused by the answer and by
// "Go ahead", so the ~2-5 s document search is usually done before it is needed.
const CACHE_MS = 5 * 60_000;
const MAX_ENTRIES = 100;

const shared = globalThis as typeof globalThis & {
  __retrievalCache?: Map<string, { at: number; result: Promise<RAGResponse> }>;
};
const cache = (shared.__retrievalCache ??= new Map());

/** Search for the recent turn, reusing a search already started for the same window and session. */
export function cachedRetrieval(transcript: string, recent: string, sources: SourceKeys, onUsage?: (usage: NonNullable<RAGResponse["usage"]>) => Promise<void>): Promise<RAGResponse> {
  const now = Date.now();
  cache.forEach((entry, key) => { if (now - entry.at > CACHE_MS) cache.delete(key); });
  // Keyed by session (and keys) too, so one session never gets another's documents.
  const key = `${sources.docs?.id ?? '-'}|${sources.tavily ? hashKey(sources.tavily) : '-'}|${sources.rerank ? 'rerank' : '-'}|${recent}`;
  const hit = cache.get(key);
  if (hit) return hit.result;
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  // The question is derived from the window itself so prefetch and answer share one key.
  const result = ragOrchestrator.processTranscript(transcript, {
    recent,
    question: findLastQuestion(recent) ?? undefined,
  }, sources).then(async response => {
    if (response.usage) await onUsage?.(response.usage);
    return response;
  });
  cache.set(key, { at: now, result });
  result.catch(() => cache.delete(key));
  return result;
}
