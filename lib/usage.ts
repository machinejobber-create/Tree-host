"use client";


import { isDesktopApp } from "./desktop";
import { loadKeys } from "./settings";
import { useEffect, useSyncExternalStore } from "react";
import type { GroqPart, UsageReport } from "./usageReport";

import { applyReport, dayKey, emptyDay, emptyStore, type DayUsage, type GroqTotals, type MinuteBudget, type UsageStore } from "./usageTotals";
export { dayKey } from "./usageTotals";
export type { DayUsage, GroqTotals, MinuteBudget, UsageStore } from "./usageTotals";

function usesAccountUsage() {
  return typeof document !== "undefined" && !!document.querySelector("[data-account-usage]");
}

// What this browser used, by day, for the Usage page: Groq tokens per model, Pinecone
// embedding tokens, Tavily searches and caption minutes. Each person uses their own keys,
// so usage is kept in their browser (localStorage), like the keys. Costs are estimates
// from the published prices below; the services' own dashboards are the bill.

const STORAGE_KEY = "usage";
const CHANGED = "usage-changed";
const KEEP_DAYS = 400;

// What each service gives free. Groq's are per model, on the free plan; the caption
// services give a one-time credit in US$ to new accounts.
export const FREE = {
  groq: { requestsPerDay: 1000, tokensPerDay: 200_000, tokensPerMinute: 8000 },
  tavilySearchesPerMonth: 1000,
  captionCredit: { assemblyai: 50, deepgram: 200 } as Record<string, number>,
};

/** Pinecone Starter's free embedding tokens a month (doubled until the end of 2026). */
export function freeEmbedTokens(month: string) {
  return month <= "2026-12" ? 10_000_000 : 5_000_000;
}

export const GROQ_PLAN_TPM = Number(process.env.NEXT_PUBLIC_GROQ_TOKENS_PER_MINUTE) || 250_000;

/** Prefer the limits returned by the provider over the configured plan. */
export function onFreeGroqPlan(budget: MinuteBudget | undefined) {
  return (budget?.limit || GROQ_PLAN_TPM) <= FREE.groq.tokensPerMinute;
}

/** Groq tokens (input and output) a model used on a day. */
export function groqTokens(day: DayUsage | undefined, model: string) {
  const parts = day?.groq[model];
  if (!parts) return { requests: 0, tokens: 0 };
  const totals = Object.values(parts).filter((t): t is GroqTotals => !!t);
  return { requests: totals.reduce((s, t) => s + t.requests, 0), tokens: totals.reduce((s, t) => s + t.prompt + t.completion, 0) };
}

/** Everything a caption provider cost in this browser, all days (free credits are one-time). */
export function captionCostAllTime(store: UsageStore, provider: string) {
  const seconds = Object.values(store.days).reduce((sum, day) => sum + (day.captionSeconds[provider] ?? 0), 0);
  return { seconds, cost: (seconds / 3600) * (PRICES.captionsPerHour[provider] ?? 0) };
}

// US$ per million tokens (Groq: input, cached input, output), per search, per hour of audio.
export const PRICES = {
  groq: {
    "openai/gpt-oss-120b": { input: 0.33, cached: 0.165, output: 0.71 },
    "openai/gpt-oss-20b": { input: 0.17, cached: 0.085, output: 0.36 },
  } as Record<string, { input: number; cached: number; output: number }>,
  captionsPerHour: { assemblyai: 0.3, deepgram: 0.35, sherpa: 0 } as Record<string, number>,
};

export const PART_NAMES: Record<GroqPart, string> = {
  first: "First sentences",
  answer: "Answers",
  summary: "Summaries",
  translate: "Translations",
  study: "Study notes",
};

function read(): UsageStore {
  if (typeof localStorage === "undefined") return emptyStore();
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<UsageStore> | null;
    if (!saved || typeof saved !== "object") return emptyStore();
    return { days: saved.days && typeof saved.days === "object" ? saved.days : {}, limits: saved.limits && typeof saved.limits === "object" ? saved.limits : {} };
  } catch {
    return emptyStore();
  }
}

let cached: { raw: string | null; store: UsageStore } | null = null;

/** The saved usage (the same object until it changes, as useSyncExternalStore needs). */
export function loadUsage(): UsageStore {
  const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
  if (!cached || cached.raw !== raw) cached = { raw, store: read() };
  return cached.store;
}

function update(change: (store: UsageStore, today: DayUsage) => void) {
  if (typeof localStorage === "undefined") return;
  const store = structuredClone(read());
  const key = dayKey();
  const today = (store.days[key] ??= emptyDay());
  change(store, today);
  const keys = Object.keys(store.days).sort();
  for (const old of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete store.days[old];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Storage full or blocked: usage is not counted, the app works on.
  }
  window.dispatchEvent(new Event(CHANGED));
}

/** Adds a provider report to the browser history when using a hosted deployment. */
export function recordUsage(report: Partial<UsageReport> | null | undefined, { answer = false } = {}) {
  if (!report || typeof report !== "object" || usesAccountUsage()) return;
  update((store, today) => applyReport(store, today, report, answer));
}

// Caption audio is counted in memory and saved every few seconds (chunks arrive many times a second).
const pendingCaptions: Record<string, number> = {};
const accountCaptions = new Map<string, { provider: string; seconds: number; ticket?: string; key?: string }>();
let captionTimer: ReturnType<typeof setTimeout> | undefined;

export function flushCaptionUsage() {
  clearTimeout(captionTimer);
  captionTimer = undefined;
  accountCaptions.forEach(({ provider, seconds, ticket, key }) => {
    for (let remaining = seconds; remaining > 0; remaining -= 60) {
      void fetch("/api/store/usage", {
        method: "POST", keepalive: true,
        headers: { "Content-Type": "application/json", ...(key && !ticket ? { "x-deepgram-key": key } : {}) },
        body: JSON.stringify({ provider, seconds: Math.min(remaining, 60), ticket }),
      }).catch(() => {});
    }
  });
  accountCaptions.clear();
  const entries = Object.entries(pendingCaptions).filter(([, seconds]) => seconds > 0);
  if (!entries.length) return;
  for (const [provider] of entries) delete pendingCaptions[provider];
  update((_, today) => {
    for (const [provider, seconds] of entries) today.captionSeconds[provider] = (today.captionSeconds[provider] ?? 0) + seconds;
  });
}

/** Counts seconds of audio streamed to a caption provider. */
export function countCaptionAudio(provider: string, seconds: number, ticket?: string, key?: string) {
  if (!(seconds > 0)) return;
  if (usesAccountUsage()) {
    if (!ticket && !(provider === "deepgram" && key)) return;
    const id = provider + ":" + (ticket || key);
    const entry = accountCaptions.get(id) ?? { provider, seconds: 0, ticket, key };
    entry.seconds += seconds;
    accountCaptions.set(id, entry);
  } else {
    pendingCaptions[provider] = (pendingCaptions[provider] ?? 0) + seconds;
  }
  captionTimer ??= setTimeout(flushCaptionUsage, 10_000);
}

if (typeof window !== "undefined") window.addEventListener("pagehide", flushCaptionUsage);

export function clearUsage() {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === STORAGE_KEY) onChange(); };
  window.addEventListener(CHANGED, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

const SERVER_STORE = emptyStore();

let accountStore = SERVER_STORE;
let requestVersion = 0;
export async function refreshAccountUsage() {
  if (!usesAccountUsage()) return;
  const version = ++requestVersion;
  try {
    const headers: Record<string, string> = {};
    if (isDesktopApp()) {
      const keys = loadKeys();
      for (const provider of ["groq", "pinecone", "tavily", "assemblyai", "deepgram"] as const) {
        if (keys[provider]) headers[`x-${provider}-key`] = keys[provider];
      }
    }
    const response = await fetch("/api/store/usage", { cache: "no-store", headers });
    if (!response.ok) throw new Error("Usage unavailable");
    const store: UsageStore = await response.json();
    if (version !== requestVersion) return;
    accountStore = store;
    window.dispatchEvent(new Event(CHANGED));
  } catch {
    // Keep the latest snapshot until the next refresh.
  }
}

export function useUsage(shared = false): UsageStore {
  useEffect(() => {
    if (!shared) return;
    void refreshAccountUsage();
    const timer = window.setInterval(refreshAccountUsage, 10_000);
    window.addEventListener("focus", refreshAccountUsage);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshAccountUsage);
    };
  }, [shared]);
  return useSyncExternalStore(subscribe, shared ? () => accountStore : loadUsage, () => SERVER_STORE);
}

// ---- Totals and costs ----

export function groqCost(model: string, totals: GroqTotals) {
  const price = PRICES.groq[model];
  if (!price) return 0;
  const fresh = Math.max(0, totals.prompt - totals.cached);
  return (fresh * price.input + totals.cached * price.cached + totals.completion * price.output) / 1_000_000;
}

export function sumTotals(list: GroqTotals[]): GroqTotals {
  return list.reduce(
    (sum, t) => ({ requests: sum.requests + t.requests, prompt: sum.prompt + t.prompt, cached: sum.cached + t.cached, completion: sum.completion + t.completion }),
    { requests: 0, prompt: 0, cached: 0, completion: 0 },
  );
}

export interface DayCost {
  groq: Record<string, number>;
  total: number;
}

export function dayCost(day: DayUsage): DayCost {
  const groq: Record<string, number> = {};
  for (const [model, parts] of Object.entries(day.groq)) {
    groq[model] = Object.values(parts).reduce((sum, totals) => sum + (totals ? groqCost(model, totals) : 0), 0);
  }
  const total = Object.values(groq).reduce((sum, cost) => sum + cost, 0);
  return { groq, total };
}

/** The days of one month ("2026-11"), added together. */
export function monthUsage(store: UsageStore, month: string): DayUsage {
  const total = emptyDay();
  for (const [key, day] of Object.entries(store.days)) {
    if (!key.startsWith(month)) continue;
    total.answers += day.answers;
    total.embedTokens += day.embedTokens;
    total.webSearches += day.webSearches;
    for (const [provider, seconds] of Object.entries(day.captionSeconds)) {
      total.captionSeconds[provider] = (total.captionSeconds[provider] ?? 0) + seconds;
    }
    for (const [model, parts] of Object.entries(day.groq)) {
      for (const [part, totals] of Object.entries(parts)) {
        if (!totals) continue;
        const into = ((total.groq[model] ??= {})[part as GroqPart] ??= { requests: 0, prompt: 0, cached: 0, completion: 0 });
        into.requests += totals.requests;
        into.prompt += totals.prompt;
        into.cached += totals.cached;
        into.completion += totals.completion;
      }
    }
  }
  return total;
}

export function emptyDayUsage() {
  return emptyDay();
}

/** Tokens a model has left this minute now, refilling steadily over a minute since Groq said. */
export function minuteLeft(budget: MinuteBudget, now = Date.now()) {
  const refilled = Math.min(1, Math.max(0, (now - budget.at) / 60_000));
  return Math.round(budget.left + (budget.limit - budget.left) * refilled);
}

/** Requests a model has left today now: Groq's count, refilling steadily until its reset time. */
export function requestsLeftNow(budget: MinuteBudget, now = Date.now()): number | null {
  if (budget.requestsLimit === undefined || budget.requestsLeft === undefined) return null;
  const resetAt = budget.requestsResetAt ?? budget.at;
  if (now >= resetAt) return budget.requestsLimit;
  const refilled = resetAt > budget.at ? (now - budget.at) / (resetAt - budget.at) : 1;
  return Math.round(budget.requestsLeft + (budget.requestsLimit - budget.requestsLeft) * Math.max(0, refilled));
}
