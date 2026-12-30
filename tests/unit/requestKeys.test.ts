import { describe, expect, it } from "vitest";
import { docScope, hashKey, InvalidRequestError, readKeys, redact } from "@/lib/requestKeys";

const request = (headers: Record<string, string>) => new Request("http://localhost/api/x", { headers });

describe("readKeys", () => {
  it("reads keys and the session namespace from headers", () => {
    const keys = readKeys(request({
      "x-groq-key": "gsk_1234567890",
      "x-pinecone-key": "pc_1234567890",
      "x-pinecone-index": "my-index",
      "x-tavily-key": "tvly-1234567890",
      "x-session-namespace": "session-abc",
    }));
    expect(keys.groq).toBe("gsk_1234567890");
    expect(keys.tavily).toBe("tvly-1234567890");
    expect(keys.docs).toMatchObject({ apiKey: "pc_1234567890", indexName: "my-index", namespace: "session-abc" });
  });

  it("uses the default index and no documents without a Pinecone key", () => {
    expect(readKeys(request({})).docs).toBeNull();
    expect(readKeys(request({ "x-pinecone-key": "pc_1234567890" })).docs?.indexName).toBe("interview-docs");
  });

  it("reads the chosen answer model, ignoring models that cannot be chosen", () => {
    const withModel = (model: string) => readKeys(new Request("http://localhost/", { headers: { "x-groq-model": model } })).model;
    expect(withModel("openai/gpt-oss-20b")).toBe("openai/gpt-oss-20b");
    expect(withModel("openai/gpt-oss-120b")).toBe("openai/gpt-oss-120b");
    expect(withModel("llama-3.3-70b-versatile")).toBeUndefined();
  });

  it("ignores malformed keys", () => {
    expect(readKeys(request({ "x-groq-key": "short" })).groq).toBeUndefined();
    expect(readKeys(request({ "x-groq-key": "has spaces in it" })).groq).toBeUndefined();
  });

  it("rejects unsafe namespaces and index names", () => {
    expect(() => readKeys(request({ "x-session-namespace": "../other" }))).toThrow(InvalidRequestError);
    expect(() => readKeys(request({ "x-pinecone-key": "pc_1234567890", "x-pinecone-index": "Bad_Index" }))).toThrow(InvalidRequestError);
  });
});

describe("docScope", () => {
  it("separates caches per key, index and session without exposing the key", () => {
    const a = docScope("secret-key-1", "idx", "session-a");
    const b = docScope("secret-key-1", "idx", "session-b");
    const c = docScope("secret-key-2", "idx", "session-a");
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    expect(a.id).not.toContain("secret-key-1");
    expect(a.id.startsWith(hashKey("secret-key-1"))).toBe(true);
  });
});

describe("redact", () => {
  it("removes every secret from a message", () => {
    expect(redact("bad key sk-1 and sk-1 and sk-2", "sk-1", "sk-2", undefined)).toBe("bad key [redacted] and [redacted] and [redacted]");
  });
});
