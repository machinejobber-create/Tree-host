import { beforeEach, describe, expect, it, vi } from "vitest";

// An in-memory Pinecone index; the document store's own code is real.
type Vector = { id: string; values: number[]; metadata: Record<string, unknown> };
const records = new Map<string, Vector>();
const fakeIndex = {
  namespace: () => fakeIndex,
  listPaginated: async ({ prefix }: { prefix?: string }) =>
    ({ vectors: Array.from(records.keys()).filter(id => !prefix || id.startsWith(prefix)).map(id => ({ id })) }),
  fetch: async (ids: string[]) => ({ records: Object.fromEntries(ids.filter(id => records.has(id)).map(id => [id, records.get(id)!])) }),
  upsert: async (vectors: Vector[]) => { for (const v of vectors) records.set(v.id, v); },
  deleteMany: async (ids: string[]) => { for (const id of ids) records.delete(id); },
};
vi.mock("@/lib/embeddings", () => ({
  getPinecone: () => ({ index: () => fakeIndex }),
  generateEmbeddings: async (_key: string, texts: string[]) => texts.map(() => [1, 0]),
}));

const { isCurrentFormat, rebuildPages, reindexDocument } = await import("@/lib/documentStore");
const { docScope } = await import("@/lib/requestKeys");

// A resume as it was saved on this computer at upload: line breaks kept, pages joined.
const PAGE_1 = "JANE DOE\nEXPERIENCE\nAcme Corp - Senior Engineer (2020 - 2024)\n- Built the billing service in Go.";
const PAGE_2 = "SKILLS\nGo, Python, Kafka\nEDUCATION\nB.Sc. Computer Science, State University, 2016";
const words = (text: string) => text.split(/\s+/).filter(Boolean);

let scope: ReturnType<typeof docScope>;
let n = 0;
beforeEach(() => {
  records.clear();
  scope = docScope("pc_test_123456", "interview-docs", `session-r${++n}`);
  // The same resume as stored by the previous version: one passage per page, words joined by spaces, no format.
  [PAGE_1, PAGE_2].forEach((page, i) => records.set(`doc#cv.pdf#${i}`, {
    id: `doc#cv.pdf#${i}`, values: [0, 1],
    metadata: { content: words(page).join(" "), filename: "cv.pdf", chunkIndex: i, chunkCount: 2, overlap: 0, startPage: i + 1, endPage: i + 1, documentType: "pdf" },
  }));
});

describe("re-indexing documents uploaded with an older version", () => {
  it("knows which documents are in the current format", async () => {
    expect(await isCurrentFormat(scope, "cv.pdf")).toBe(false);
    await reindexDocument(scope, "cv.pdf", null);
    expect(await isCurrentFormat(scope, "cv.pdf")).toBe(true);
  });

  it("uses the saved copy's line breaks, with page numbers from the stored passages", async () => {
    const { pages, paged } = await rebuildPages(scope, "cv.pdf", { text: `${PAGE_1}\n\n${PAGE_2}` });
    expect(paged).toBe(true);
    expect(pages[0]).toContain("Acme Corp - Senior Engineer (2020 - 2024)\n- Built the billing service in Go.");
    expect(pages[1]).toContain("SKILLS\nGo, Python, Kafka");

    const result = await reindexDocument(scope, "cv.pdf", { text: `${PAGE_1}\n\n${PAGE_2}` });
    const stored = Array.from(records.values()).filter(v => v.id.startsWith("doc#cv.pdf#"));
    expect(stored).toHaveLength(result.chunks);
    // Now in sections, with types and page numbers.
    const acme = stored.find(v => String(v.metadata.content).includes("billing"))!;
    expect(acme.metadata).toMatchObject({ section: "Experience › Acme Corp - Senior Engineer (2020 - 2024)", docType: "resume", startPage: 1, format: 2 });
    expect(stored.find(v => String(v.metadata.content).includes("Kafka"))!.metadata.startPage).toBe(2);
  });

  it("uses the stored passages when there is no saved copy, keeping their pages", async () => {
    const { pages, paged } = await rebuildPages(scope, "cv.pdf", null);
    expect(paged).toBe(true);
    expect(pages).toEqual([words(PAGE_1).join(" "), words(PAGE_2).join(" ")]);
  });

  it("prefers a copy saved with its pages, and drops page numbers for a copy that does not match", async () => {
    expect(await rebuildPages(scope, "cv.pdf", { text: "x", pages: ["p1", "p2"], paged: true })).toEqual({ pages: ["p1", "p2"], paged: true });
    const other = await rebuildPages(scope, "cv.pdf", { text: "A different, much shorter text." });
    expect(other).toEqual({ pages: ["A different, much shorter text."], paged: false });
  });
});
