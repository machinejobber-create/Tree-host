import { describe, expect, it } from "vitest";
import { includeOriginalDocuments } from "@/lib/documentContext";
import type { RAGResponse } from "@/lib/agents/ragOrchestrator";
import type { DocumentChunk } from "@/lib/documentStore";

const chunks: DocumentChunk[] = Array.from({ length: 30 }, (_, page) => ({
  id: "chunk-" + page, filename: "portfolio.pdf", paged: true, startPage: page + 1, endPage: page + 1,
  chunkIndex: page, chunkCount: 30, overlap: 0, score: 0,
  content: `Page ${page + 1} unique: ${"detailed project facts and measurements. ".repeat(44)}`,
}));
const retrieved: RAGResponse = { sourceKind: "documents", recent: "Which project?", question: null,
  context: chunks[29].content, citations: [], rankedChunkIds: [chunks[29].id] };
const prompt = { system: "Use the source text.", user: "Discuss the project." };

describe("original document context", () => {
  it("includes all thirty pages plus a second document, even with just one ranked hit", () => {
    const additional = { ...chunks[0], filename: "notes.txt", id: "notes", chunkCount: 1, content: "Additional interview notes." };
    const result = includeOriginalDocuments(retrieved, [...chunks, additional], prompt, 8192);
    for (const chunk of [...chunks, additional]) expect(result.context).toContain(chunk.content);
    expect(result.citations).toHaveLength(2);
    expect(result.context).toContain("Pages 1-30 (complete document)");
  });

  it("prioritizes a late matching page when the request has limited room", () => {
    const result = includeOriginalDocuments(retrieved, chunks, prompt, 400, 2200);
    expect(result.context).toContain(chunks[29].content);
    expect(result.context).not.toContain(chunks[25].content);
    expect(result.context).not.toContain("(complete document)");
  });
});
