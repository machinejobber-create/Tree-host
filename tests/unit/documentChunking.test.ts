import { describe, expect, it } from "vitest";
import { chunkDocument, chunkId, joinChunks, type DocumentChunk } from "@/lib/documentStore";

const words = (count: number, prefix = "w") => Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(" ");

describe("chunkDocument", () => {
  it("keeps a short document in one chunk", () => {
    const chunks = chunkDocument({ extension: "txt", text: words(50), pages: [words(50)], paged: false });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ startPage: 1, endPage: 1, overlap: 0 });
  });

  it("splits long documents into overlapping chunks of 220 words", () => {
    const chunks = chunkDocument({ extension: "txt", text: words(500), pages: [words(500)], paged: false });
    expect(chunks.length).toBe(3);
    expect(chunks[0].text.split(" ")).toHaveLength(220);
    expect(chunks[1].overlap).toBe(40);
    // The second chunk starts 180 words in, repeating the last 40 words of the first.
    expect(chunks[1].text.split(" ")[0]).toBe("w180");
  });

  it("records the pages each chunk spans", () => {
    const chunks = chunkDocument({ extension: "pdf", text: "", pages: [words(150, "a"), words(150, "b")], paged: true });
    expect(chunks[0]).toMatchObject({ startPage: 1, endPage: 2 });
    expect(chunks[chunks.length - 1].endPage).toBe(2);
  });
});

describe("joinChunks", () => {
  const chunk = (index: number, content: string, overlap: number): DocumentChunk => ({
    id: chunkId("doc.txt", index), filename: "doc.txt", content, score: 0, chunkIndex: index, overlap, paged: false,
  });

  it("removes the overlap between consecutive chunks", () => {
    expect(joinChunks([chunk(0, "a b c d", 0), chunk(1, "c d e f", 2)])).toBe("a b c d e f");
  });

  it("keeps non-consecutive chunks whole", () => {
    expect(joinChunks([chunk(0, "a b", 0), chunk(5, "x y z", 2)])).toBe("a b x y z");
  });
});

describe("chunkId", () => {
  it("encodes the file name so ids can be listed by prefix", () => {
    expect(chunkId("my resume#1.pdf", 3)).toBe("doc#my%20resume%231.pdf#3");
  });
});
