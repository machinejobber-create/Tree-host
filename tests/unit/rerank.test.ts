import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentChunk } from "@/lib/documentStore";

// Pinecone's re-ranker is mocked; the re-ranking code and the orchestrator are real.
const rerank = vi.fn();
vi.mock("@/lib/embeddings", () => ({ getPinecone: () => ({ inference: { rerank: (...a: unknown[]) => rerank(...a) } }) }));
const searchDocuments = vi.fn();
const fetchChunks = vi.fn();
vi.mock("@/lib/documentStore", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/documentStore")>()),
  searchDocuments: (...a: unknown[]) => searchDocuments(...a),
  fetchChunks: (...a: unknown[]) => fetchChunks(...a),
}));

const { rerankHits, RERANK_MODEL } = await import("@/lib/retrieval/rerank");
const { ragOrchestrator } = await import("@/lib/agents/ragOrchestrator");
const { docScope } = await import("@/lib/requestKeys");

const hit = (id: string, content: string, score: number): DocumentChunk => ({ id, filename: "notes.txt", content, score, overlap: 0, paged: false });
const hits = [hit("a", "Team lunch on Fridays.", 0.6), hit("b", "Led the ledger migration to PostgreSQL.", 0.5), hit("c", "Likes hiking.", 0.4)];

beforeEach(() => {
  rerank.mockReset();
  searchDocuments.mockReset();
  fetchChunks.mockReset();
  fetchChunks.mockResolvedValue(new Map());
});

describe("re-ranking", () => {
  it("reorders passages by the re-ranker's scores", async () => {
    rerank.mockResolvedValue({ data: [{ index: 1, score: 0.93 }, { index: 0, score: 0.04 }, { index: 2, score: 0.001 }] });
    const result = await rerankHits("pc_key_123456", "tell me about the migration", hits);
    expect(result!.map(h => [h.id, h.score])).toEqual([["b", 0.93], ["a", 0.04], ["c", 0.001]]);
    const [model, query, documents, options] = rerank.mock.calls[0];
    expect(model).toBe(RERANK_MODEL);
    expect(query).toBe("tell me about the migration");
    expect(documents[1]).toBe("notes\nLed the ledger migration to PostgreSQL.");
    expect(options).toMatchObject({ returnDocuments: false });
  });

  it("keeps search's order when the re-ranker fails or is not needed", async () => {
    rerank.mockRejectedValue(new Error("401 pc_key_123456"));
    expect(await rerankHits("pc_key_123456", "q", hits)).toBeNull();
    expect(await rerankHits("pc_key_123456", "q", hits.slice(0, 1))).toBeNull();
    expect(await rerankHits("pc_key_123456", "  ", hits)).toBeNull();
  });

  it("decides what reaches the prompt when switched on, and is not called when off", async () => {
    const scope = docScope("pc_key_123456", "interview-docs", "s");
    searchDocuments.mockResolvedValue([hits]);
    rerank.mockResolvedValue({ data: [{ index: 1, score: 0.93 }, { index: 0, score: 0.01 }, { index: 2, score: 0.001 }] });
    const on = await ragOrchestrator.processTranscript("", { recent: "How did you migrate the ledger?" }, { docs: scope, rerank: true });
    // Only the passage the re-ranker found relevant is used.
    expect(on.rankedChunkIds).toEqual(["b"]);
    expect(on.context).toContain("ledger migration");

    rerank.mockClear();
    const off = await ragOrchestrator.processTranscript("", { recent: "How did you migrate the ledger?" }, { docs: scope });
    expect(rerank).not.toHaveBeenCalled();
    expect(off.rankedChunkIds?.[0]).toBe("a");
  });
});
