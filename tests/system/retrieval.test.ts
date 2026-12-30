import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentChunk } from "@/lib/documentStore";
import { docScope } from "@/lib/requestKeys";

// Search results and web search are mocked; ranking, thresholds, section building and
// caching are the real code.
const searchDocuments = vi.fn();
const fetchChunks = vi.fn();
const searchWeb = vi.fn();

vi.mock("@/lib/documentStore", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/documentStore")>();
  return { ...actual, searchDocuments: (...a: unknown[]) => searchDocuments(...a), fetchChunks: (...a: unknown[]) => fetchChunks(...a) };
});
vi.mock("@/lib/agents/simpleWebSearchAgent", () => ({ webSearchAgent: { searchWeb: (...a: unknown[]) => searchWeb(...a) } }));

const { ragOrchestrator } = await import("@/lib/agents/ragOrchestrator");
const { cachedRetrieval } = await import("@/lib/retrievalCache");

const scope = docScope("pc_test_123456", "interview-docs", "session-a");
const chunk = (filename: string, index: number, count: number, content: string, score = 0): DocumentChunk => ({
  id: `doc#${encodeURIComponent(filename)}#${index}`, filename, content, score, chunkIndex: index, chunkCount: count, overlap: 0, paged: false,
});

beforeEach(() => {
  searchDocuments.mockReset();
  fetchChunks.mockReset();
  searchWeb.mockReset();
  searchWeb.mockResolvedValue({ results: [], searchQuery: "", totalResults: 0 });
  fetchChunks.mockImplementation(async (_scope: unknown, ids: string[]) =>
    new Map(ids.map(id => {
      const index = Number(id.split("#").pop());
      return [id, chunk("resume.pdf", index, 3, `resume part ${index}`)];
    })));
});

describe("retrieval", () => {
  it("includes a short document in full when it matches", async () => {
    searchDocuments.mockResolvedValue([[chunk("resume.pdf", 1, 3, "resume part 1", 0.6)]]);
    const result = await ragOrchestrator.processTranscript("Tell me about your experience?", { recent: "Tell me about your experience?" }, { docs: scope });
    expect(result.sourceKind).toBe("documents");
    expect(result.context).toContain("(complete document)");
    expect(result.context).toContain("resume part 0 resume part 1 resume part 2");
    expect(searchDocuments.mock.calls[0][0]).toBe(scope);
  });

  it("retrieves a ten-page document in full from one matching section", async () => {
    const parts = Array.from({ length: 20 }, (_, i) => ({
      ...chunk("notes.pdf", i, 20, ("project detail ".repeat(99) + "section " + i), 0.8),
      paged: true, startPage: Math.floor(i / 2) + 1, endPage: Math.floor(i / 2) + 1,
    }));
    searchDocuments.mockResolvedValue([[parts[10]]]);
    fetchChunks.mockResolvedValue(new Map(parts.map(part => [part.id, part])));
    const result = await ragOrchestrator.processTranscript("", { recent: "Describe your project?" }, { docs: scope });
    expect(result.context).toContain("(complete document)");
    expect(result.context).toContain("section 19");
    expect(result.citations[0]).toMatchObject({ startPage: 1, endPage: 10 });
  });

  it("uses weak matches for personal questions instead of searching the web", async () => {
    searchDocuments.mockResolvedValue([[chunk("resume.pdf", 0, 3, "resume part 0", 0.1)]]);
    const result = await ragOrchestrator.processTranscript("", { recent: "What was your biggest project?" }, { docs: scope, tavily: "tvly-key-123" });
    expect(result.sourceKind).toBe("documents");
    expect(searchWeb).not.toHaveBeenCalled();
  });

  it("searches the web only for general questions that no document matches", async () => {
    searchDocuments.mockResolvedValue([[chunk("resume.pdf", 0, 3, "x", 0.05)]]);
    searchWeb.mockResolvedValue({ results: [{ title: "CAP theorem", link: "https://example.com", snippet: "Consistency...", source: "Web: example.com", score: 0.9 }], searchQuery: "", totalResults: 1 });
    const result = await ragOrchestrator.processTranscript("", { recent: "What is the CAP theorem in distributed systems?" }, { docs: scope, tavily: "tvly-key-123" });
    expect(result.sourceKind).toBe("web");
    expect(searchWeb.mock.calls[0][2]).toBe("tvly-key-123");
    expect(result.citations[0]).toMatchObject({ sourceType: "web", url: "https://example.com" });
  });

  it("works without any Pinecone key (no documents)", async () => {
    const result = await ragOrchestrator.processTranscript("", { recent: "How would you design a cache for a busy API?" }, { docs: null });
    expect(searchDocuments).not.toHaveBeenCalled();
    expect(result.sourceKind).toBe("none");
  });

  it("caches per session: the same words in another session search again", async () => {
    searchDocuments.mockResolvedValue([[]]);
    const recent = "Unique question about queues for caching test?";
    await cachedRetrieval("", recent, { docs: scope });
    await cachedRetrieval("", recent, { docs: scope });
    expect(searchDocuments).toHaveBeenCalledTimes(1);
    await cachedRetrieval("", recent, { docs: docScope("pc_test_123456", "interview-docs", "session-b") });
    expect(searchDocuments).toHaveBeenCalledTimes(2);
  });
  it("uses the matching parts of a short document that is too long to include whole", async () => {
    const long = (i: number) => `part ${i} `.repeat(600);
    fetchChunks.mockImplementation(async (_scope: unknown, ids: string[]) =>
      new Map(ids.map(id => {
        const index = Number(id.split("#").pop());
        return [id, chunk("resume.pdf", index, 10, long(index))];
      })));
    searchDocuments.mockResolvedValue([[chunk("resume.pdf", 8, 10, long(8), 0.7)]]);
    const result = await ragOrchestrator.processTranscript("", { recent: "Tell me about your education?" }, { docs: scope });
    expect(result.context).not.toContain("(complete document)");
    expect(result.context).toContain("part 8");
    expect(result.context).not.toContain("part 0 ");
  });

  it("searches a vague follow-up together with what was said before it", async () => {
    searchDocuments.mockResolvedValue([[], [], []]);
    const transcript = "--- INTERVIEWER --- Tell me about the Kafka migration at Contoso. --- ME --- We moved to Kafka. --- INTERVIEWER --- Why that?";
    await ragOrchestrator.processTranscript(transcript, { recent: "Why that?" }, { docs: scope });
    const queries: string[] = searchDocuments.mock.calls[0][1];
    expect(queries.some(q => q.includes("Kafka migration") && q.endsWith("Why that?"))).toBe(true);
  });

  it("does not add a follow-up search for a full question", async () => {
    searchDocuments.mockResolvedValue([[]]);
    await ragOrchestrator.processTranscript("--- INTERVIEWER --- Earlier talk. Describe the architecture of your largest production system in detail", { recent: "Describe the architecture of your largest production system in detail" }, { docs: scope });
    expect(searchDocuments.mock.calls[0][1]).toHaveLength(1);
  });
});
