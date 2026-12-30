import { beforeEach, describe, expect, it, vi } from "vitest";

// An in-memory Pinecone index; the document store's own code is real.
type Record_ = { id: string; values: number[]; metadata: Record<string, unknown> };
const records = new Map<string, Record_>();
const fakeIndex = {
  namespace: () => fakeIndex,
  listPaginated: async ({ prefix }: { prefix?: string }) =>
    ({ vectors: Array.from(records.keys()).filter(id => !prefix || id.startsWith(prefix)).map(id => ({ id })) }),
  fetch: async (ids: string[]) => ({ records: Object.fromEntries(ids.filter(id => records.has(id)).map(id => [id, records.get(id)!])) }),
  upsert: async (vectors: Record_[]) => { for (const v of vectors) records.set(v.id, v); },
  deleteMany: async (ids: string[]) => { for (const id of ids) records.delete(id); },
};
vi.mock("@/lib/embeddings", () => ({
  getPinecone: () => ({ index: () => fakeIndex }),
  generateEmbeddings: async (_key: string, texts: string[]) => texts.map(text => (/settlement/i.test(text) ? [1, 0] : [0, 1])),
}));

const { indexStudy, listDocuments, readDocuments, searchDocuments, STUDY_FILENAME, warmLibrary } = await import("@/lib/documentStore");
const { docScope } = await import("@/lib/requestKeys");

const scope = docScope("pc_test_123456", "interview-docs", "session-x");
const docChunk = (i: number, content: string) => ({
  id: `doc#cv.txt#${i}`, values: [0, 1], metadata: { content, filename: "cv.txt", chunkIndex: i, chunkCount: 1, overlap: 0, documentType: "txt" },
});

beforeEach(() => {
  records.clear();
  records.set("doc#cv.txt#0", docChunk(0, "Engineer at Northwind."));
});

describe("study passages in the search index", () => {
  it("are searchable, but never listed or read as documents", async () => {
    await indexStudy(scope, [{ title: "Story: Settlement rewrite", text: "Situation: settlement was slow." }]);
    expect(records.get("study#0")?.metadata).toMatchObject({ filename: STUDY_FILENAME, section: "Story: Settlement rewrite", docType: "study" });
    expect(await listDocuments(scope)).toEqual([{ filename: "cv.txt", chunks: 1 }]);
    expect((await readDocuments(scope)).map(d => d.filename)).toEqual(["cv.txt"]);
    warmLibrary(scope);
    const [hits] = await searchDocuments(scope, ["tell me about the settlement rewrite"], 2);
    expect(hits[0]).toMatchObject({ id: "study#0", filename: STUDY_FILENAME, docType: "study" });
  });

  it("are replaced by the next study, and removed when there are none", async () => {
    await indexStudy(scope, [{ title: "A", text: "one" }, { title: "B", text: "two" }]);
    await indexStudy(scope, [{ title: "C", text: "three" }]);
    expect(Array.from(records.keys()).filter(id => id.startsWith("study#"))).toEqual(["study#0"]);
    expect(records.get("study#0")?.metadata.section).toBe("C");
    await indexStudy(scope, []);
    expect(Array.from(records.keys())).toEqual(["doc#cv.txt#0"]);
  });
});
