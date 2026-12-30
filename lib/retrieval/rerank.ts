import type { DocumentChunk } from '../documentStore';
import { getPinecone } from '../embeddings';
import { redact } from '../requestKeys';
import { embeddingText } from './chunking';

// Optional second pass (Settings → Pinecone → Re-rank): the best passages found by search are
// scored again by Pinecone's re-ranking model, which reads the question and each passage
// together instead of comparing two separate embeddings. Often more precise on long material;
// costs one Pinecone request and about 0.2-0.5 s per answer. On any failure, search keeps its
// own order.

export const RERANK_MODEL = 'bge-reranker-v2-m3';
// How many of the best search results are re-ranked.
export const RERANK_CANDIDATES = 20;
const RERANK_TIMEOUT_MS = 3000;

/**
 * The hits in the re-ranker's order, each with the re-ranker's score (0-1); null when the
 * re-ranker could not be used (the caller keeps its own order).
 */
export async function rerankHits(apiKey: string, query: string, hits: DocumentChunk[]): Promise<DocumentChunk[] | null> {
  const candidates = hits.slice(0, RERANK_CANDIDATES);
  if (candidates.length < 2 || !query.trim()) return null;
  const started = Date.now();
  try {
    const request = getPinecone(apiKey).inference.rerank(
      RERANK_MODEL,
      query,
      candidates.map(hit => embeddingText(hit.filename, hit.section, hit.content)),
      { returnDocuments: false, parameters: { truncate: 'END' } },
    );
    const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), RERANK_TIMEOUT_MS));
    const result = await Promise.race([request, timeout]);
    if (!result?.data?.length) return null;
    const reranked = result.data
      .filter(item => typeof item.index === 'number' && candidates[item.index])
      .map(item => ({ ...candidates[item.index], score: item.score }));
    console.log(`[retrieval] re-ranked ${candidates.length} passages in ${Date.now() - started} ms`);
    return reranked.length ? reranked : null;
  } catch (error) {
    console.warn('[retrieval] re-ranking skipped:', error instanceof Error ? redact(error.message, apiKey) : error);
    return null;
  }
}
