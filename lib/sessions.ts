"use client";

import type { ChatMessage } from "./transcriptionManager";
import type { SessionKnowledge } from "./knowledge";

// One interview session: its captions, answers, prompt, and documents.
// When the app runs on this computer, sessions are saved in its data folder (see
// lib/localStore.ts), so every Chrome profile on the computer sees the same sessions.
// Otherwise (an online deployment) they are kept in this browser's IndexedDB.
// Documents are searched from the session's own namespace in the customer's Pinecone index.

export interface SessionAnswer {
  id: string;
  createdAt: string;
  // The part of the conversation it responded to.
  question: string;
  text: string;
  mode: "copilot" | "summarizer";
  starred: boolean;
  requestContext?: { text: string; hints: { recent?: string; question?: string } };
}

export interface SessionDocument {
  filename: string;
  chunks: number;
}

export interface Session {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  // Pinecone namespace holding this session's documents ('' = default namespace,
  // used only by the session migrated from before sessions existed).
  namespace: string;
  // The full transcript text (Text View), including typed edits and speaker labels.
  transcript: string;
  // Live captions with their times (Chat View).
  messages: ChatMessage[];
  answers: SessionAnswer[];
  // Index of the first answer visible after clearing the interview pane.
  answerViewStart?: number;
  // The applied prompt (instructions and notes).
  prompt: string;
  documents: SessionDocument[];
  // What the model studied from this session's documents and prompt (absent until studied).
  knowledge?: SessionKnowledge;
}

const DB_NAME = "interview-assistant";
const STORE = "sessions";
const CURRENT_KEY = "currentSessionId";

export function newId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 20)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function defaultTitle(date = new Date()) {
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function createSession(): Session {
  const id = newId();
  const now = new Date();
  return {
    id,
    title: defaultTitle(now),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    namespace: `session-${id}`,
    transcript: "",
    messages: [],
    answers: [],
    prompt: "",
    documents: [],
  };
}

/** Empty sessions are not stored, so the dashboard only lists real interviews. */
export function hasContent(session: Session) {
  return !!(session.transcript.trim() || session.messages.length || session.answers.length || session.prompt.trim() || session.documents.length);
}

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: "id" });
      store.createIndex("updatedAt", "updatedAt");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { dbPromise = null; reject(request.error); };
  });
  return dbPromise;
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = action(database.transaction(STORE, mode).objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const byNewest = (sessions: Session[]) => sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

// ---- Where sessions are kept ---------------------------------------------------------------

let computerStore: Promise<boolean> | null = null;

/** True when the app runs on this computer and saves sessions in its data folder. */
export function usesComputerStorage(): Promise<boolean> {
  computerStore ??= fetch("/api/store/status")
    .then(response => (response.ok ? response.json() : null))
    .then(status => status?.local === true)
    .catch(() => false);
  return computerStore;
}

/** Forgets the storage check (tests). */
export function resetStorageCheck() {
  computerStore = null;
}

async function store<T>(method: string, query = "", body?: unknown): Promise<T> {
  const response = await fetch(`/api/store/sessions${query}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Saving on this computer failed (HTTP ${response.status}).`);
  return response.json();
}

/** All sessions, newest activity first. */
export async function listSessions(): Promise<Session[]> {
  if (await usesComputerStorage()) return byNewest((await store<{ sessions: Session[] }>("GET")).sessions);
  return byNewest(await run<Session[]>("readonly", s => s.getAll()));
}

export async function getSession(id: string): Promise<Session | undefined> {
  if (await usesComputerStorage()) return (await store<{ session: Session | null }>("GET", `?id=${encodeURIComponent(id)}`)).session ?? undefined;
  return run<Session | undefined>("readonly", s => s.get(id));
}

export async function saveSession(session: Session): Promise<void> {
  if (await usesComputerStorage()) await store("PUT", "", session);
  else await run("readwrite", s => s.put(session));
}

export async function deleteSessionRecord(id: string): Promise<void> {
  if (await usesComputerStorage()) await store("DELETE", `?id=${encodeURIComponent(id)}`);
  else await run("readwrite", s => s.delete(id));
}

const COPIED_KEY = "sessionsCopiedToComputer";

/**
 * Once per browser profile: copies the sessions this profile saved in its own browser
 * storage (before sessions were kept on the computer) into the data folder, so they appear
 * in every profile. A copy already on the computer that was changed later is kept.
 * Returns how many sessions were copied.
 */
export async function copyBrowserSessionsToComputer(): Promise<number> {
  if (localStorage.getItem(COPIED_KEY) || !(await usesComputerStorage())) return 0;
  let browserSessions: Session[] = [];
  try {
    browserSessions = await run<Session[]>("readonly", s => s.getAll());
  } catch {
    browserSessions = [];
  }
  for (const session of browserSessions) await store("PUT", "?keepNewer=1", session);
  localStorage.setItem(COPIED_KEY, "1");
  return browserSessions.length;
}

export function getCurrentSessionId() {
  return localStorage.getItem(CURRENT_KEY);
}

export function setCurrentSessionId(id: string) {
  localStorage.setItem(CURRENT_KEY, id);
}

/**
 * One-time move of data saved before sessions existed (the prompt, saved answers, and
 * documents in the default namespace) into an "Earlier session".
 */
export async function migrateLegacyData(): Promise<Session | null> {
  if (localStorage.getItem("sessionsMigrated")) return null;
  const prompt = localStorage.getItem("bg") ?? "";
  let saved: { createdAt: string; data: string; tag: string }[] = [];
  try {
    saved = JSON.parse(localStorage.getItem("savedData") ?? "[]");
  } catch {
    saved = [];
  }
  localStorage.setItem("sessionsMigrated", "1");
  // A new customer has nothing to move.
  if (!prompt.trim() && !saved.length) return null;
  const session: Session = {
    ...createSession(),
    title: "Earlier session",
    namespace: "",
    prompt: prompt.trim(),
    answers: saved
      .filter(item => item && typeof item.data === "string")
      .map(item => ({
        id: newId(),
        createdAt: item.createdAt,
        question: "",
        text: item.data,
        mode: item.tag === "Summerizer" ? "summarizer" : "copilot",
        starred: true,
      })),
  };
  // Documents uploaded before sessions existed stay in the default namespace and are
  // listed in this session once the Pinecone key is set; keep it even if it looks empty.
  await saveSession(session);
  localStorage.removeItem("bg");
  localStorage.removeItem("savedData");
  return session;
}

/** The session's captions and answers as a Markdown document. */
export function sessionToMarkdown(session: Session): string {
  const lines = [
    `# ${session.title}`,
    "",
    `Started ${new Date(session.createdAt).toLocaleString()}`,
    "",
  ];
  if (session.prompt) lines.push("## Prompt", "", session.prompt, "");
  if (session.documents.length) lines.push("## Documents", "", ...session.documents.map(d => `- ${d.filename}`), "");
  if (session.knowledge) {
    lines.push("## What the model learned", "", `_Studied by ${session.knowledge.model} on ${new Date(session.knowledge.studiedAt).toLocaleString()}_`, "", session.knowledge.profile, "");
  }
  lines.push("## Captions", "");
  if (session.messages.length) {
    for (const m of session.messages) lines.push(`- [${new Date(m.timestamp).toLocaleTimeString()}] ${m.text}`);
  } else {
    lines.push(session.transcript.trim() || "(none)");
  }
  lines.push("", "## Answers", "");
  if (!session.answers.length) lines.push("(none)");
  for (const answer of session.answers) {
    lines.push(`### ${answer.starred ? "⭐ " : ""}${new Date(answer.createdAt).toLocaleTimeString()}${answer.mode === "summarizer" ? " (summary)" : ""}`, "");
    if (answer.question) lines.push(`> ${answer.question}`, "");
    lines.push(answer.text, "");
  }
  return lines.join("\n");
}

export function sessionToText(session: Session): string {
  const transcript = session.transcript.trim() || session.messages
    .filter(message => !message.isInterim)
    .map(message => `[${new Date(message.timestamp).toLocaleTimeString()}] ${message.text}`)
    .join("\n");
  const lines = [session.title, `Started ${new Date(session.createdAt).toLocaleString()}`, "",
    "Transcript", transcript || "(none)", "", "Answers"];
  for (const answer of session.answers) {
    lines.push("", `[${new Date(answer.createdAt).toLocaleTimeString()}] ${answer.mode === "summarizer" ? "Summary" : "Answer"}`);
    if (answer.question) lines.push(answer.question);
    lines.push(answer.text);
  }
  if (!session.answers.length) lines.push("(none)");
  return lines.join("\n").replace(/\r?\n/g, "\r\n");
}

export function downloadInterviewText(session: Session) {
  downloadSessionFile(session.title, sessionToText(session), "txt");
}

export function downloadSessionFile(title: string, contents: string, extension: "md" | "txt") {
  const blob = new Blob([contents], { type: extension === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${title.replace(/[\\/:*?"<>|]+/g, "-").trim() || "interview"}.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
