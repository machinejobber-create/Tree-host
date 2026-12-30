// What one request used, reported by the server with its reply (answers, translations,
// study notes) and added up in this browser by lib/usage.ts for the Usage page.

export type GroqPart = 'first' | 'answer' | 'summary' | 'translate' | 'study';

export interface GroqUsage {
  model: string;
  part: GroqPart;
  // Input tokens, of which `cached` Groq reused from its prompt cache (billed at half price).
  prompt: number;
  cached: number;
  // Output tokens (the model's silent reasoning included).
  completion: number;
}

export interface UsageReport {
  groq: GroqUsage[];
  // Pinecone embedding tokens (document search).
  embedTokens?: number;
  // Tavily searches.
  webSearches?: number;
  // What Groq last said about each model when the reply finished: tokens left this minute,
  // and requests left today (with how long until they are all back).
  limits?: Record<string, ModelLimits>;
}

export interface ModelLimits {
  left: number;
  limit: number;
  requestsLeft?: number;
  requestsLimit?: number;
  requestsResetMs?: number;
}

/** Groq's usage block (in a reply, or a stream's final chunk) as GroqUsage; null when absent. */
export function groqUsageOf(model: string, part: GroqPart, raw: unknown): GroqUsage | null {
  const usage = raw as {
    prompt_tokens?: unknown; completion_tokens?: unknown; cached_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown };
  } | null | undefined;
  if (typeof usage?.prompt_tokens !== 'number') return null;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens;
  return {
    model,
    part,
    prompt: usage.prompt_tokens,
    cached: typeof cached === 'number' ? cached : 0,
    completion: typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0,
  };
}

/** The usage block of a stream chunk (Groq sends it in the final chunk under x_groq). */
export function streamUsageOf(chunk: unknown): unknown {
  const c = chunk as { x_groq?: { usage?: unknown }; usage?: unknown } | null;
  return c?.x_groq?.usage ?? c?.usage ?? null;
}
