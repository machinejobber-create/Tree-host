import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  estimateTokens, firstSentenceModelFor, limitsFor, parseReset, recordRateHeaders, reserveTokens, resetBudgets, tokensLeft,
} from "@/lib/rateBudget";
import { budgetFetch } from "@/lib/groq";

const KEY = "gsk_budget_test_1";
const BIG = "openai/gpt-oss-120b";
const SMALL = "openai/gpt-oss-20b";

function headers(limit: number, remaining: number, reset = "60s") {
  return new Headers({
    "x-ratelimit-limit-tokens": String(limit),
    "x-ratelimit-remaining-tokens": String(remaining),
    "x-ratelimit-reset-tokens": reset,
  });
}

beforeEach(() => resetBudgets());

describe("Groq's per-minute token budget", () => {
  it("reads Groq's reset times", () => {
    expect(parseReset("7.66s")).toBe(7660);
    expect(parseReset("1m2.5s")).toBe(62_500);
    expect(parseReset("250ms")).toBe(250);
    expect(parseReset("soon")).toBeNull();
    expect(parseReset(null)).toBeNull();
  });

  it("is unknown until Groq has replied", () => {
    expect(tokensLeft(KEY, BIG)).toBeNull();
  });

  it("refills steadily until Groq's reset time", () => {
    recordRateHeaders(KEY, BIG, headers(8000, 2000, "60s"), 0);
    expect(tokensLeft(KEY, BIG, 0)).toEqual({ left: 2000, limit: 8000 });
    expect(tokensLeft(KEY, BIG, 30_000)).toEqual({ left: 5000, limit: 8000 });
    expect(tokensLeft(KEY, BIG, 90_000)).toEqual({ left: 8000, limit: 8000 });
  });

  it("keeps each key and model apart", () => {
    recordRateHeaders(KEY, BIG, headers(8000, 100), 0);
    expect(tokensLeft(KEY, SMALL, 0)).toBeNull();
    expect(tokensLeft("gsk_other_key_22", BIG, 0)).toBeNull();
  });

  it("takes reserved tokens off at once", () => {
    recordRateHeaders(KEY, BIG, headers(8000, 8000), 0);
    reserveTokens(KEY, BIG, 5000, 0);
    expect(tokensLeft(KEY, BIG, 0)!.left).toBe(3000);
  });

  it("ignores replies without rate-limit headers", () => {
    recordRateHeaders(KEY, BIG, new Headers(), 0);
    expect(tokensLeft(KEY, BIG, 0)).toBeNull();
  });

  it("records the budget from every Groq reply", async () => {
    const base = vi.fn(async () => new Response("{}", { headers: headers(250_000, 240_000) }));
    await budgetFetch(KEY, base as unknown as typeof fetch)("https://api.groq.com/x", { method: "POST", body: JSON.stringify({ model: SMALL }) });
    expect(tokensLeft(KEY, SMALL)!.limit).toBe(250_000);
  });

  it("estimates about 4 characters per token", () => {
    expect(estimateTokens("a".repeat(400))).toBe(100);
  });
});

describe("the model for an answer's first sentence", () => {
  it("is the answer model when its minute has room for both requests, or is unknown", () => {
    expect(firstSentenceModelFor(BIG, SMALL, 20_000, 8000, 5000, 9000)).toBe(BIG);
    expect(firstSentenceModelFor(BIG, SMALL, null, null, 5000, 9000)).toBe(BIG);
  });

  it("is the other model when the answer model has no room for both", () => {
    expect(firstSentenceModelFor(BIG, SMALL, 8000, 8000, 5000, 9000)).toBe(SMALL);
    expect(firstSentenceModelFor(BIG, SMALL, 8000, null, 5000, 9000)).toBe(SMALL);
  });

  it("stays on the answer model when the other model has no room either", () => {
    expect(firstSentenceModelFor(BIG, SMALL, 8000, 1000, 5000, 9000)).toBe(BIG);
  });
});

describe("Groq's requests per day", () => {
  it("are read from Groq's reply with the minute's tokens", () => {
    const h = headers(8000, 5000);
    h.set("x-ratelimit-limit-requests", "1000");
    h.set("x-ratelimit-remaining-requests", "990");
    h.set("x-ratelimit-reset-requests", "14m24s");
    recordRateHeaders(KEY, BIG, h, 0);
    expect(limitsFor(KEY, [BIG, SMALL], 60_000)).toEqual({
      [BIG]: { left: 8000, limit: 8000, requestsLeft: 990, requestsLimit: 1000, requestsResetMs: 864_000 - 60_000 },
    });
  });
});
