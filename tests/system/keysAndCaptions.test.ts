import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeStoredKeys } from "@/lib/localStore";

// Outside services are mocked at their SDKs or at fetch; the routes are real.
const groqList = vi.fn();
vi.mock("groq-sdk", () => ({ default: class { models = { list: groqList }; } }));

const describeIndex = vi.fn();
const createIndex = vi.fn();
vi.mock("@pinecone-database/pinecone", () => ({ Pinecone: class { describeIndex = describeIndex; createIndex = createIndex; } }));

const tavilySearch = vi.fn();
vi.mock("@tavily/core", () => ({ tavily: () => ({ search: tavilySearch }) }));

const keyTest = await import("@/app/api/keys/test/route");
const captionToken = await import("@/app/api/captions/token/route");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const testKey = async (body: Record<string, unknown>) =>
  (await keyTest.POST(new Request("http://localhost/api/keys/test", { method: "POST", body: JSON.stringify(body) }))).json();

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  [groqList, describeIndex, createIndex, tavilySearch].forEach(fn => fn.mockReset());
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("POST /api/keys/test", () => {
  it("rejects things that are not keys and unknown services", async () => {
    expect(await testKey({ service: "groq", key: "x" })).toMatchObject({ ok: false, message: "This does not look like an API key." });
    const response = await keyTest.POST(new Request("http://localhost", { method: "POST", body: JSON.stringify({ service: "other", key: "abcdefghijk" }) }));
    expect(response.status).toBe(400);
  });

  it("tests a Groq key", async () => {
    groqList.mockResolvedValue({ data: [] });
    expect(await testKey({ service: "groq", key: "gsk_good_123" })).toEqual({ ok: true, message: "Working." });
    groqList.mockRejectedValue(Object.assign(new Error("bad"), { status: 401 }));
    expect(await testKey({ service: "groq", key: "gsk_bad_123" })).toMatchObject({ ok: false, message: "Groq rejected this key." });
  });

  it("tests a Deepgram key", async () => {
    fetchMock.mockResolvedValueOnce(json({ projects: [] }));
    expect(await testKey({ service: "deepgram", key: "dg_good_123" })).toMatchObject({ ok: true });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Token dg_good_123");
    fetchMock.mockResolvedValueOnce(json({}, 401));
    expect(await testKey({ service: "deepgram", key: "dg_bad_123" })).toMatchObject({ ok: false, message: "Deepgram rejected this key." });
  });

  it("tests a Pinecone key and index, and offers to create a missing index", async () => {
    describeIndex.mockResolvedValue({ dimension: 768 });
    expect(await testKey({ service: "pinecone", key: "pc_good_123" })).toMatchObject({ ok: true });
    describeIndex.mockResolvedValue({ dimension: 1536 });
    expect((await testKey({ service: "pinecone", key: "pc_good_123" })).message).toContain("768 is required");
    describeIndex.mockRejectedValue(Object.assign(new Error("missing"), { name: "PineconeNotFoundError" }));
    expect(await testKey({ service: "pinecone", key: "pc_good_123", indexName: "new-index" })).toMatchObject({ ok: false, missingIndex: true });
    expect((await testKey({ service: "pinecone", key: "pc_good_123", indexName: "Bad Name" })).message).toContain("lowercase");
  });

  it("creates the Pinecone index with the right dimension", async () => {
    createIndex.mockResolvedValue(undefined);
    describeIndex.mockResolvedValue({ dimension: 768 });
    const result = await testKey({ service: "pinecone", key: "pc_good_123", indexName: "new-index", createIndex: true });
    expect(result).toMatchObject({ ok: true, message: 'Index "new-index" created. Working.' });
    expect(createIndex).toHaveBeenCalledWith(expect.objectContaining({ name: "new-index", dimension: 768, metric: "cosine" }));
  });

  it("tests AssemblyAI and Tavily keys", async () => {
    fetchMock.mockResolvedValueOnce(json({ token: "t", expires_in_seconds: 60 }));
    expect(await testKey({ service: "assemblyai", key: "aai_good_123" })).toMatchObject({ ok: true });
    tavilySearch.mockRejectedValue(new Error("401 Unauthorized"));
    expect(await testKey({ service: "tavily", key: "tvly_bad_123" })).toMatchObject({ ok: false, message: "Tavily rejected this key." });
  });
});

describe("POST /api/captions/token (AssemblyAI)", () => {
  const tokenRequest = (headers: Record<string, string>) =>
    captionToken.POST(new Request("http://localhost/api/captions/token", { method: "POST", headers }));

  it("asks for a key when none is sent", async () => {
    const response = await tokenRequest({});
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a temporary token from the current endpoint", async () => {
    fetchMock.mockResolvedValueOnce(json({ token: "temp-123", expires_in_seconds: 60 }));
    const response = await tokenRequest({ "x-assemblyai-key": "aai_good_123" });
    expect(await response.json()).toEqual({ token: "temp-123" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://token.assemblyai.com/v1/token");
    expect(init.headers.Authorization).toBe("aai_good_123");
    expect(JSON.parse(init.body)).toMatchObject({ product: "streaming", expires_in_seconds: 60 });
  });

  it("reports a rejected key (AssemblyAI answers 404 'Invalid API key')", async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: "Invalid API key" }, 404));
    const response = await tokenRequest({ "x-assemblyai-key": "aai_bad_123" });
    expect(response.status).toBe(401);
    expect((await response.json()).error).toContain("rejected the API key");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the older v3 token endpoint when the new one does not exist", async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: "Not Found" }, 404)).mockResolvedValueOnce(json({ token: "legacy-token" }));
    expect(await (await tokenRequest({ "x-assemblyai-key": "aai_good_123" })).json()).toEqual({ token: "legacy-token" });
    expect(fetchMock.mock.calls[1][0]).toContain("streaming.assemblyai.com/v3/token");
  });

  it("reports network failures", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    const response = await tokenRequest({ "x-assemblyai-key": "aai_good_123" });
    expect(response.status).toBe(502);
  });
});
