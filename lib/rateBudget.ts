import { hashKey } from './requestKeys';

// Groq's per-minute token budget for each key and model, as Groq last reported it in its
// response headers (x-ratelimit-*-tokens). Used to decide, before an answer starts, whether
// the answer model has room for both of its requests (lib/groq.ts records every reply).

export interface TokenBudget {
  // Tokens per minute for this model on this key's plan (8,000 on the free plan).
  limit: number;
  // Tokens left when Groq replied.
  remaining: number;
  // How long Groq said it takes to refill completely, in ms.
  resetMs: number;
  // When Groq replied (ms since 1970).
  at: number;
}

// Requests per day (Groq's x-ratelimit-*-requests headers measure the day).
export interface DailyRequests {
  limit: number;
  remaining: number;
  // How long until the day's requests are all back, in ms, from `at`.
  resetMs: number;
  at: number;
}

const shared = globalThis as typeof globalThis & { __groqBudgets?: Map<string, TokenBudget>; __groqDaily?: Map<string, DailyRequests> };
const budgets = (shared.__groqBudgets ??= new Map());
const daily = (shared.__groqDaily ??= new Map());
const MAX_BUDGETS = 200;

const id = (apiKey: string, model: string) => `${hashKey(apiKey)}|${model}`;

/** "7.66s", "1m2.5s", "250ms" (Groq's reset format) in ms; null when unreadable. */
export function parseReset(value: string | null): number | null {
  if (!value) return null;
  let total = 0;
  let matched = '';
  for (const [whole, amount, unit] of Array.from(value.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g))) {
    total += Number(amount) * (unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : unit === 's' ? 1000 : 1);
    matched += whole;
  }
  return matched === value.trim() && matched ? total : null;
}

/** Keeps what one Groq reply says about the model's per-minute tokens. */
export function recordRateHeaders(apiKey: string, model: string, headers: Headers, now = Date.now()) {
  const dayLimit = Number(headers.get('x-ratelimit-limit-requests'));
  const dayRemaining = Number(headers.get('x-ratelimit-remaining-requests'));
  if (headers.get('x-ratelimit-limit-requests') && dayLimit > 0 && Number.isFinite(dayRemaining)) {
    const key = id(apiKey, model);
    daily.delete(key);
    if (daily.size >= MAX_BUDGETS) daily.delete(daily.keys().next().value!);
    daily.set(key, {
      limit: dayLimit,
      remaining: Math.max(0, Math.min(dayLimit, dayRemaining)),
      resetMs: parseReset(headers.get('x-ratelimit-reset-requests')) ?? 0,
      at: now,
    });
  }
  const limit = Number(headers.get('x-ratelimit-limit-tokens'));
  const remaining = Number(headers.get('x-ratelimit-remaining-tokens'));
  if (!headers.get('x-ratelimit-limit-tokens') || !Number.isFinite(limit) || limit <= 0 || !Number.isFinite(remaining)) return;
  const resetMs = parseReset(headers.get('x-ratelimit-reset-tokens')) ?? 60_000;
  const key = id(apiKey, model);
  budgets.delete(key);
  if (budgets.size >= MAX_BUDGETS) budgets.delete(budgets.keys().next().value!);
  budgets.set(key, { limit, remaining: Math.max(0, Math.min(limit, remaining)), resetMs, at: now });
}

/** Tokens the model has left now (refilling steadily since Groq's reply); null when unknown. */
export function tokensLeft(apiKey: string, model: string, now = Date.now()): { left: number; limit: number } | null {
  const budget = budgets.get(id(apiKey, model));
  if (!budget) return null;
  const used = budget.limit - budget.remaining;
  const refilled = budget.resetMs > 0 ? Math.min(1, Math.max(0, (now - budget.at) / budget.resetMs)) : 1;
  return { left: Math.round(budget.remaining + used * refilled), limit: budget.limit };
}

/** Takes an estimate off the budget at once, so answers started together see each other. */
export function reserveTokens(apiKey: string, model: string, tokens: number, now = Date.now()) {
  const current = tokensLeft(apiKey, model, now);
  const budget = budgets.get(id(apiKey, model));
  if (!current || !budget) return;
  budgets.set(id(apiKey, model), { ...budget, remaining: Math.max(0, current.left - tokens), at: now, resetMs: budget.resetMs });
}

/** About how many tokens a text is (English averages about 4 characters per token). */
export function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

/**
 * The model for an answer's first sentence. The rest of the answer always uses the answer
 * model, so when that model's minute has no room for both requests, the first sentence goes
 * to the other model (each model has its own per-minute budget). Unknown budgets (no reply
 * from Groq yet) count as room.
 */
export function firstSentenceModelFor(
  answerModel: string,
  otherModel: string,
  answerLeft: number | null,
  otherLeft: number | null,
  firstNeeds: number,
  restNeeds: number,
): string {
  if (answerLeft === null || answerLeft >= firstNeeds + restNeeds || otherModel === answerModel) return answerModel;
  return otherLeft === null || otherLeft >= firstNeeds ? otherModel : answerModel;
}

/** Requests the model has left today as Groq last said; null when unknown. */
export function requestsToday(apiKey: string, model: string): DailyRequests | null {
  return daily.get(id(apiKey, model)) ?? null;
}

/** What Groq last said about each model's limits, for the Usage page. */
export function limitsFor(apiKey: string, models: string[], now = Date.now()) {
  const limits: Record<string, { left: number; limit: number; requestsLeft?: number; requestsLimit?: number; requestsResetMs?: number }> = {};
  for (const model of models) {
    const minute = tokensLeft(apiKey, model, now);
    const day = requestsToday(apiKey, model);
    if (!minute && !day) continue;
    limits[model] = {
      left: minute?.left ?? 0,
      limit: minute?.limit ?? 0,
      ...(day ? { requestsLeft: day.remaining, requestsLimit: day.limit, requestsResetMs: Math.max(0, day.resetMs - (now - day.at)) } : {}),
    };
  }
  return limits;
}

/** For tests. */
export function resetBudgets() {
  budgets.clear();
  daily.clear();
}
