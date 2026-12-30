// RAG evaluation: how well search finds the passages a good answer needs.
//
//   npm run eval:rag                                  offline (stand-in embedder), compared with the baseline
//   RAG_EVAL_PINECONE_KEY=pc-... npm run eval:rag     with Pinecone's real embedding model (uses your quota)
//   RAG_EVAL_UPDATE=1 npm run eval:rag                saves the offline result as the new baseline
//   RAG_EVAL_PINECONE_KEY=pc-... RAG_EVAL_RERANK=1 npm run eval:rag
//                                                     also re-ranks with Pinecone's re-ranker (the "in context"
//                                                     column then shows its effect; ranks are before re-ranking)
//
// The fixtures are a fictional candidate's documents (tests/eval/rag/fixtures). Each question
// lists quotes; it passes at k when one of them is in the top k passages. The real chunking,
// ranking and passage building run; only the vector store and web search are replaced.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { DocumentChunk } from "@/lib/documentStore";
import { localEmbed } from "./rag/localEmbedder";

const REAL_KEY = process.env.RAG_EVAL_PINECONE_KEY;
// Measure retrieval itself: no whole-document shortcut. The stand-in embedder's scores are
// on a different scale from the real model's, so its relevance cutoff is turned off.
process.env.RAG_FULL_DOCUMENT_CHUNKS = "1";
if (!REAL_KEY) process.env.RAG_MIN_SCORE = "0.0001";

const searches: { queries: string[]; results: DocumentChunk[][] }[] = [];
let library: Awaited<ReturnType<typeof buildLibrary>>;

vi.mock("@/lib/documentStore", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/documentStore")>();
  return {
    ...actual,
    searchDocuments: async (_scope: unknown, queries: string[], topK: number) => {
      // The same steps as documentStore.searchDocuments with a loaded library.
      const { prepareQueries, searchLibrary } = await import("@/lib/retrieval/rank");
      const searched = prepareQueries(library.entries, queries);
      const results = searchLibrary(library.entries, searched, await embed(searched, "query"), topK);
      searches.push({ queries, results });
      return results;
    },
    fetchChunks: async (_scope: unknown, ids: string[]) =>
      new Map(ids.filter(id => library.byId.has(id)).map(id => [id, library.byId.get(id)!])),
  };
});
vi.mock("@/lib/agents/simpleWebSearchAgent", () => ({ webSearchAgent: { searchWeb: async () => ({ results: [], searchQuery: "", totalResults: 0 }) } }));

async function embed(texts: string[], type: "passage" | "query") {
  if (!REAL_KEY) return localEmbed(texts);
  const { generateEmbeddings } = await import("@/lib/embeddings");
  return generateEmbeddings(REAL_KEY, texts, type);
}

const FIXTURES = path.join(__dirname, "rag", "fixtures");
const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ");

async function buildLibrary() {
  const { chunkDocument, chunkId } = await import("@/lib/documentStore");
  const { extractDocumentText } = await import("@/lib/documentText");
  const { rankEntry } = await import("@/lib/retrieval/rank");
  const chunks: DocumentChunk[] = [];
  for (const filename of fs.readdirSync(FIXTURES).sort()) {
    const doc = await extractDocumentText(new File([fs.readFileSync(path.join(FIXTURES, filename))], filename));
    const parts = chunkDocument(doc);
    parts.forEach((part, i) => chunks.push({
      id: chunkId(filename, i), filename, content: part.text, score: 0, chunkIndex: i, chunkCount: parts.length,
      overlap: part.overlap, startPage: part.startPage, endPage: part.endPage, paged: doc.paged, section: part.section || undefined, docType: doc.type,
    }));
  }
  // Embedded exactly as at upload (lib/documentStore.ts).
  const { embeddingText } = await import("@/lib/retrieval/chunking");
  const vectors = await embed(chunks.map(c => embeddingText(c.filename, c.section, c.content)), "passage");
  return { entries: chunks.map((c, i) => rankEntry(c, vectors[i])), byId: new Map(chunks.map(c => [c.id, c])) };
}

interface Question { id: string; recent: string; before?: string; expect: string[] }
interface Metrics { questions: number; recallAt1: number; recallAt3: number; recallAt8: number; mrr: number; contextRecall: number; avgContextChars: number; chunks: number }

const BASELINE = path.join(__dirname, "rag", "baseline.local.json");
const round = (n: number) => Math.round(n * 1000) / 1000;

describe("RAG evaluation", () => {
  it("finds the passages each question needs", async () => {
    library = await buildLibrary();
    const { ragOrchestrator } = await import("@/lib/agents/ragOrchestrator");
    const { docScope } = await import("@/lib/requestKeys");
    const scope = docScope(REAL_KEY ?? "pc_eval_000000", "interview-docs", "eval");
    const rerank = !!REAL_KEY && process.env.RAG_EVAL_RERANK === "1";
    const { questions } = JSON.parse(fs.readFileSync(path.join(__dirname, "rag", "questions.json"), "utf8")) as { questions: Question[] };

    const rows: { id: string; rank: number | null; inContext: boolean; contextChars: number }[] = [];
    for (const q of questions) {
      searches.length = 0;
      const transcript = `${q.before ? `${q.before}\n` : ""}--- INTERVIEWER --- ${q.recent}`;
      const rag = await ragOrchestrator.processTranscript(transcript, { recent: q.recent }, { docs: scope, rerank });
      // The same merge as the orchestrator: each passage once, at its best score, best first.
      const best = new Map<string, DocumentChunk>();
      for (const hit of searches.flatMap(s => s.results.flat())) {
        if (!best.has(hit.id) || best.get(hit.id)!.score < hit.score) best.set(hit.id, hit);
      }
      const ranked = Array.from(best.values()).sort((a, b) => b.score - a.score);
      const wanted = q.expect.map(normalize);
      const index = ranked.findIndex(hit => wanted.some(quote => normalize(hit.content).includes(quote)));
      rows.push({ id: q.id, rank: index < 0 ? null : index + 1, inContext: wanted.some(quote => normalize(rag.context).includes(quote)), contextChars: rag.context.length });
    }

    const share = (pass: (r: typeof rows[number]) => boolean) => round(rows.filter(pass).length / rows.length);
    const metrics: Metrics = {
      questions: rows.length,
      recallAt1: share(r => r.rank === 1),
      recallAt3: share(r => r.rank !== null && r.rank <= 3),
      recallAt8: share(r => r.rank !== null && r.rank <= 8),
      mrr: round(rows.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / rows.length),
      contextRecall: share(r => r.inContext),
      // Smaller is a more focused prompt (with the same context recall).
      avgContextChars: Math.round(rows.reduce((sum, r) => sum + r.contextChars, 0) / rows.length),
      chunks: library.entries.length,
    };

    console.log(`\nRAG evaluation (${REAL_KEY ? `Pinecone embeddings${rerank ? " + re-ranking" : ""}` : "offline stand-in embedder"}), ${metrics.chunks} passages`);
    console.table(rows.map(r => ({ question: r.id, rank: r.rank ?? "missed", "in context": r.inContext ? "yes" : "NO" })));
    console.log(metrics);

    if (REAL_KEY) return;
    if (process.env.RAG_EVAL_UPDATE === "1" || !fs.existsSync(BASELINE)) {
      fs.writeFileSync(BASELINE, JSON.stringify(metrics, null, 2) + "\n");
      console.log(`Baseline saved: ${BASELINE}`);
      return;
    }
    const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8")) as Metrics;
    console.log("Change from baseline:", Object.fromEntries((["recallAt1", "recallAt3", "recallAt8", "mrr", "contextRecall"] as const)
      .map(key => [key, round(metrics[key] - baseline[key])])));
    // A change may not make search worse (a small tolerance for ties).
    for (const key of ["recallAt3", "recallAt8", "mrr", "contextRecall"] as const) {
      expect(metrics[key], key).toBeGreaterThanOrEqual(baseline[key] - 0.02);
    }
  }, 120_000);
});
