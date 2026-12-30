"use client";

import { SAMPLE_RATE, toPcm16 } from "./pcmCapture";
import { startsLikeQuestion } from "./questionDetection";

// Live caption providers. Each one receives 16 kHz mono audio and reports interim
// (still changing) and final captions. The customer picks one in Settings.

export type CaptionProvider = "deepgram" | "assemblyai" | "sherpa";

export const CAPTION_PROVIDERS: { id: CaptionProvider; name: string; summary: string }[] = [
  { id: "assemblyai", name: "AssemblyAI", summary: "Cloud service (default). Accurate, with formatted sentences; needs an AssemblyAI API key." },
  { id: "deepgram", name: "Deepgram", summary: "Cloud service. Fast and accurate; needs a Deepgram API key." },
  { id: "sherpa", name: "Sherpa-ONNX", summary: "Free and open source. Runs on your own computer (self-hosted server); audio never leaves it." },
];

// The caption model for new setups.
export const DEFAULT_CAPTION_PROVIDER: CaptionProvider = "assemblyai";

export const DEFAULT_SHERPA_URL = "ws://localhost:6006";
// AssemblyAI's model for note-taking and ambient transcription (vs. its voice-agent model).
const ASSEMBLYAI_MODEL = "assemblyai-stt-3-7-realtime";
// How long to wait for the formatted version of an ended turn before using the plain text.
const AAI_FORMAT_WAIT_MS = 1500;
// Silence (ms) after which AssemblyAI ends a turn when it is confident the speaker finished,
// and at the latest (defaults 128 and 1,280).
const AAI_MIN_TURN_SILENCE_MS = 700;
const AAI_MAX_TURN_SILENCE_MS = 2000;
// During long speech, settled words are emitted as complete sentences (at least this many
// words, so "Okay." stays with what follows)...
const AAI_MIN_SENTENCE_WORDS = 4;
// ...and only a run-on without any sentence end is cut, at a comma when possible, once this
// many words have settled.
const AAI_MAX_CHUNK_WORDS = 40;

export interface CaptionConfig {
  deepgramKey: string;
  assemblyaiKey: string;
  sherpaUrl: string;
}

export interface CaptionHandlers {
  onOpen: () => void;
  onTranscript: (text: string, isFinal: boolean) => void;
  // `opened` is false when the connection never started (usually a wrong key or URL).
  onClose: (info: { opened: boolean; reason?: string }) => void;
}

export interface CaptionSession {
  usageTicket?: string;
  send: (samples: Float32Array) => void;
  close: () => void;
}

export function providerName(provider: CaptionProvider) {
  return CAPTION_PROVIDERS.find(p => p.id === provider)?.name ?? provider;
}

/** What the provider needs that is not configured yet, or null when it is ready. */
export function missingCaptionSetting(provider: CaptionProvider, config: CaptionConfig): string | null {
  if (provider === "deepgram" && !config.deepgramKey) return "Deepgram API key";
  if (provider === "assemblyai" && !config.assemblyaiKey) return "AssemblyAI API key";
  if (provider === "sherpa" && !/^wss?:\/\/\S+$/.test(config.sherpaUrl)) return "Sherpa-ONNX server address";
  return null;
}

/** Wraps a WebSocket with the shared open/close bookkeeping. */
function connect(url: string, protocols: string[] | undefined, handlers: CaptionHandlers, onMessage: (data: unknown) => void) {
  const socket = new WebSocket(url, protocols);
  socket.binaryType = "arraybuffer";
  let opened = false;
  let closed = false;
  let reason: string | undefined;
  socket.onopen = () => { opened = true; handlers.onOpen(); };
  socket.onmessage = event => onMessage(event.data);
  socket.onerror = () => { reason ??= opened ? "connection error" : undefined; };
  socket.onclose = event => {
    if (closed) return;
    closed = true;
    handlers.onClose({ opened, reason: reason ?? (event.reason || undefined) });
  };
  return {
    socket,
    fail(message: string) { reason = message; },
    // Closing on purpose: no onClose callback (the caller already knows).
    shutdown() { closed = true; },
  };
}

function openDeepgram(key: string, handlers: CaptionHandlers, scheme = "token"): CaptionSession {
  const params = new URLSearchParams({
    model: "nova-2",
    encoding: "linear16",
    sample_rate: String(SAMPLE_RATE),
    channels: "1",
    interim_results: "true",
    smart_format: "true",
    punctuate: "true",
    endpointing: "300",
  });
  // Browsers cannot set headers on a WebSocket; Deepgram accepts the key as a subprotocol.
  const ws = connect(`wss://api.deepgram.com/v1/listen?${params}`, [scheme, key], handlers, data => {
    if (typeof data !== "string") return;
    const message = JSON.parse(data);
    if (message.type !== "Results") return;
    const text = message.channel?.alternatives?.[0]?.transcript?.trim();
    if (text) handlers.onTranscript(text, !!message.is_final);
  });
  return {
    send: samples => { if (ws.socket.readyState === WebSocket.OPEN) ws.socket.send(toPcm16(samples)); },
    close: () => {
      ws.shutdown();
      try {
        if (ws.socket.readyState === WebSocket.OPEN) ws.socket.send(JSON.stringify({ type: "CloseStream" }));
      } finally {
        setTimeout(() => ws.socket.close(), 500);
      }
    },
  };
}

async function openAssemblyAI(apiHeaders: Record<string, string>, handlers: CaptionHandlers): Promise<CaptionSession> {
  // The API key stays on the server side of this app; the browser gets a short-lived token.
  const response = await fetch("/api/captions/token", { method: "POST", headers: apiHeaders, cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.token) throw new Error(result.error || `AssemblyAI token request failed (HTTP ${response.status}).`);
  const params = new URLSearchParams({
    token: result.token,
    speech_model: ASSEMBLYAI_MODEL,
    encoding: "pcm_s16le",
    sample_rate: String(SAMPLE_RATE),
    format_turns: "true",
    // End a turn only after a real pause, so a sentence with a short hesitation in it ("So we
    // proceeded… with the change") stays one caption. The words stream live meanwhile.
    min_turn_silence: String(AAI_MIN_TURN_SILENCE_MS),
    max_turn_silence: String(AAI_MAX_TURN_SILENCE_MS),
  });
  // A "turn" lasts until the speaker pauses, and each Turn message repeats the whole turn
  // so far. Captions are emitted as the turn's words settle:
  // - at the end of the turn, whatever was not emitted yet (formatted text preferred,
  //   unformatted after a short wait, so a turn is never lost);
  // - during long speech, each complete sentence as soon as its words have settled, so
  //   captions keep up with a speaker who talks for a long time without pausing.
  let turn = -1;            // turn_order being captioned
  let emitted = 0;          // words of that turn already emitted as final captions
  let finishedTurn = -1;    // last turn fully emitted
  let pendingEnd: { order: number; words: string[]; timer: ReturnType<typeof setTimeout> } | null = null;

  // `start` is the word index the chunk begins at; only a turn's first chunk is capitalized.
  const emit = (words: string[], start: number) => {
    const text = words.join(" ").trim();
    if (!text) return;
    handlers.onTranscript(start === 0 ? text.charAt(0).toUpperCase() + text.slice(1) : text, true);
  };
  const finishTurn = (order: number, words: string[]) => {
    if (pendingEnd?.order === order) {
      clearTimeout(pendingEnd.timer);
      pendingEnd = null;
    }
    if (order <= finishedTurn) return;
    finishedTurn = order;
    emit(words.slice(emitted), emitted);
  };
  const flushPending = () => {
    if (pendingEnd) finishTurn(pendingEnd.order, pendingEnd.words);
  };

  const ws = connect(`wss://streaming.assemblyai.com/v3/ws?${params}`, undefined, handlers, data => {
    if (typeof data !== "string") return;
    const message = JSON.parse(data);
    if (message.type === "Error") ws.fail(message.error || `AssemblyAI error ${message.error_code}`);
    if (message.type !== "Turn" || typeof message.transcript !== "string") return;
    const order = typeof message.turn_order === "number" ? message.turn_order : turn + 1;
    if (order <= finishedTurn) return;
    if (order !== turn) {
      // A new turn began: settle the previous one first.
      flushPending();
      turn = order;
      emitted = 0;
    }
    const words: string[] = message.transcript.split(/\s+/).filter(Boolean);

    if (message.end_of_turn) {
      if (message.turn_is_formatted !== false) {
        finishTurn(order, words);
      } else if (!pendingEnd) {
        // Wait briefly for the formatted version of this turn; use this text if none comes.
        pendingEnd = { order, words, timer: setTimeout(() => finishTurn(order, words), AAI_FORMAT_WAIT_MS) };
      }
      return;
    }

    // Long speech: emit settled words (up to a punctuation mark when possible) in chunks.
    const settled: unknown[] = Array.isArray(message.words) ? message.words : [];
    if (settled.length === words.length) {
      let stable = 0;
      while (stable < settled.length && (settled[stable] as { word_is_final?: boolean }).word_is_final) stable++;
      // The last complete sentence among the settled words.
      let end = 0;
      for (let i = stable - 1; i >= emitted + AAI_MIN_SENTENCE_WORDS - 1; i--) {
        if (/[.?!]["')]?$/.test(words[i])) { end = i + 1; break; }
      }
      if (!end && stable - emitted >= AAI_MAX_CHUNK_WORDS) {
        end = stable;
        for (let i = stable - 1; i >= emitted + AAI_MIN_SENTENCE_WORDS; i--) {
          if (/[,;:]$/.test(words[i])) { end = i + 1; break; }
        }
      }
      if (end > emitted) {
        emit(words.slice(emitted, end), emitted);
        emitted = end;
      }
    }
    const rest = words.slice(emitted).join(" ");
    if (rest) handlers.onTranscript(rest, false);
  });
  return {
    usageTicket: result.usageTicket,
    send: samples => { if (ws.socket.readyState === WebSocket.OPEN) ws.socket.send(toPcm16(samples)); },
    close: () => {
      flushPending();
      ws.shutdown();
      // Ends billing right away; the server replies with Termination and closes.
      if (ws.socket.readyState === WebSocket.OPEN) ws.socket.send(JSON.stringify({ type: "Terminate" }));
      setTimeout(() => ws.socket.close(), 2000);
    },
  };
}

/** Sherpa-ONNX models output UPPERCASE text without punctuation; make it read like a sentence. */
function tidySherpaText(text: string, final: boolean) {
  const lower = text.trim().toLowerCase().replace(/\bi\b/g, "I").replace(/\bi'(m|ve|d|ll)\b/g, "I'$1");
  const sentence = lower.charAt(0).toUpperCase() + lower.slice(1);
  if (!final || /[.?!]$/.test(sentence)) return sentence;
  // An ending mark lets question detection (and auto answer) see where each question ends.
  return `${sentence}${startsLikeQuestion(sentence) ? "?" : "."}`;
}

function openSherpa(url: string, handlers: CaptionHandlers): CaptionSession {
  // Protocol of sherpa-onnx's streaming websocket servers (Python streaming_server.py and
  // C++ sherpa-onnx-online-websocket-server): raw float32 16 kHz audio in, JSON
  // {"text", "segment", ["is_final"]} out. A segment is final when a newer one starts.
  let segment = -1;
  let text = "";
  let finalized = true;
  const finish = () => {
    if (!finalized && text) handlers.onTranscript(tidySherpaText(text, true), true);
    finalized = true;
  };
  const ws = connect(url, undefined, handlers, data => {
    if (typeof data !== "string" || data === "Done!") return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    const nextSegment = typeof message.segment === "number" ? message.segment : segment;
    const nextText = typeof message.text === "string" ? message.text.trim() : "";
    if (nextSegment !== segment) {
      finish();
      segment = nextSegment;
      text = "";
    }
    if (nextText) {
      text = nextText;
      finalized = false;
      handlers.onTranscript(tidySherpaText(text, false), false);
    }
    if (message.is_final === true) finish();
  });
  const socket = ws.socket;
  const originalOnClose = socket.onclose;
  socket.onclose = event => { finish(); originalOnClose?.call(socket, event); };
  return {
    send: samples => { if (socket.readyState === WebSocket.OPEN) socket.send(samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength)); },
    close: () => {
      ws.shutdown();
      if (socket.readyState === WebSocket.OPEN) socket.send("Done");
      setTimeout(() => socket.close(), 1000);
    },
  };
}

// A caption longer than this many sentences, or words, is split into several captions.
export const MAX_CAPTION_SENTENCES = 3;
export const MAX_CAPTION_WORDS = 40;

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Cuts a long sentence into pieces of at most `maxWords`, at a comma/semicolon when one is near the end of the piece. */
function cutLong(sentence: string, maxWords: number): string[] {
  const words = sentence.split(/\s+/).filter(Boolean);
  const pieces: string[] = [];
  let start = 0;
  while (words.length - start > maxWords) {
    let end = start + maxWords;
    for (let i = start + maxWords - 1; i >= start + Math.floor(maxWords / 2); i--) {
      if (/[,;:]$/.test(words[i])) { end = i + 1; break; }
    }
    pieces.push(words.slice(start, end).join(" "));
    start = end;
  }
  pieces.push(words.slice(start).join(" "));
  return pieces;
}

/** Splits text into captions of at most `max` sentences and `maxWords` words each (a sentence ends at . ? or ! followed by a new capitalized sentence). */
export function splitCaption(text: string, max = MAX_CAPTION_SENTENCES, maxWords = MAX_CAPTION_WORDS): string[] {
  const sentences = text.trim().split(/(?<=[.?!]["')]?)\s+(?=["'(]?[A-Z0-9])/).filter(Boolean);
  const parts: string[] = [];
  let group: string[] = [];
  let groupWords = 0;
  const flush = () => { if (group.length) parts.push(group.join(" ")); group = []; groupWords = 0; };
  for (const sentence of sentences.flatMap(s => cutLong(s, maxWords))) {
    const n = wordCount(sentence);
    if (group.length && (group.length >= max || groupWords + n > maxWords)) flush();
    group.push(sentence);
    groupWords += n;
  }
  flush();
  return parts;
}

export async function openCaptionSession(
  provider: CaptionProvider,
  config: CaptionConfig,
  apiHeaders: Record<string, string>,
  rawHandlers: CaptionHandlers,
): Promise<CaptionSession> {
  // Words of the current stretch already shown as final captions while it was still being
  // spoken, so the same words are not shown again by later updates or by the real final.
  let shownWords = 0;
  const handlers: CaptionHandlers = {
    ...rawHandlers,
    onTranscript: (text, isFinal) => {
      const words = text.split(/\s+/).filter(Boolean);
      const rest = words.slice(shownWords).join(" ");
      if (!isFinal) {
        // Long live speech: finished pieces become their own captions, the last stays live.
        const parts = splitCaption(rest);
        for (const part of parts.slice(0, -1)) {
          rawHandlers.onTranscript(part, true);
          shownWords += wordCount(part);
        }
        if (parts.length) rawHandlers.onTranscript(parts[parts.length - 1], false);
        return;
      }
      for (const part of splitCaption(rest)) rawHandlers.onTranscript(part, true);
      shownWords = Math.max(0, shownWords - words.length);
    },
  };
  switch (provider) {
    case "assemblyai": return openAssemblyAI(apiHeaders, handlers);
    case "sherpa": return openSherpa(config.sherpaUrl, handlers);
    default:
      return openDeepgram(config.deepgramKey, handlers);
  }
}

/** Checks that a Sherpa-ONNX server answers at `url` (run from the browser, since the server is usually on this computer). */
export function testSherpaServer(url: string, timeoutMs = 5000): Promise<boolean> {
  return new Promise(resolve => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => { socket.close(); resolve(false); }, timeoutMs);
    socket.onopen = () => {
      clearTimeout(timer);
      socket.send("Done");
      socket.close();
      resolve(true);
    };
    socket.onerror = () => { clearTimeout(timer); resolve(false); };
  });
}
