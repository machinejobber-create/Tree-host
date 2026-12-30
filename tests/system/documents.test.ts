import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DocumentInputError } from "@/lib/documentText";

// The Pinecone-backed store is mocked; the route's key handling and errors are real.
const store = {
  listDocuments: vi.fn(),
  uploadDocument: vi.fn(),
  deleteDocument: vi.fn(),
  deleteAllDocuments: vi.fn(),
  warmLibrary: vi.fn(),
  isCurrentFormat: vi.fn(),
  reindexDocument: vi.fn(),
};
vi.mock("@/lib/documentStore", () => store);

const { GET, POST, DELETE } = await import("@/app/api/pdf/route");
const reindex = await import("@/app/api/pdf/reindex/route");

const KEYS = { "x-pinecone-key": "pc_test_123456", "x-pinecone-index": "my-index", "x-session-namespace": "session-a" };
const req = (url: string, init: RequestInit = {}, headers: Record<string, string> = KEYS) =>
  new NextRequest(`http://localhost${url}`, {
    ...init,
    signal: init.signal ?? undefined,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
  });

beforeEach(() => Object.values(store).forEach(fn => fn.mockReset()));

describe("/api/pdf", () => {
  it("asks for a Pinecone key when none is sent", async () => {
    const response = await GET(req("/api/pdf", {}, {}));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toContain("Pinecone API key");
  });

  it("rejects unsafe session namespaces", async () => {
    expect((await GET(req("/api/pdf", {}, { ...KEYS, "x-session-namespace": "a/b" }))).status).toBe(400);
  });

  it("lists only the session's documents and warms its search library", async () => {
    store.listDocuments.mockResolvedValue([{ filename: "cv.pdf", chunks: 3 }]);
    const response = await GET(req("/api/pdf"));
    expect(await response.json()).toEqual({ documents: [{ filename: "cv.pdf", chunks: 3 }] });
    const scope = store.listDocuments.mock.calls[0][0];
    expect(scope).toMatchObject({ apiKey: "pc_test_123456", indexName: "my-index", namespace: "session-a" });
    expect(store.warmLibrary).toHaveBeenCalledWith(scope);
  });

  it("uploads a file into the session", async () => {
    store.uploadDocument.mockResolvedValue({ filename: "cv.txt", chunks: 1 });
    const form = new FormData();
    form.append("file", new File(["I build web apps."], "cv.txt", { type: "text/plain" }));
    const response = await POST(req("/api/pdf", { method: "POST", body: form }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ filename: "cv.txt", chunks: 1 });
    expect(store.uploadDocument.mock.calls[0][0].namespace).toBe("session-a");
    expect(store.uploadDocument.mock.calls[0][1].name).toBe("cv.txt");
  });

  it("keeps the full text on this computer when the app runs locally, and deletes it with the document", async () => {
    const { readDocumentTexts } = await import("@/lib/localStore");
    store.uploadDocument.mockResolvedValue({ filename: "cv.txt", chunks: 1, text: "I build\nweb apps." });
    const form = new FormData();
    form.append("file", new File(["I build\nweb apps."], "cv.txt", { type: "text/plain" }));
    const local = { ...KEYS, host: "localhost:3000" };
    const response = await POST(req("/api/pdf", { method: "POST", body: form }, local));
    // The text stays on the server; the page only gets the summary.
    expect(await response.json()).not.toHaveProperty("text");
    expect(await readDocumentTexts("session-a")).toMatchObject([{ filename: "cv.txt", chunks: 1, text: "I build\nweb apps." }]);

    store.deleteDocument.mockResolvedValue(1);
    await DELETE(req("/api/pdf?filename=cv.txt", { method: "DELETE" }, local));
    expect(await readDocumentTexts("session-a")).toEqual([]);
  });

  it("explains unreadable files and missing uploads", async () => {
    store.uploadDocument.mockRejectedValue(new DocumentInputError("Unsupported file type."));
    const form = new FormData();
    form.append("file", new File(["x"], "image.png"));
    const bad = await POST(req("/api/pdf", { method: "POST", body: form }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("Unsupported file type.");
    expect((await POST(req("/api/pdf", { method: "POST", body: new FormData() }))).status).toBe(400);
  });

  it("turns Pinecone errors into clear messages without leaking the key", async () => {
    store.listDocuments.mockRejectedValue(Object.assign(new Error("401 for pc_test_123456"), { name: "PineconeAuthorizationError" }));
    const rejected = await (await GET(req("/api/pdf"))).json();
    expect(rejected.error).toContain("Pinecone rejected your API key");
    store.listDocuments.mockRejectedValue(Object.assign(new Error("no index"), { name: "PineconeNotFoundError" }));
    expect((await (await GET(req("/api/pdf"))).json()).error).toContain('index "my-index" was not found');
  });

  it("deletes one document or all of the session's documents", async () => {
    store.deleteDocument.mockResolvedValue(3);
    store.deleteAllDocuments.mockResolvedValue(7);
    expect(await (await DELETE(req("/api/pdf?filename=cv.pdf", { method: "DELETE" }))).json()).toMatchObject({ removed: 3 });
    expect(store.deleteDocument.mock.calls[0][1]).toBe("cv.pdf");
    expect(await (await DELETE(req("/api/pdf?all=1", { method: "DELETE" }))).json()).toMatchObject({ removed: 7 });
    expect(store.deleteAllDocuments.mock.calls[0][0].namespace).toBe("session-a");
    expect((await DELETE(req("/api/pdf", { method: "DELETE" }))).status).toBe(400);
  });
});

describe("/api/pdf/reindex", () => {
  it("updates documents in an older format, skips current ones, and reports failures", async () => {
    store.listDocuments.mockResolvedValue([{ filename: "new.pdf", chunks: 4 }, { filename: "old.pdf", chunks: 2 }, { filename: "broken.pdf", chunks: 1 }]);
    store.isCurrentFormat.mockImplementation(async (_scope: unknown, filename: string) => filename === "new.pdf");
    store.reindexDocument.mockImplementation(async (_scope: unknown, filename: string) => {
      if (filename === "broken.pdf") throw new DocumentInputError("No text was found for broken.pdf. Upload it again.");
      return { filename, chunks: 5, text: "t", pages: ["t"], paged: true };
    });
    const response = await reindex.POST(req("/api/pdf/reindex", { method: "POST" }));
    expect(await response.json()).toEqual({
      updated: [{ filename: "old.pdf", chunks: 5 }],
      current: ["new.pdf"],
      failed: [{ filename: "broken.pdf", error: "No text was found for broken.pdf. Upload it again." }],
    });
    expect(store.reindexDocument.mock.calls.map(c => c[1])).toEqual(["old.pdf", "broken.pdf"]);
  });

  it("needs a Pinecone key", async () => {
    expect((await reindex.POST(req("/api/pdf/reindex", { method: "POST" }, {}))).status).toBe(401);
  });
});
