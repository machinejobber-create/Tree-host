import type { GroqPart, GroqUsage, UsageReport } from "./usageReport";

export interface GroqTotals {
  requests: number;
  prompt: number;
  cached: number;
  completion: number;
}

export interface DayUsage {
  // model → part (first sentence, answer, translation…) → totals
  groq: Record<string, Partial<Record<GroqPart, GroqTotals>>>;
  answers: number;
  embedTokens: number;
  webSearches: number;
  // caption provider id → seconds of audio streamed
  captionSeconds: Record<string, number>;
}

export interface MinuteBudget {
  // Tokens left this minute, of `limit` (0 when Groq has not said).
  left: number;
  limit: number;
  // When Groq reported it (ms since 1970).
  at: number;
  // Requests left today, of requestsLimit, all back by requestsResetAt (ms since 1970).
  requestsLeft?: number;
  requestsLimit?: number;
  requestsResetAt?: number;
}

export interface UsageStore {
  days: Record<string, DayUsage>;
  // What Groq last said about each model's limits (from the latest reply that used it).
  limits: Record<string, MinuteBudget>;
}

export const emptyDay = (): DayUsage => ({ groq: {}, answers: 0, embedTokens: 0, webSearches: 0, captionSeconds: {} });
export const emptyStore = (): UsageStore => ({ days: {}, limits: {} });

/** "2026-11-26" in this computer's time zone. */
export function dayKey(date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addGroq(day: DayUsage, usage: GroqUsage) {
  const parts = (day.groq[usage.model] ??= {});
  const totals = (parts[usage.part] ??= { requests: 0, prompt: 0, cached: 0, completion: 0 });
  totals.requests += 1;
  totals.prompt += usage.prompt;
  totals.cached += usage.cached;
  totals.completion += usage.completion;
}

/** Adds what one reply used (an answer, a translation, a study) to today. */
export function applyReport(store: UsageStore, today: DayUsage, report: Partial<UsageReport>, answer: boolean) {
  for (const usage of Array.isArray(report.groq) ? report.groq : []) {
    if (usage && typeof usage.model === "string" && typeof usage.prompt === "number") addGroq(today, usage);
  }
  if (answer) today.answers += 1;
  if (typeof report.embedTokens === "number") today.embedTokens += report.embedTokens;
  if (typeof report.webSearches === "number") today.webSearches += report.webSearches;
  if (report.limits && typeof report.limits === "object") {
    const at = Date.now();
    for (const [model, budget] of Object.entries(report.limits)) {
      if (typeof budget?.left !== "number" || typeof budget?.limit !== "number") continue;
      const previous = store.limits[model];
      // A reply without the minute's numbers keeps the last ones known.
      const minute = budget.limit > 0 ? { left: budget.left, limit: budget.limit, at } : previous ? { left: previous.left, limit: previous.limit, at: previous.at } : { left: 0, limit: 0, at };
      const day = typeof budget.requestsLeft === "number" && typeof budget.requestsLimit === "number"
        ? { requestsLeft: budget.requestsLeft, requestsLimit: budget.requestsLimit, requestsResetAt: at + (budget.requestsResetMs ?? 0) }
        : previous?.requestsLimit !== undefined
          ? { requestsLeft: previous.requestsLeft, requestsLimit: previous.requestsLimit, requestsResetAt: previous.requestsResetAt }
          : {};
      store.limits[model] = { ...minute, ...day };
    }
  }
}
