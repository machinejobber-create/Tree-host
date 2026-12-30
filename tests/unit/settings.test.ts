// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStorageCheck } from "@/lib/sessions";
import { apiHeaders, clearKeys, EMPTY_KEYS, hasAnyKey, loadComputerKeys, loadKeys, missingRequiredKeys, saveKeys } from "@/lib/settings";

beforeEach(() => localStorage.clear());

describe("settings", () => {
  it("loads defaults when nothing is saved", () => {
    expect(loadKeys()).toEqual(EMPTY_KEYS);
  });

  it("saves and loads keys, trimming values", () => {
    saveKeys({ ...EMPTY_KEYS, groq: "gsk_abc" });
    localStorage.setItem("apiKeys", JSON.stringify({ ...JSON.parse(localStorage.getItem("apiKeys")!), deepgram: "  dg_key  " }));
    expect(loadKeys()).toMatchObject({ groq: "gsk_abc", deepgram: "dg_key" });
  });

  it("repairs invalid or missing values", () => {
    localStorage.setItem("apiKeys", JSON.stringify({ captionProvider: "nonsense", pineconeIndex: "", sherpaUrl: "", groq: 42 }));
    expect(loadKeys()).toMatchObject({ captionProvider: "assemblyai", pineconeIndex: "interview-docs", sherpaUrl: "ws://localhost:6006", groq: "" });
    localStorage.setItem("apiKeys", "not json");
    expect(loadKeys()).toEqual(EMPTY_KEYS);
  });

  it("builds request headers only for keys that are set", () => {
    expect(apiHeaders(EMPTY_KEYS)).toEqual({});
    const headers = apiHeaders({ ...EMPTY_KEYS, groq: "g", pinecone: "p", tavily: "t" }, "session-1");
    expect(headers).toEqual({
      "x-groq-key": "g",
      "x-groq-model": "openai/gpt-oss-120b",
      "x-pinecone-key": "p",
      "x-pinecone-index": "interview-docs",
      "x-tavily-key": "t",
      "x-session-namespace": "session-1",
    });
  });

  it("uses gpt-oss-120b unless gpt-oss-20b is chosen", () => {
    expect(EMPTY_KEYS.groqModel).toBe("openai/gpt-oss-120b");
    localStorage.setItem("apiKeys", JSON.stringify({ groqModel: "openai/gpt-oss-20b" }));
    expect(loadKeys().groqModel).toBe("openai/gpt-oss-20b");
    localStorage.setItem("apiKeys", JSON.stringify({ groqModel: "some-other-model" }));
    expect(loadKeys().groqModel).toBe("openai/gpt-oss-120b");
    expect(apiHeaders({ ...EMPTY_KEYS, groq: "g", groqModel: "openai/gpt-oss-20b" })["x-groq-model"]).toBe("openai/gpt-oss-20b");
  });

  it("requires Groq and the chosen caption provider's setting", () => {
    // AssemblyAI is the default caption model.
    expect(missingRequiredKeys(EMPTY_KEYS)).toEqual(["Groq API key", "AssemblyAI API key"]);
    expect(missingRequiredKeys({ ...EMPTY_KEYS, groq: "g", captionProvider: "deepgram" })).toEqual(["Deepgram API key"]);
    // Sherpa-ONNX needs only its (default) server address.
    expect(missingRequiredKeys({ ...EMPTY_KEYS, groq: "g", captionProvider: "sherpa" })).toEqual([]);
    expect(missingRequiredKeys({ ...EMPTY_KEYS, groq: "g", captionProvider: "sherpa", sherpaUrl: "localhost:6006" })).toEqual(["Sherpa-ONNX server address"]);
  });
});

describe("keys saved on this computer (shared by every Chrome profile)", () => {
  let onComputer: Record<string, string> | null = null;
  beforeEach(() => {
    onComputer = null;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === "/api/store/status") return new Response(JSON.stringify({ local: true }));
      if (init.method === "PUT") onComputer = JSON.parse(init.body as string);
      if (init.method === "DELETE") onComputer = null;
      return new Response(JSON.stringify(init.method && init.method !== "GET" ? { ok: true } : { keys: onComputer }));
    }));
    resetStorageCheck();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetStorageCheck();
  });

  it("saves keys on the computer as well as in this browser, and removes them from both", async () => {
    await saveKeys({ ...EMPTY_KEYS, groq: "gsk_abc" });
    expect(onComputer).toMatchObject({ groq: "gsk_abc" });
    expect(loadKeys().groq).toBe("gsk_abc");
    await clearKeys();
    expect(onComputer).toBeNull();
    expect(localStorage.getItem("apiKeys")).toBeNull();
  });

  it("loads the computer's keys in another profile, cleaned up", async () => {
    expect(await loadComputerKeys()).toBeNull();
    onComputer = { groq: " gsk_from_profile_a ", captionProvider: "nonsense" };
    const keys = await loadComputerKeys();
    expect(keys).toMatchObject({ groq: "gsk_from_profile_a", captionProvider: "assemblyai", pineconeIndex: "interview-docs" });
    expect(hasAnyKey(keys!)).toBe(true);
    expect(hasAnyKey(EMPTY_KEYS)).toBe(false);
  });
});
