import { createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";

// The app's data folder on this computer: sessions, API keys, the full text of uploaded
// documents, and the notes the model took while studying them. Every Chrome profile that
// opens the app on this computer reads and writes the same folder.
//
// Only for the app running on the user's own computer (see isLocalRequest): an online
// deployment or another device on the network never reaches these files.

export function dataDir() {
  return process.env.DATA_DIR || path.join(process.cwd(), "data");
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * True for requests from this app's own window on this computer. The Host check stops other
 * devices and DNS-rebinding pages; the Origin check stops other websites, and other servers
 * on this computer (another port), from sending requests here.
 */
export function isLocalRequest(request: Request) {
  // The Host header is the address the window used. (The request URL is not checked: Next
  // can report a different address there.)
  const host = request.headers.get("host") ?? "";
  if (!LOCAL_HOSTS.has(host.replace(/:\d+$/, ""))) return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NAMESPACE = /^[A-Za-z0-9_-]{0,64}$/;

export const isSessionId = (id: unknown): id is string => typeof id === "string" && SESSION_ID.test(id);

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Writes through a temporary file, so a crash never leaves half a file behind. */
async function writeJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value), "utf8");
  try {
    await fs.rename(temp, file);
  } catch {
    // Windows refuses the rename while another request is reading the file; try once more.
    await new Promise(resolve => setTimeout(resolve, 50));
    await fs.rename(temp, file).catch(async error => {
      await fs.rm(temp, { force: true });
      throw error;
    });
  }
}

// ---- Sessions: one file each -------------------------------------------------------------

interface StoredSession {
  id: string;
  updatedAt: string;
  [field: string]: unknown;
}

const sessionsDir = () => path.join(dataDir(), "sessions");
const sessionFile = (id: string) => path.join(sessionsDir(), `${id}.json`);

export function isStoredSession(value: unknown): value is StoredSession {
  const v = value as Record<string, unknown>;
  return !!v && typeof v === "object" && isSessionId(v.id)
    && typeof v.updatedAt === "string" && !Number.isNaN(Date.parse(v.updatedAt))
    && typeof v.title === "string" && typeof v.namespace === "string" && NAMESPACE.test(v.namespace)
    && Array.isArray(v.messages) && Array.isArray(v.answers) && Array.isArray(v.documents);
}

export async function listStoredSessions(): Promise<StoredSession[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(sessionsDir());
  } catch {
    return [];
  }
  const sessions = await Promise.all(names
    .filter(name => name.endsWith(".json"))
    .map(name => readJson<StoredSession>(path.join(sessionsDir(), name))));
  return sessions.filter(isStoredSession).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function readStoredSession(id: string): Promise<StoredSession | null> {
  if (!isSessionId(id)) return null;
  const session = await readJson<StoredSession>(sessionFile(id));
  return isStoredSession(session) ? session : null;
}

/**
 * Saves a session. With `keepNewer`, a copy already saved with a later change time wins
 * (used when copying a browser profile's older sessions in). Returns the copy now stored.
 */
export async function writeStoredSession(session: StoredSession, { keepNewer = false } = {}): Promise<StoredSession> {
  if (keepNewer) {
    const existing = await readStoredSession(session.id);
    if (existing && existing.updatedAt >= session.updatedAt) return existing;
  }
  await writeJson(sessionFile(session.id), session);
  return session;
}

export async function deleteStoredSession(id: string) {
  if (isSessionId(id)) await fs.rm(sessionFile(id), { force: true });
}

// ---- API keys ----------------------------------------------------------------------------

const keysFile = () => path.join(dataDir(), "keys.json");

export async function readStoredKeys(): Promise<Record<string, string> | null> {
  const keys = await readJson<Record<string, unknown>>(keysFile());
  if (!keys || typeof keys !== "object") return null;
  return Object.fromEntries(Object.entries(keys).filter(([, value]) => typeof value === "string")) as Record<string, string>;
}

export async function writeStoredKeys(keys: Record<string, string>) {
  await writeJson(keysFile(), keys);
}

export async function deleteStoredKeys() {
  await fs.rm(keysFile(), { force: true });
}

// ---- Full text of uploaded documents, per session namespace -------------------------------

export interface StoredDocumentText {
  filename: string;
  // Sections the document is stored as in the search index (to spot an outdated copy).
  chunks: number;
  text: string;
  // The text page by page (uploads since 1.10), so it can be indexed again exactly.
  pages?: string[];
  paged?: boolean;
  savedAt: string;
}

function documentsDir(namespace: string) {
  if (!NAMESPACE.test(namespace)) throw new Error("Invalid session namespace");
  return path.join(dataDir(), "documents", namespace || "_default");
}

const documentFile = (namespace: string, filename: string) => path.join(documentsDir(namespace), `${hash(filename).slice(0, 32)}.json`);

export async function saveDocumentText(namespace: string, document: Omit<StoredDocumentText, "savedAt">) {
  await writeJson(documentFile(namespace, document.filename), { ...document, savedAt: new Date().toISOString() });
}

export async function readDocumentTexts(namespace: string): Promise<StoredDocumentText[]> {
  const dir = documentsDir(namespace);
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const docs = await Promise.all(names.filter(n => n.endsWith(".json")).map(n => readJson<StoredDocumentText>(path.join(dir, n))));
  return docs
    .filter((d): d is StoredDocumentText => !!d && typeof d.filename === "string" && typeof d.text === "string")
    .sort((a, b) => a.filename.localeCompare(b.filename));
}

export async function deleteDocumentText(namespace: string, filename: string) {
  await fs.rm(documentFile(namespace, filename), { force: true });
}

export async function deleteAllDocumentTexts(namespace: string) {
  await fs.rm(documentsDir(namespace), { recursive: true, force: true });
}

// ---- Study notes, by the exact text they were taken from ----------------------------------

const notesFile = (key: string) => path.join(dataDir(), "study-notes", `${hash(key)}.json`);

export async function readStudyNotes(key: string): Promise<string | null> {
  const stored = await readJson<{ notes?: unknown }>(notesFile(key));
  return typeof stored?.notes === "string" ? stored.notes : null;
}

export async function writeStudyNotes(key: string, notes: string) {
  await writeJson(notesFile(key), { notes, savedAt: new Date().toISOString() });
}
