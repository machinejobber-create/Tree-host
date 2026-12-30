import { generateEmbeddings, getPinecone } from './embeddings';
import { extractDocumentText, DocumentInputError } from './documentText';
import type { DocScope } from './requestKeys';
import { prepareQueries, rankEntry, searchLibrary, type RankEntry } from './retrieval/rank';
import { CHUNK_FORMAT, chunkDocument, embeddingText } from './retrieval/chunking';
import { guessDocumentType, type UploadType } from './retrieval/documentClean';

export { chunkDocument } from './retrieval/chunking';

// Vector ids are `doc#<encoded filename>#<chunk index>`, so a document's chunks
// can be listed, fetched, and deleted by prefix without a similarity query.
const ID_PREFIX = 'doc#';
// Uploads made before this format used `<filename>-chunk-<n>`.
const LEGACY_ID = /^(.*)-chunk-(\d+)$/;

const MAX_CHUNKS = 1500;
const UPSERT_BATCH = 100;
const DELETE_BATCH = 1000;
const FETCH_BATCH = 50;

export interface DocumentChunk {
  id: string;
  filename: string;
  content: string;
  score: number;
  chunkIndex?: number;
  chunkCount?: number;
  // Number of leading words repeated from the previous chunk.
  overlap: number;
  startPage?: number;
  endPage?: number;
  paged: boolean;
  // Section path within the document ("Experience › Northwind Payments - ..."); absent for older uploads.
  section?: string;
  // What the document is (resume, job_description, notes); absent for older uploads.
  docType?: string;
}

export interface StoredDocument {
  filename: string;
  chunks: number;
}

// In-memory copy of every chunk vector. A session's library is small, so comparing the
// query against all of it locally takes ~1 ms instead of a 2.5-3.5 s Pinecone query.
// Larger libraries fall back to Pinecone's search.
const LOCAL_SEARCH_MAX_CHUNKS = 5000;
const LIBRARY_TTL_MS = 10 * 60_000;

type LibraryEntry = RankEntry;

type IndexClient = ReturnType<ReturnType<typeof getPinecone>['index']>;

// Everything is kept per scope (one customer's key + index + session namespace), so
// sessions and customers never see each other's documents.
interface ScopeState {
  index: IndexClient;
  // Chunk text rarely changes, so fetched and matched chunks are kept in memory to skip
  // a Pinecone round trip per answer. Cleared whenever a document is uploaded or deleted.
  chunkCache: Map<string, DocumentChunk>;
  library: Library | null;
}

interface Library {
  loadedAt: number;
  entries: Promise<LibraryEntry[] | null>;
  // The same entries once loaded, readable without waiting.
  ready?: LibraryEntry[] | null;
}

// Kept on globalThis so every API route (and dev hot reloads) share one copy.
const shared = globalThis as typeof globalThis & { __documentScopes?: Map<string, ScopeState> };
const scopes: Map<string, ScopeState> = (shared.__documentScopes ??= new Map());
// A loaded library is small (a few documents), but cap how many sessions stay loaded.
const MAX_SCOPES = 30;

function state(scope: DocScope): ScopeState {
  let current = scopes.get(scope.id);
  if (current) {
    // Re-insert so the least recently used scope is evicted first.
    scopes.delete(scope.id);
  } else {
    if (scopes.size >= MAX_SCOPES) scopes.delete(scopes.keys().next().value!);
    // One index client per scope: reuses the resolved index host and open connections.
    const index = getPinecone(scope.apiKey).index(scope.indexName);
    current = {
      index: scope.namespace ? index.namespace(scope.namespace) : index,
      chunkCache: new Map(),
      library: null,
    };
  }
  scopes.set(scope.id, current);
  return current;
}

const libraryEntry = rankEntry;

async function loadLibrary(scope: DocScope): Promise<LibraryEntry[] | null> {
  const ids = await listIds(scope);
  if (ids.length > LOCAL_SEARCH_MAX_CHUNKS) return null;
  const { index, chunkCache } = state(scope);
  const batches = [];
  for (let start = 0; start < ids.length; start += FETCH_BATCH) batches.push(ids.slice(start, start + FETCH_BATCH));
  const entries: LibraryEntry[] = [];
  await Promise.all(batches.map(async batch => {
    const { records } = await index.fetch(batch);
    for (const [id, record] of Object.entries(records ?? {})) {
      if (!record.values?.length) continue;
      const chunk = toChunk(id, record.metadata as Record<string, any>);
      chunkCache.set(id, chunk);
      entries.push(libraryEntry(chunk, record.values));
    }
  }));
  return entries;
}

function getLibrary(scope: DocScope): Promise<LibraryEntry[] | null> {
  const store = state(scope);
  if (!store.library || Date.now() - store.library.loadedAt > LIBRARY_TTL_MS) {
    const library: Library = { loadedAt: Date.now(), entries: loadLibrary(scope) };
    store.library = library;
    library.entries.then(
      entries => { library.ready = entries; },
      () => { if (store.library === library) store.library = null; },
    );
  }
  return store.library.entries;
}

/** Source chunks already loaded for this session by search or upload. */
export function loadedDocumentChunks(scope: DocScope): DocumentChunk[] {
  const current = scopes.get(scope.id);
  return current?.library?.ready?.map(entry => entry.chunk)
    ?? Array.from(current?.chunkCache.values() ?? []);
}

/** Starts loading the in-memory library so the first answer does not wait for it. */
export function warmLibrary(scope: DocScope) {
  getLibrary(scope).catch(() => {});
}

/**
 * Updates the loaded library after an upload or delete. Patching directly (instead of
 * reloading) avoids missing just-written vectors while Pinecone's listing catches up.
 */
async function patchLibrary(scope: DocScope, filename: string, added: LibraryEntry[] = []) {
  const store = state(scope);
  const current = store.library;
  if (!current) return;
  const entries = await current.entries.catch(() => null);
  if (!entries || store.library !== current) return;
  const next = entries.filter(entry => entry.chunk.filename !== filename).concat(added);
  store.library = { loadedAt: current.loadedAt, entries: Promise.resolve(next), ready: next };
}

function documentPrefix(filename: string) {
  return `${ID_PREFIX}${encodeURIComponent(filename)}#`;
}

export function chunkId(filename: string, chunkIndex: number) {
  return `${documentPrefix(filename)}${chunkIndex}`;
}

function filenameFromId(id: string): string | null {
  if (id.startsWith(ID_PREFIX)) {
    const end = id.lastIndexOf('#');
    try {
      return decodeURIComponent(id.slice(ID_PREFIX.length, end));
    } catch {
      return null;
    }
  }
  return LEGACY_ID.exec(id)?.[1] ?? null;
}

async function listIds(scope: DocScope, prefix?: string): Promise<string[]> {
  const { index } = state(scope);
  const ids: string[] = [];
  let paginationToken: string | undefined;
  do {
    const page = await index.listPaginated({ prefix, limit: 100, paginationToken });
    for (const vector of page.vectors ?? []) if (vector.id) ids.push(vector.id);
    paginationToken = page.pagination?.next;
  } while (paginationToken);
  return ids;
}

/** A document's text as it is indexed: its pages, and what it is. */
export interface IndexableDocument {
  pages: string[];
  paged: boolean;
  extension: string;
  type: UploadType;
}

/** Splits a document into passages, embeds them, and replaces any earlier version of it. */
async function indexDocument(scope: DocScope, filename: string, doc: IndexableDocument, onEmbeddings?: (tokens: number) => Promise<void>) {
  const chunks = chunkDocument(doc);
  if (!chunks.length) throw new DocumentInputError('This document contains no readable text.');
  if (chunks.length > MAX_CHUNKS) {
    throw new DocumentInputError(`This document is too long (${chunks.length} sections). Upload a shorter document.`);
  }
  // Embed before deleting the previous version so a failure keeps the old copy.
  // Each passage is embedded with its document and section path, so it is found together with them.
  const embeddings = await generateEmbeddings(scope.apiKey, chunks.map(c => embeddingText(filename, c.section, c.text)));
  await onEmbeddings?.(chunks.reduce((total, chunk) => total + Math.ceil(chunk.text.length / 4), 0));
  await deleteDocument(scope, filename);
  const { index, chunkCache } = state(scope);

  const uploadDate = new Date().toISOString();
  const vectors = chunks.map((chunk, i) => ({
    id: chunkId(filename, i),
    values: embeddings[i],
    metadata: {
      content: chunk.text,
      filename,
      chunkIndex: i,
      chunkCount: chunks.length,
      overlap: chunk.overlap,
      startPage: chunk.startPage,
      endPage: chunk.endPage,
      section: chunk.section,
      docType: doc.type,
      format: CHUNK_FORMAT,
      documentType: doc.extension,
      uploadDate,
    },
  }));
  for (let start = 0; start < vectors.length; start += UPSERT_BATCH) {
    await index.upsert(vectors.slice(start, start + UPSERT_BATCH));
  }
  chunkCache.clear();
  await patchLibrary(scope, filename, vectors.map(v => libraryEntry(toChunk(v.id, v.metadata), v.values)));
  return chunks.length;
}

/** The text kept on this computer for studying and re-indexing: all pages, with line breaks. */
const fullText = (pages: string[]) => pages.map(page => page.trim()).filter(Boolean).join('\n\n');

export async function uploadDocument(scope: DocScope, file: File, onEmbeddings?: (tokens: number) => Promise<void>, ocr?: Record<number, string>) {
  const doc = await extractDocumentText(file, ocr);
  const chunks = await indexDocument(scope, file.name, doc, onEmbeddings);
  return {
    filename: file.name,
    chunks,
    pages: doc.paged ? doc.pages.length : undefined,
    type: doc.type,
    // Pages that are images (scanned) and could not be read.
    imagePages: doc.imagePages.length ? doc.imagePages : undefined,
    // Scanned pages whose text came from OCR.
    ocrPages: doc.ocrPages.length ? doc.ocrPages : undefined,
    // The full extracted text, with its line breaks (kept on this computer for studying),
    // and its pages (kept for re-indexing).
    text: fullText(doc.pages),
    pageTexts: doc.pages,
    paged: doc.paged,
  };
}

/** A copy of a document's text kept on this computer (lib/localStore.ts). */
export interface LocalText {
  text: string;
  pages?: string[];
  paged?: boolean;
}

/**
 * A document's pages rebuilt for re-indexing. The best source is the copy saved with its pages;
 * a copy saved without pages keeps its line breaks (needed to find sections) and gets its page
 * numbers from the stored passages; without any copy, the passages' own text is used.
 */
export async function rebuildPages(scope: DocScope, filename: string, local?: LocalText | null): Promise<{ pages: string[]; paged: boolean }> {
  if (local?.pages?.length) return { pages: local.pages, paged: !!local.paged };
  const legacy = (await listIds(scope, `${filename}-chunk-`)).filter(id => filenameFromId(id) === filename);
  const ids = [...(await listIds(scope, documentPrefix(filename))), ...legacy];
  const order = (chunk: DocumentChunk) => chunk.chunkIndex ?? Number(/(\d+)$/.exec(chunk.id)?.[1] ?? 0);
  const chunks = Array.from((await fetchChunks(scope, ids)).values()).filter(c => c.filename === filename).sort((a, b) => order(a) - order(b));
  const paged = chunks.some(c => c.paged && c.startPage);
  // Each word of the document once (overlaps removed), with the page its passage starts on.
  const words: { word: string; page: number }[] = [];
  chunks.forEach((chunk, i) => {
    const consecutive = i > 0 && order(chunk) === order(chunks[i - 1]) + 1;
    for (const word of chunk.content.split(' ').slice(consecutive ? chunk.overlap : 0)) if (word) words.push({ word, page: chunk.startPage ?? 1 });
  });
  if (local?.text.trim()) {
    const lines = local.text.split('\n');
    const total = lines.reduce((sum, line) => sum + line.split(/\s+/).filter(Boolean).length, 0);
    // Page numbers only when the saved copy is the same text the passages were made from.
    if (!paged || !words.length || Math.abs(total - words.length) > words.length * 0.05) return { pages: [local.text], paged: false };
    const pages: string[][] = [];
    let position = 0;
    for (const line of lines) {
      const page = words[Math.min(position, words.length - 1)].page;
      (pages[page - 1] ??= []).push(line);
      position += line.split(/\s+/).filter(Boolean).length;
    }
    return { pages: Array.from(pages, page => (page ?? []).join('\n')), paged: true };
  }
  if (!paged) return { pages: [words.map(w => w.word).join(' ')], paged: false };
  const pages: string[] = [];
  for (const { word, page } of words) pages[page - 1] = pages[page - 1] ? `${pages[page - 1]} ${word}` : word;
  return { pages: Array.from(pages, page => page ?? ''), paged: true };
}

/** True when the document's passages were made by the current chunking (CHUNK_FORMAT). */
export async function isCurrentFormat(scope: DocScope, filename: string): Promise<boolean> {
  const { index } = state(scope);
  const id = chunkId(filename, 0);
  const { records } = await index.fetch([id]);
  return (records?.[id]?.metadata as Record<string, unknown> | undefined)?.format === CHUNK_FORMAT;
}

/**
 * Indexes a document already uploaded again with the current passages (sections, context
 * headers, document type), from its rebuilt pages. The original file is not needed.
 */
export async function reindexDocument(scope: DocScope, filename: string, local?: LocalText | null, onEmbeddings?: (tokens: number) => Promise<void>) {
  const { pages, paged } = await rebuildPages(scope, filename, local);
  const text = fullText(pages);
  if (!text) throw new DocumentInputError(`No text was found for ${filename}. Upload it again.`);
  const extension = filename.split('.').pop()?.toLowerCase() ?? 'txt';
  const chunks = await indexDocument(scope, filename, { pages, paged, extension, type: guessDocumentType(filename, text) }, onEmbeddings);
  return { filename, chunks, text, pages, paged };
}

export async function listDocuments(scope: DocScope): Promise<StoredDocument[]> {
  const counts = new Map<string, number>();
  for (const id of await listIds(scope)) {
    const filename = filenameFromId(id);
    if (filename) counts.set(filename, (counts.get(filename) ?? 0) + 1);
  }
  return Array.from(counts, ([filename, chunks]) => ({ filename, chunks }))
    .sort((a, b) => a.filename.localeCompare(b.filename));
}

export async function deleteDocument(scope: DocScope, filename: string): Promise<number> {
  const legacy = (await listIds(scope, `${filename}-chunk-`)).filter(id => filenameFromId(id) === filename);
  const ids = [...(await listIds(scope, documentPrefix(filename))), ...legacy];
  const { index, chunkCache } = state(scope);
  for (let start = 0; start < ids.length; start += DELETE_BATCH) {
    await index.deleteMany(ids.slice(start, start + DELETE_BATCH));
  }
  chunkCache.clear();
  await patchLibrary(scope, filename);
  return ids.length;
}

/** Deletes all of a session's documents (when the session itself is deleted). */
// What the study prepared from the documents (ready stories, fit with the role), stored as
// extra passages so search can find them: ids `study#<n>`, never listed as documents.
const STUDY_PREFIX = 'study#';
export const STUDY_FILENAME = 'Prepared from your documents';

export interface StudyPassage {
  title: string;
  text: string;
}

/**
 * Replaces the study's searchable passages with `passages` (none: removes them). Returns the
 * embedding tokens used (about 4 characters each).
 */
export async function indexStudy(scope: DocScope, passages: StudyPassage[]): Promise<number> {
  const { index, chunkCache } = state(scope);
  const old = await listIds(scope, STUDY_PREFIX);
  for (let start = 0; start < old.length; start += DELETE_BATCH) await index.deleteMany(old.slice(start, start + DELETE_BATCH));
  const kept = passages.filter(p => p.text.trim()).slice(0, 50);
  let added: LibraryEntry[] = [];
  let tokens = 0;
  if (kept.length) {
    const embeddings = await generateEmbeddings(scope.apiKey, kept.map(p => embeddingText(STUDY_FILENAME, p.title, p.text)));
    tokens = kept.reduce((sum, p) => sum + Math.ceil((p.title.length + p.text.length) / 4), 0);
    const vectors = kept.map((p, i) => ({
      id: `${STUDY_PREFIX}${i}`,
      values: embeddings[i],
      metadata: { content: p.text, filename: STUDY_FILENAME, section: p.title, docType: 'study', format: CHUNK_FORMAT },
    }));
    for (let start = 0; start < vectors.length; start += UPSERT_BATCH) await index.upsert(vectors.slice(start, start + UPSERT_BATCH));
    added = vectors.map(v => libraryEntry(toChunk(v.id, v.metadata), v.values));
  }
  chunkCache.clear();
  await patchLibrary(scope, STUDY_FILENAME, added);
  return tokens;
}

export async function deleteAllDocuments(scope: DocScope): Promise<number> {
  const ids = await listIds(scope);
  const { index } = state(scope);
  for (let start = 0; start < ids.length; start += DELETE_BATCH) {
    await index.deleteMany(ids.slice(start, start + DELETE_BATCH));
  }
  scopes.delete(scope.id);
  return ids.length;
}

function toChunk(id: string, metadata: Record<string, any> | undefined, score = 0): DocumentChunk {
  const filename = typeof metadata?.filename === 'string' ? metadata.filename : filenameFromId(id) ?? 'Unknown document';
  const num = (value: unknown) => (typeof value === 'number' ? value : undefined);
  // Only the current upload format records real page numbers.
  const paged = metadata?.documentType === 'pdf' && id.startsWith(ID_PREFIX);
  return {
    id,
    filename,
    content: typeof metadata?.content === 'string' ? metadata.content : '',
    score,
    chunkIndex: id.startsWith(ID_PREFIX) ? num(metadata?.chunkIndex) : undefined,
    chunkCount: id.startsWith(ID_PREFIX) ? num(metadata?.chunkCount) : undefined,
    overlap: num(metadata?.overlap) ?? 0,
    startPage: paged ? num(metadata?.startPage) : undefined,
    endPage: paged ? num(metadata?.endPage) : undefined,
    paged,
    section: typeof metadata?.section === 'string' && metadata.section ? metadata.section : undefined,
    docType: typeof metadata?.docType === 'string' ? metadata.docType : undefined,
  };
}

/** Runs several searches with one batched embedding request; returns one result list per query. */
export async function searchDocuments(scope: DocScope, queries: string[], topK: number): Promise<DocumentChunk[][]> {
  if (!queries.length) return [];
  const t0 = Date.now();
  const library = getLibrary(scope).catch(() => null);
  // A session known to have no documents needs no embedding request at all.
  const known = state(scope).library?.ready;
  if (known && !known.length) return queries.map(() => []);
  // Misheard words are corrected against the documents' words when the library is loaded
  // (normally it is: it loads when the session's documents are listed).
  const searched = prepareQueries(known, queries);
  // Embedding the queries and loading the library (normally already loaded) run together.
  const [vectors, entries] = await Promise.all([generateEmbeddings(scope.apiKey, searched, 'query'), library]);
  if (entries && !entries.length) return queries.map(() => []);
  const t1 = Date.now();
  if (entries) {
    const results = searchLibrary(entries, searched, vectors, topK);
    console.log(`[retrieval] embed ${t1 - t0} ms, local search ${Date.now() - t1} ms (${entries.length} chunks)`);
    return results;
  }
  const { index, chunkCache } = state(scope);
  const results = await Promise.all(vectors.map(async vector => {
    const response = await index.query({ vector, topK, includeMetadata: true });
    return (response.matches ?? []).map(match => {
      const chunk = toChunk(match.id, match.metadata as Record<string, any>, match.score ?? 0);
      chunkCache.set(chunk.id, { ...chunk, score: 0 });
      return chunk;
    });
  }));
  console.log(`[retrieval] embed ${t1 - t0} ms, Pinecone query ${Date.now() - t1} ms`);
  return results;
}

export async function fetchChunks(scope: DocScope, ids: string[]): Promise<Map<string, DocumentChunk>> {
  const { index, chunkCache } = state(scope);
  const chunks = new Map<string, DocumentChunk>();
  const missing: string[] = [];
  for (const id of ids) {
    const cached = chunkCache.get(id);
    if (cached) chunks.set(id, cached);
    else missing.push(id);
  }
  const batches = [];
  for (let start = 0; start < missing.length; start += FETCH_BATCH) batches.push(missing.slice(start, start + FETCH_BATCH));
  await Promise.all(batches.map(async batch => {
    const { records } = await index.fetch(batch);
    for (const [id, record] of Object.entries(records ?? {})) {
      const chunk = toChunk(id, record.metadata as Record<string, any>);
      chunkCache.set(id, chunk);
      chunks.set(id, chunk);
    }
  }));
  return chunks;
}

export interface DocumentText {
  filename: string;
  chunks: number;
  text: string;
}

/** The full text of every document in the session, rebuilt from its chunks in order. */
export async function readDocuments(scope: DocScope): Promise<DocumentText[]> {
  // The uploaded documents only, not what the study prepared from them.
  const ids = (await listIds(scope)).filter(id => filenameFromId(id) !== null);
  const chunks = Array.from((await fetchChunks(scope, ids)).values());
  const byFile = new Map<string, DocumentChunk[]>();
  for (const chunk of chunks) byFile.set(chunk.filename, [...(byFile.get(chunk.filename) ?? []), chunk]);
  return Array.from(byFile, ([filename, parts]) => {
    const ordered = parts.sort((a, b) => (a.chunkIndex ?? 0) - (b.chunkIndex ?? 0));
    return { filename, chunks: ordered.length, text: joinChunks(ordered) };
  }).sort((a, b) => a.filename.localeCompare(b.filename));
}

// Joins consecutive chunks, dropping the words each chunk repeats from the previous one.
export function joinChunks(chunks: DocumentChunk[]): string {
  return chunks
    .map((chunk, i) => (i === 0 || chunk.chunkIndex !== (chunks[i - 1].chunkIndex ?? -2) + 1
      ? chunk.content
      : chunk.content.split(' ').slice(chunk.overlap).join(' ')))
    .join(' ');
}
