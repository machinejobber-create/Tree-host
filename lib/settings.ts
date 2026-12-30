"use client";

import { isDesktopApp } from "./desktop";
import { createContext, useContext } from "react";
import { CAPTION_PROVIDERS, DEFAULT_CAPTION_PROVIDER, DEFAULT_SHERPA_URL, missingCaptionSetting, type CaptionProvider } from "./captions";
import { usesComputerStorage } from "./sessions";
import { DEFAULT_ANSWER_MODEL, isAnswerModel, type AnswerModel } from "./models";

// Desktop settings are encrypted by Electron and cached in memory while the app runs.
// Browser deployments retain their existing browser and local-server storage.
export interface ApiKeys {
  groq: string;
  // The Groq model that writes answers, summaries, and the knowledge study.
  groqModel: AnswerModel;
  // Live captions: which provider, and its key or (Sherpa-ONNX) server address.
  captionProvider: CaptionProvider;
  deepgram: string;
  assemblyai: string;
  sherpaUrl: string;
  pinecone: string;
  pineconeIndex: string;
  // "1": re-rank document search results with Pinecone's re-ranking model; "": off.
  rerank: string;
  tavily: string;
}

export const DEFAULT_INDEX_NAME = "interview-docs";
export const EMPTY_KEYS: ApiKeys = {
  groq: "",
  groqModel: DEFAULT_ANSWER_MODEL,
  captionProvider: DEFAULT_CAPTION_PROVIDER,
  deepgram: "",
  assemblyai: "",
  sherpaUrl: DEFAULT_SHERPA_URL,
  pinecone: "",
  pineconeIndex: DEFAULT_INDEX_NAME,
  rerank: "",
  tavily: "",
};

const STORAGE_KEY = "apiKeys";

/** Cleans keys read from storage: unknown fields dropped, defaults filled in. */
export function normalizeKeys(saved: unknown): ApiKeys {
  const source = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>;
  const keys = { ...EMPTY_KEYS };
  for (const name of Object.keys(EMPTY_KEYS) as (keyof ApiKeys)[]) {
    const value = source[name];
    if (typeof value === "string") (keys as unknown as Record<string, string>)[name] = value.trim();
  }
  if (!isAnswerModel(keys.groqModel)) keys.groqModel = DEFAULT_ANSWER_MODEL;
  keys.pineconeIndex ||= DEFAULT_INDEX_NAME;
  keys.sherpaUrl ||= DEFAULT_SHERPA_URL;
  if (!CAPTION_PROVIDERS.some(p => p.id === keys.captionProvider)) keys.captionProvider = DEFAULT_CAPTION_PROVIDER;
  return keys;
}

/** True when at least one key or address has been entered. */
export function hasAnyKey(keys: ApiKeys) {
  return !!(keys.groq || keys.deepgram || keys.assemblyai || keys.pinecone || keys.tavily);
}

/** The copy of the keys in this app window. */
let desktopKeys: ApiKeys | undefined;
export const MIC_SETTING = "captionMicrophone";

export function loadKeys(): ApiKeys {
  if (isDesktopApp() && desktopKeys) return desktopKeys;
  try {
    return normalizeKeys(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"));
  } catch {
    return { ...EMPTY_KEYS };
  }
}

async function computerKeys(method: "GET" | "PUT" | "DELETE", keys?: ApiKeys) {
  if (!(await usesComputerStorage())) return null;
  const response = await fetch("/api/store/keys", {
    method,
    headers: keys ? { "Content-Type": "application/json" } : undefined,
    body: keys ? JSON.stringify(keys) : undefined,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

/** The keys saved on this computer (shared by every profile), or null if there are none. */
export async function loadComputerKeys(): Promise<ApiKeys | null> {
  if (isDesktopApp()) {
    const saved = await window.interviewDesktop!.keys("load");
    if (saved) {
      desktopKeys = normalizeKeys(saved);
      localStorage.removeItem(STORAGE_KEY);
      return desktopKeys;
    }
    return null;
  }
  try {
    const result = await computerKeys("GET");
    return result?.keys ? normalizeKeys(result.keys) : null;
  } catch {
    return null;
  }
}

/** Saves the keys in this browser and, when the app runs on this computer, in its data folder. */
export async function saveKeys(keys: ApiKeys): Promise<void> {
  if (isDesktopApp()) {
    await window.interviewDesktop!.keys("save", keys);
    desktopKeys = keys;
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  saveKeysInBrowser(keys);
  await computerKeys("PUT", keys).catch(() => null);
}

/** Saves a copy in this browser only (keys that came from the computer). */
export function saveKeysInBrowser(keys: ApiKeys) {
  if (isDesktopApp()) return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
}

export async function clearKeys(): Promise<void> {
  if (isDesktopApp()) {
    await window.interviewDesktop!.keys("clear");
    desktopKeys = { ...EMPTY_KEYS };
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  localStorage.removeItem(STORAGE_KEY);
  await computerKeys("DELETE").catch(() => null);
}

/** Headers carrying the keys (and the session's document namespace) to the server. */
export function apiHeaders(keys: ApiKeys, namespace?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (keys.groq) {
    headers["x-groq-key"] = keys.groq;
    headers["x-groq-model"] = keys.groqModel;
  }
  if (keys.pinecone) {
    headers["x-pinecone-key"] = keys.pinecone;
    headers["x-pinecone-index"] = keys.pineconeIndex || DEFAULT_INDEX_NAME;
    if (keys.rerank === "1") headers["x-rag-rerank"] = "1";
  }
  if (keys.tavily) headers["x-tavily-key"] = keys.tavily;
  if (namespace !== undefined) headers["x-session-namespace"] = namespace;
  return headers;
}

/** The settings an interview cannot work without (answers, and the chosen caption provider). */
export function missingRequiredKeys(keys: ApiKeys): string[] {
  const missing: string[] = [];
  if (!keys.groq) missing.push("Groq API key");
  const captions = missingCaptionSetting(keys.captionProvider, captionConfig(keys));
  if (captions) missing.push(captions);
  return missing;
}

export function captionConfig(keys: ApiKeys) {
  return { deepgramKey: keys.deepgram, assemblyaiKey: keys.assemblyai, sherpaUrl: keys.sherpaUrl };
}

export const KeysContext = createContext<ApiKeys>(EMPTY_KEYS);
export const useKeys = () => useContext(KeysContext);
