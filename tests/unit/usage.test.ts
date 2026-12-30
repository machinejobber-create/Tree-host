import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  captionCostAllTime, countCaptionAudio, dayCost, dayKey, flushCaptionUsage, freeEmbedTokens, groqCost, groqTokens, loadUsage,
  minuteLeft, monthUsage, onFreeGroqPlan, recordUsage, requestsLeftNow,
} from "@/lib/usage";
import { groqUsageOf } from "@/lib/usageReport";

function fakeStorage() {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  });
  vi.stubGlobal("window", new EventTarget());
}

beforeEach(fakeStorage);
afterEach(() => vi.unstubAllGlobals());

describe("usage counted in this browser", () => {
  it("adds up an answer's Groq requests, embeddings and web searches for today", () => {
    recordUsage({
      groq: [
        { model: "openai/gpt-oss-20b", part: "first", prompt: 5000, cached: 0, completion: 80 },
        { model: "openai/gpt-oss-120b", part: "answer", prompt: 7000, cached: 4000, completion: 600 },
      ],
      embedTokens: 300,
      webSearches: 1,
    }, { answer: true });
    recordUsage({ groq: [{ model: "openai/gpt-oss-120b", part: "answer", prompt: 1000, cached: 0, completion: 100 }] }, { answer: true });
    const today = loadUsage().days[dayKey()]!;
    expect(today.answers).toBe(2);
    expect(today.groq["openai/gpt-oss-120b"]!.answer).toEqual({ requests: 2, prompt: 8000, cached: 4000, completion: 700 });
    expect(today.groq["openai/gpt-oss-20b"]!.first!.requests).toBe(1);
    expect(today.embedTokens).toBe(300);
    expect(today.webSearches).toBe(1);
  });

  it("ignores missing or malformed reports", () => {
    recordUsage(null);
    recordUsage({ groq: [{ model: 5 } as never] });
    expect(Object.values(loadUsage().days).every(day => !Object.keys(day.groq).length)).toBe(true);
  });

  it("keeps Groq's per-minute budget from the latest answer", () => {
    recordUsage({ groq: [], limits: { "openai/gpt-oss-120b": { left: 2000, limit: 8000 } } });
    const budget = loadUsage().limits["openai/gpt-oss-120b"]!;
    expect(budget).toMatchObject({ left: 2000, limit: 8000 });
    expect(minuteLeft(budget, budget.at + 30_000)).toBe(5000);
    expect(minuteLeft(budget, budget.at + 120_000)).toBe(8000);
  });

  it("counts caption audio per provider", () => {
    countCaptionAudio("assemblyai", 1800);
    countCaptionAudio("assemblyai", 1800);
    countCaptionAudio("sherpa", 600);
    flushCaptionUsage();
    expect(loadUsage().days[dayKey()]!.captionSeconds).toEqual({ assemblyai: 3600, sherpa: 600 });
  });
});

describe("estimated cost", () => {
  it("bills cached input at half price", () => {
    // 1M fresh + 1M cached input, 1M output on gpt-oss-120b: 0.33 + 0.165 + 0.71.
    expect(groqCost("openai/gpt-oss-120b", { requests: 1, prompt: 2_000_000, cached: 1_000_000, completion: 1_000_000 })).toBeCloseTo(1.205);
  });

  it("counts only Groq toward estimated spend for the configured plans", () => {
    recordUsage({ groq: [{ model: "openai/gpt-oss-20b", part: "translate", prompt: 1_000_000, cached: 0, completion: 0 }], webSearches: 10, embedTokens: 1_000_000 });
    countCaptionAudio("assemblyai", 3600);
    flushCaptionUsage();
    const store = loadUsage();
    const cost = dayCost(store.days[dayKey()]!);
    expect(cost.groq["openai/gpt-oss-20b"]).toBeCloseTo(0.17);
    expect(cost.total).toBeCloseTo(0.17);
    expect(dayCost(monthUsage(store, dayKey().slice(0, 7))).total).toBeCloseTo(0.17);
  });
});

describe("Groq's usage block", () => {
  it("reads input, cached and output tokens", () => {
    expect(groqUsageOf("m", "answer", { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } }))
      .toEqual({ model: "m", part: "answer", prompt: 100, cached: 60, completion: 20 });
    expect(groqUsageOf("m", "answer", undefined)).toBeNull();
  });
});

describe("free allowances", () => {
  it("keeps Groq's requests left today, refilling until its reset time", () => {
    recordUsage({ groq: [], limits: { "openai/gpt-oss-120b": { left: 7000, limit: 8000, requestsLeft: 900, requestsLimit: 1000, requestsResetMs: 100_000 } } });
    const budget = loadUsage().limits["openai/gpt-oss-120b"]!;
    expect(requestsLeftNow(budget, budget.at)).toBe(900);
    expect(requestsLeftNow(budget, budget.at + 50_000)).toBe(950);
    expect(requestsLeftNow(budget, budget.at + 100_000)).toBe(1000);
  });

  it("a reply without the minute's tokens keeps the last ones known", () => {
    recordUsage({ groq: [], limits: { "openai/gpt-oss-20b": { left: 3000, limit: 8000 } } });
    recordUsage({ groq: [], limits: { "openai/gpt-oss-20b": { left: 0, limit: 0, requestsLeft: 10, requestsLimit: 1000 } } });
    expect(loadUsage().limits["openai/gpt-oss-20b"]).toMatchObject({ left: 3000, limit: 8000, requestsLeft: 10 });
  });

  it("tells the free Groq plan from a paid one", () => {
    expect(onFreeGroqPlan(undefined)).toBe(false);
    expect(onFreeGroqPlan({ left: 1, limit: 8000, at: 0 })).toBe(true);
    expect(onFreeGroqPlan({ left: 1, limit: 250_000, at: 0 })).toBe(false);
  });

  it("counts each model's tokens today, and caption credit used on every day", () => {
    recordUsage({ groq: [{ model: "openai/gpt-oss-120b", part: "answer", prompt: 7000, cached: 0, completion: 500 }] });
    expect(groqTokens(loadUsage().days[dayKey()], "openai/gpt-oss-120b")).toEqual({ requests: 1, tokens: 7500 });
    countCaptionAudio("assemblyai", 7200);
    flushCaptionUsage();
    expect(captionCostAllTime(loadUsage(), "assemblyai").cost).toBeCloseTo(0.6);
  });

  it("Pinecone's free embedding tokens are doubled until the end of 2026", () => {
    expect(freeEmbedTokens("2026-11")).toBe(10_000_000);
    expect(freeEmbedTokens("2027-01")).toBe(5_000_000);
  });
});
