import { Pinecone } from '@pinecone-database/pinecone';
import { hashKey, redact } from './requestKeys';

export const EMBEDDING_DIMENSIONS = 768;
export const EMBEDDING_MODEL = 'llama-text-embed-v2';
// Pinecone accepts at most 96 inputs per llama-text-embed-v2 request.
const MAX_BATCH = 96;

const shared = globalThis as typeof globalThis & { __pineconeClients?: Map<string, Pinecone> };
const clients = (shared.__pineconeClients ??= new Map());
const MAX_CLIENTS = 50;

// Waits before retrying a Pinecone request whose connection failed.
const RETRY_DELAYS_MS = [300, 1000];

/**
 * `fetch` that retries a request whose connection failed (no response at all: a dropped
 * connection, a DNS or VPN hiccup). Pinecone requests are safe to repeat: listing, searching
 * and embedding change nothing, and an upload or delete gives the same result twice.
 * Responses, including errors such as 401 or 429, are returned as they are.
 */
export function retryingFetch(base: typeof fetch, delays = RETRY_DELAYS_MS): typeof fetch {
  return async (input, init) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await base(input, init);
      } catch (error) {
        const aborted = init?.signal?.aborted || (error as { name?: string })?.name === 'AbortError';
        if (aborted || attempt >= delays.length) throw error;
        await new Promise(resolve => setTimeout(resolve, delays[attempt]));
      }
    }
  };
}

/** One Pinecone client per customer key (keys come from each customer's Settings). */
export function getPinecone(apiKey: string): Pinecone {
  const id = hashKey(apiKey);
  let client = clients.get(id);
  if (!client) {
    if (clients.size >= MAX_CLIENTS) clients.delete(clients.keys().next().value!);
    // Next.js wraps the global fetch for its data cache; Pinecone calls are never cacheable,
    // so use the original fetch and skip that layer.
    const original = (globalThis.fetch as typeof fetch & { _nextOriginalFetch?: typeof fetch })._nextOriginalFetch;
    client = new Pinecone({ apiKey, fetchApi: retryingFetch(original ?? globalThis.fetch.bind(globalThis)) });
    clients.set(id, client);
  }
  return client;
}

export async function generateEmbeddings(
  apiKey: string,
  texts: string[],
  inputType: 'passage' | 'query' = 'passage',
): Promise<number[][]> {
  const pinecone = getPinecone(apiKey);
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += MAX_BATCH) {
    const batch = texts.slice(start, start + MAX_BATCH);
    let result;
    try {
      result = await pinecone.inference.embed(EMBEDDING_MODEL, batch, {
        inputType,
        // SDK v6 types only allow strings, but the API requires a numeric dimension.
        // @ts-expect-error Pinecone inference accepts a numeric dimension.
        dimension: EMBEDDING_DIMENSIONS,
        truncate: 'END',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Request failed';
      throw new Error(`Pinecone embedding request failed: ${redact(message, apiKey)}`);
    }
    for (const embedding of result.data) {
      const values = embedding && 'values' in embedding ? embedding.values : undefined;
      if (!Array.isArray(values) || values.length !== EMBEDDING_DIMENSIONS || !values.every(Number.isFinite)) {
        throw new Error('Pinecone returned an invalid embedding vector.');
      }
      vectors.push(values);
    }
  }
  if (vectors.length !== texts.length) throw new Error('Pinecone returned the wrong number of embeddings.');
  return vectors;
}
