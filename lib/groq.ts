import Groq from 'groq-sdk';
import { recordRateHeaders } from './rateBudget';
import { hashKey } from './requestKeys';

// gpt-oss-120b follows the grounding rules far better than gpt-oss-20b (fewer invented
// details). Customers choose the model in Settings → Answer model (lib/models.ts); this is
// the default for requests that do not send one.
export const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

// One client per customer key (keys come from each customer's Settings), so connections
// are reused between answers.
const shared = globalThis as typeof globalThis & { __groqClients?: Map<string, Groq> };
const clients = (shared.__groqClients ??= new Map());
const MAX_CLIENTS = 50;

/** fetch that keeps the per-minute token budget each Groq reply reports (lib/rateBudget.ts). */
export function budgetFetch(apiKey: string, base: typeof fetch = (...args) => globalThis.fetch(...args)): typeof fetch {
  return async (input, init) => {
    const response = await base(input, init);
    try {
      const model = typeof init?.body === 'string' ? (JSON.parse(init.body) as { model?: unknown }).model : undefined;
      if (typeof model === 'string') recordRateHeaders(apiKey, model, response.headers);
    } catch {
      // Not a JSON request body: nothing to record.
    }
    return response;
  };
}

export function groqClient(apiKey: string): Groq {
  const id = hashKey(apiKey);
  let client = clients.get(id);
  if (!client) {
    if (clients.size >= MAX_CLIENTS) clients.delete(clients.keys().next().value!);
    client = new Groq({ apiKey, fetch: budgetFetch(apiKey) });
    clients.set(id, client);
  }
  return client;
}
