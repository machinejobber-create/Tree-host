"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

// Translation of the English captions and answers into the chosen language, shown under
// them. Translations are only shown: never sent to the answer model or saved in the session.
//
// Translated by an LLM on Groq with the key from Settings (/api/translate): several texts per
// request, newest first, each only once.

import { TRANSLATION_LANGUAGES, translationLanguage, type TranslationLanguage } from "./translationLanguages";
import { loadKeys } from "./settings";
import { recordUsage } from "./usage";

export { TRANSLATION_LANGUAGES, translationLanguage, type TranslationLanguage };

// ---- The chosen language (this browser) --------------------------------------------------

const STORAGE_KEY = "captionTranslation";
const languageListeners = new Set<() => void>();

/** The chosen language code, or "" for off. */
export function savedTranslationLanguage(): string {
  try {
    const code = globalThis.localStorage?.getItem(STORAGE_KEY) ?? "";
    return translationLanguage(code) ? code : "";
  } catch {
    return "";
  }
}

export function saveTranslationLanguage(code: string) {
  const value = translationLanguage(code) ? code : "";
  try {
    if (value) globalThis.localStorage?.setItem(STORAGE_KEY, value);
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: the choice lasts until the page is closed.
  }
  memoryLanguage = value;
  languageListeners.forEach(listener => listener());
}

let memoryLanguage: string | null = null;

function subscribeLanguage(listener: () => void) {
  languageListeners.add(listener);
  // Another tab of the app changed it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      memoryLanguage = null;
      listener();
    }
  };
  globalThis.addEventListener?.("storage", onStorage);
  return () => {
    languageListeners.delete(listener);
    globalThis.removeEventListener?.("storage", onStorage);
  };
}

/** The chosen language ("" = off) and a setter, shared by the caption panel and Settings. */
export function useTranslationLanguage(): [string, (code: string) => void] {
  const language = useSyncExternalStore(
    subscribeLanguage,
    () => memoryLanguage ?? (memoryLanguage = savedTranslationLanguage()),
    () => "",
  );
  const setLanguage = useCallback((code: string) => saveTranslationLanguage(code), []);
  return [language, setLanguage];
}

// ---- The translator ----------------------------------------------------------------------

export interface Translating {
  translate(text: string): Promise<string>;
  // Several texts in one go: one request instead of one per text.
  translateMany?(texts: string[]): Promise<string[]>;
}

export type TranslatorStatus =
  | { kind: "off" }
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "error"; message: string };

const OFF: TranslatorStatus = { kind: "off" };
const LOADING: TranslatorStatus = { kind: "loading" };

export function noKeyMessage(name: string) {
  return `Add your Groq API key in Settings to translate into ${name}.`;
}

// One translator per language, shared by every part of the page.
const translators = new Map<string, Promise<Translating>>();
const statuses = new Map<string, TranslatorStatus>();
const statusListeners = new Set<() => void>();

function setStatus(code: string, status: TranslatorStatus) {
  statuses.set(code, status);
  statusListeners.forEach(listener => listener());
}

export function translatorStatus(code: string): TranslatorStatus {
  if (!code) return OFF;
  return statuses.get(code) ?? LOADING;
}

export function useTranslatorStatus(code: string): TranslatorStatus {
  return useSyncExternalStore(
    listener => {
      statusListeners.add(listener);
      return () => { statusListeners.delete(listener); };
    },
    () => translatorStatus(code),
    () => OFF,
  );
}

// Texts per Groq request, and the longest text sent.
const GROQ_BATCH = 20;
const MAX_TEXT_CHARS = 2000;

/** Translation through /api/translate with the Groq key from Settings. */
export function groqTranslator(code: string, groqKey: string): Translating {
  const translateMany = async (texts: string[]) => {
    const response = await fetch("/api/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(groqKey ? { "x-groq-key": groqKey } : {}) },
      body: JSON.stringify({ target: code, texts: texts.map(text => text.slice(0, MAX_TEXT_CHARS)) }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(result.translations)) throw new Error(result.error || `HTTP ${response.status}`);
    recordUsage(result.usage);
    return texts.map((_, i) => (typeof result.translations[i] === "string" ? result.translations[i] : ""));
  };
  return { translateMany, translate: async text => (await translateMany([text]))[0] };
}

/** The translator from English into `code` (the LLM on Groq, with the key from Settings). */
export function prepareTranslator(code: string): Promise<Translating | null> {
  const language = translationLanguage(code);
  if (!language) return Promise.resolve(null);
  const existing = translators.get(code);
  if (existing) return existing.catch(() => null);

  const promise = (async (): Promise<Translating> => {
    const groqKey = loadKeys().groq;
    if (!groqKey) throw new Error(noKeyMessage(language.name));
    return groqTranslator(code, groqKey);
  })();
  translators.set(code, promise);
  setStatus(code, LOADING);
  promise.then(
    () => setStatus(code, { kind: "ready" }),
    error => {
      translators.delete(code);
      setStatus(code, { kind: "error", message: error instanceof Error ? error.message : `Could not translate into ${language.name}.` });
    },
  );
  return promise.catch(() => null);
}

/** Forgets every translator (tests). */
export function resetTranslators() {
  translators.clear();
  statuses.clear();
  memoryLanguage = null;
}

// ---- The queue ---------------------------------------------------------------------------

// When translation is turned on in a long interview, only this many recent captions are
// translated.
const MAX_QUEUED = 200;

/**
 * Translates texts the newest first, so the panel never falls behind the interviewer:
 * in batches (one request per batch), or one at a time for a translator without translateMany.
 * Each text is translated once; a failed one is not retried.
 */
export class TranslationQueue {
  private results = new Map<string, string>();
  private pending: string[] = [];
  // The texts being translated now.
  private inFlight = new Set<string>();
  private running = false;
  private stopped = false;

  constructor(
    private readonly translator: Translating,
    private readonly onTranslated: (text: string, translation: string) => void,
  ) {}

  /** The translation of `text`: a string when done ("" when it failed), else undefined. */
  get(text: string) {
    return this.results.get(text);
  }

  /** Queues the texts (oldest first) that have no translation yet. */
  request(texts: string[]) {
    if (this.stopped) return;
    for (const text of texts.slice(-MAX_QUEUED)) {
      const clean = text.trim();
      if (!clean || this.results.has(clean) || this.inFlight.has(clean) || this.pending.includes(clean)) continue;
      this.pending.push(clean);
    }
    if (this.pending.length > MAX_QUEUED) this.pending.splice(0, this.pending.length - MAX_QUEUED);
    void this.run();
  }

  stop() {
    this.stopped = true;
    this.pending = [];
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    while (this.pending.length && !this.stopped) {
      // The newest texts first.
      const batch = this.translator.translateMany
        ? this.pending.splice(-GROQ_BATCH).reverse()
        : [this.pending.pop()!];
      batch.forEach(text => this.inFlight.add(text));
      let translations: string[] = [];
      try {
        translations = this.translator.translateMany
          ? await this.translator.translateMany(batch)
          : [await this.translator.translate(batch[0])];
      } catch {
        // Shown untranslated; one failed caption must not stop the rest.
      }
      batch.forEach(text => this.inFlight.delete(text));
      if (this.stopped) break;
      batch.forEach((text, i) => {
        const translation = (translations[i] ?? "").trim();
        this.results.set(text, translation);
        this.onTranslated(text, translation);
      });
    }
    this.running = false;
  }
}

/**
 * Translations of `texts` into `language`, keyed by trimmed text: a string when done ("" when
 * it failed), undefined while waiting. Newest texts are translated first; each only once.
 */
export function useTranslations(texts: string[], language: string): Record<string, string> {
  const ready = useTranslatorStatus(language).kind === "ready";
  const queueRef = useRef<TranslationQueue | null>(null);
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [queueVersion, setQueueVersion] = useState(0);

  // A new queue for each language; started once its translator is ready.
  useEffect(() => {
    setTranslations({});
    if (!language) return;
    let cancelled = false;
    void prepareTranslator(language).then(translator => {
      if (!translator || cancelled) return;
      queueRef.current = new TranslationQueue(translator, (text, translation) => {
        if (!cancelled) setTranslations(previous => ({ ...previous, [text]: translation }));
      });
      setQueueVersion(version => version + 1);
    });
    return () => {
      cancelled = true;
      queueRef.current?.stop();
      queueRef.current = null;
    };
  }, [language, ready]);

  useEffect(() => {
    queueRef.current?.request(texts);
  }, [texts, queueVersion]);

  return translations;
}

// ---- Answers -----------------------------------------------------------------------------

export interface AnswerLine {
  // Markdown kept as is: heading marks, list bullets or numbers, quote marks, indentation.
  prefix: string;
  // Text to translate ("" for blank lines and code, which stay untranslated).
  text: string;
  // The line as written, shown when there is nothing to translate or translation failed.
  original: string;
  // Part of a code block (fences included).
  code?: boolean;
}

const LINE_PREFIX = /^(\s*(?:(?:#{1,6}|[-*+]|\d+[.)]|>)\s+)*)(.*)$/;

/**
 * Splits a Markdown answer into lines to translate one by one, so the translation keeps
 * the answer's headings and lists. Emphasis marks are dropped from the translated text
 * (the translator would break them); code blocks stay untranslated. While the answer is
 * still streaming, its unfinished last line is left out.
 */
export function answerLines(answer: string, streaming = false): AnswerLine[] {
  const lines = answer.split("\n");
  if (streaming) lines.pop();
  let inCode = false;
  return lines.map(original => {
    if (/^\s*(```|~~~)/.test(original)) {
      inCode = !inCode;
      return { prefix: original, text: "", original, code: true };
    }
    if (inCode) return { prefix: original, text: "", original, code: true };
    const [, prefix = "", rest = ""] = original.match(LINE_PREFIX) ?? [];
    const text = plainText(rest);
    return text ? { prefix, text, original } : { prefix: original, text: "", original };
  });
}

/** Markdown emphasis and code marks removed: the text handed to the translator. */
export function plainText(markdown: string): string {
  return markdown.replace(/\*\*|__|`/g, "").trim();
}

/**
 * Splits text into sentences (keeping their Markdown), using the browser's sentence
 * segmenter when there is one.
 */
export function splitSentences(text: string): string[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  const pieces = Segmenter
    ? Array.from(new Segmenter("en", { granularity: "sentence" }).segment(text), part => part.segment)
    : text.split(/(?<=[.!?]["')\]]*)\s+/);
  return pieces.map(piece => piece.trim()).filter(Boolean);
}
