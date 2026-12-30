import { createHash } from 'crypto';
import { isAnswerModel } from './models';

// API keys come from each customer's Settings (stored in their browser) and travel with
// every request in these headers. The server uses them for that request only and never
// stores or logs them; the server's own .env keys are not used.
export const KEY_HEADERS = {
  groq: 'x-groq-key',
  pinecone: 'x-pinecone-key',
  pineconeIndex: 'x-pinecone-index',
  tavily: 'x-tavily-key',
  namespace: 'x-session-namespace',
  // The model chosen in Settings → Answer model.
  model: 'x-groq-model',
  // Settings → Pinecone → Re-rank search results ("1" = on).
  rerank: 'x-rag-rerank',
} as const;

export const DEFAULT_INDEX_NAME = 'interview-docs';

/** Where one session's documents live: a namespace in the customer's own Pinecone index. */
export interface DocScope {
  apiKey: string;
  indexName: string;
  namespace: string;
  // Stable id for in-memory caches; derived from a hash so the raw key is not used as a map key.
  id: string;
}

export interface RequestKeys {
  groq?: string;
  tavily?: string;
  // The Groq model chosen in Settings (absent: the server default, GROQ_MODEL).
  model?: string;
  // Null when the customer has not set a Pinecone key (answers then work without documents).
  docs: DocScope | null;
  // Re-rank document search results with Pinecone's re-ranking model.
  rerank: boolean;
}

const KEY_PATTERN = /^[\x21-\x7e]{8,300}$/;
const INDEX_PATTERN = /^[a-z0-9-]{1,45}$/;
// Session namespaces are `session-<id>`; '' is Pinecone's default namespace (documents
// uploaded before sessions existed belong to the migrated "Earlier session").
const NAMESPACE_PATTERN = /^[A-Za-z0-9_-]{0,64}$/;

function header(req: Request, name: string) {
  return req.headers.get(name)?.trim() ?? '';
}

function key(req: Request, name: string) {
  const value = header(req, name);
  return KEY_PATTERN.test(value) ? value : undefined;
}

export function hashKey(apiKey: string) {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
}

export function docScope(apiKey: string, indexName: string, namespace: string): DocScope {
  return { apiKey, indexName, namespace, id: `${hashKey(apiKey)}|${indexName}|${namespace}` };
}

export class InvalidRequestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function readKeys(req: Request): RequestKeys {
  const pinecone = key(req, KEY_HEADERS.pinecone);
  const indexName = header(req, KEY_HEADERS.pineconeIndex) || DEFAULT_INDEX_NAME;
  const namespace = header(req, KEY_HEADERS.namespace);
  if (!INDEX_PATTERN.test(indexName)) throw new InvalidRequestError('Invalid Pinecone index name. Use lowercase letters, numbers, and hyphens.');
  if (!NAMESPACE_PATTERN.test(namespace)) throw new InvalidRequestError('Invalid session.');
  return {
    groq: key(req, KEY_HEADERS.groq),
    tavily: key(req, KEY_HEADERS.tavily),
    model: isAnswerModel(header(req, KEY_HEADERS.model)) ? header(req, KEY_HEADERS.model) : undefined,
    docs: pinecone ? docScope(pinecone, indexName, namespace) : null,
    rerank: !!pinecone && header(req, KEY_HEADERS.rerank) === '1',
  };
}

/** Removes an API key from an error message before it is shown or logged. */
export function redact(message: string, ...secrets: (string | undefined)[]) {
  return secrets.reduce<string>((text, secret) => (secret ? text.split(secret).join('[redacted]') : text), message);
}
