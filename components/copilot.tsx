"use client";

import { openingSentence } from "@/lib/openingSentence";
import ReactMarkdown from "react-markdown";
import { createPortal } from "react-dom";
import { FloatingAnswer } from "@/components/FloatingAnswer";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Split } from "@/components/ui/split";
import {
  ArrowRight, Sparkles, BarChart3, BookOpen, Eraser, ExternalLink, FileText, Globe, Headphones, LayoutList, MessageSquareText, MessagesSquare, Plus, Star, Target,
} from "lucide-react";
import RecorderTranscriber from "@/components/recorder";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { fitConversation } from "@/lib/answerText";
import { FLAGS } from "@/lib/types";
import { apiHeaders, missingRequiredKeys, useKeys } from "@/lib/settings";
import { downloadInterviewText, newId, type Session, type SessionAnswer } from "@/lib/sessions";
import { PDFManager } from "@/components/PDFManager";
import { PDFModal } from "@/components/PDFModal";
import { transcriptionManager, ChatMessage, NO_LIVE_WORDS, type LiveWords } from "@/lib/transcriptionManager";
import { ChatTranscription, formatChatTranscript } from "@/components/ChatTranscription";
import { CopyButton } from "@/components/CopyButton";
import { answerLines, plainText, splitSentences, translationLanguage, useTranslationLanguage, useTranslations, useTranslatorStatus } from "@/lib/translation";

import { createCompletionStreamParser } from "@/lib/completionStream";
import { recordUsage } from "@/lib/usage";
import { findLastQuestion, speakerLabelFor, stripTimestamps } from "@/lib/questionDetection";

// Silence after the last live transcript line before an automatic answer starts.
const AUTO_ANSWER_PAUSE_MS = 1500;
// The "recent turn" the answer responds to: captions from this long before the newest one.
const RECENT_WINDOW_MS = 30_000;
// After each live caption, the document search for the new window starts this soon, so it
// is usually finished by the time the answer is requested.
const PREFETCH_DELAY_MS = 100;
// Earlier answers of the session sent with each request (the server keeps the newest
// ones that fit its size limit).
const EARLIER_ANSWERS_SENT = 10;

/**
 * Live captions from the last 30 seconds (measured back from the newest caption), or
 * undefined when the transcript has typed text after the last caption; the server
 * then uses the end of the transcript instead.
 */
function recentCaptions(transcript: string): string | undefined {
  const messages = transcriptionManager.getMessages().filter(m => !m.isInterim);
  const last = messages[messages.length - 1];
  // Compared without the transcript's timestamps: a bubble can hold several captions.
  const flat = (text: string) => stripTimestamps(text).replace(/\s+/g, " ").trim();
  if (!last || !flat(transcript).endsWith(flat(last.text))) return undefined;
  const end = new Date(last.updatedAt ?? last.timestamp).getTime();
  return messages
    .filter(m => new Date(m.updatedAt ?? m.timestamp).getTime() >= end - RECENT_WINDOW_MS)
    .map(m => m.text)
    .join(' ');
}

/**
 * Calls `save` when `value` changes within the same session. The first run after a
 * session switch is skipped: that render still holds the previous session's value.
 */
function useSaveToSession<T>(sessionId: string, value: T, save: (value: T) => void) {
  const seenSession = useRef<string | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => {
    if (seenSession.current !== sessionId) {
      seenSession.current = sessionId;
      return;
    }
    saveRef.current(value);
  }, [sessionId, value]);
}

interface SubmitHints {
  // Newest question detected in the recent captions.
  question?: string;
  // Captions from about the last 30 seconds.
  recent?: string;
}

// Tailwind preflight strips default element styles, so restore them for answers.
const markdownComponents = {
  h1: (props: any) => <h3 className="text-lg font-semibold text-gray-900 mt-4" {...props} />,
  h2: (props: any) => <h3 className="text-lg font-semibold text-gray-900 mt-4" {...props} />,
  h3: (props: any) => <h3 className="text-base font-semibold text-indigo-800 mt-4 border-b border-gray-200 pb-1" {...props} />,
  p: (props: any) => <p className="whitespace-pre-wrap" {...props} />,
  ul: (props: any) => <ul className="list-disc pl-6 space-y-1" {...props} />,
  ol: (props: any) => <ol className="list-decimal pl-6 space-y-1" {...props} />,
  strong: (props: any) => <strong className="font-semibold text-gray-900" {...props} />,
  code: (props: any) => <code className="bg-gray-200 px-1 rounded text-sm" {...props} />,
  pre: (props: any) => <pre className="bg-gray-900 text-gray-100 p-3 rounded overflow-x-auto text-sm" {...props} />,
};

interface AnswerSentence {
  // Markdown shown (the first sentence of a list item or quote carries its marker).
  markdown: string;
  // Text to translate.
  text: string;
}

interface AnswerBlock {
  // Code blocks and headings: shown whole (headings translated whole).
  markdown?: string;
  text?: string;
  // Paragraph lines and list items: one translation per sentence.
  sentences?: AnswerSentence[];
  // List items: later sentences line up with the item's text.
  indent?: boolean;
}

/**
 * Splits an answer into the parts that each get their translation underneath: every
 * sentence of a paragraph or list item, and every heading. Code blocks stay untranslated.
 */
function answerBlocks(answer: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let code: string[] | null = null;
  for (const line of answerLines(answer)) {
    if (line.code) {
      if (!code) {
        code = [];
        blocks.push({ markdown: "" });
      }
      code.push(line.original);
      blocks[blocks.length - 1].markdown = code.join("\n");
      continue;
    }
    code = null;
    if (!line.original.trim()) continue;
    if (!line.text || /^\s*#/.test(line.prefix)) {
      blocks.push({ markdown: line.original, text: line.text });
      continue;
    }
    const sentences = splitSentences(line.original.slice(line.prefix.length)).map((sentence, index) => ({
      markdown: index === 0 ? line.prefix + sentence : sentence,
      text: plainText(sentence),
    }));
    blocks.push({ sentences, indent: /^\s*([-*+]|\d+[.)])\s/.test(line.prefix) });
  }
  return blocks;
}

function Translation({ text, target, className }: { text: string | undefined; target: { code: string; rtl?: boolean }; className?: string }) {
  if (text === "") return null;
  return (
    <div
      data-testid="answer-translation"
      lang={target.code}
      dir={target.rtl ? "rtl" : "ltr"}
      className={`mt-0.5 mb-1 border-l-2 border-indigo-200 pl-2 text-sm text-gray-500 ${className ?? ""}`}
    >
      {text ?? <span className="text-gray-400">…</span>}
    </div>
  );
}

/**
 * The answer, with each sentence's translation (into the caption translation language)
 * right under it. Sentences are translated as soon as they have finished streaming. The
 * English answer is what gets copied, starred and sent back to the model.
 */
function TranslatedAnswer({ answer, streaming, mirror }: { answer: string; streaming: boolean; mirror: HTMLElement | null }) {
  const [language] = useTranslationLanguage();
  const ready = useTranslatorStatus(language).kind === "ready";
  const target = ready && !answer.startsWith("⚠") ? translationLanguage(language) : undefined;
  const blocks = useMemo(() => answerBlocks(answer), [answer]);
  // Every part, in order; while streaming, the last one may be unfinished and waits.
  const parts = useMemo(
    () => blocks.flatMap(block => block.sentences ?? [{ markdown: block.markdown ?? "", text: block.text ?? "" }]),
    [blocks],
  );
  const done = new Set(streaming ? parts.slice(0, -1) : parts);
  const texts = useMemo(
    () => (streaming ? parts.slice(0, -1) : parts).map(part => part.text).filter(Boolean),
    [parts, streaming],
  );
  const translations = useTranslations(target ? texts : [], language);

  const translationOf = (part: AnswerSentence) => (part.text && done.has(part) ? translations[part.text] : "");

  const original = <ReactMarkdown components={markdownComponents}>{answer}</ReactMarkdown>;
  const content = !target ? original : (
    <>
      {blocks.map((block, index) => (
        <div key={index}>
          {block.sentences ? (
            block.sentences.map((sentence, position) => (
              <div key={position} className={block.indent && position > 0 ? "pl-6" : undefined}>
                <ReactMarkdown components={markdownComponents}>{sentence.markdown}</ReactMarkdown>
                <Translation text={translationOf(sentence)} target={target} className={block.indent ? "ml-6" : undefined} />
              </div>
            ))
          ) : (
            <>
              <ReactMarkdown components={markdownComponents}>{block.markdown ?? ""}</ReactMarkdown>
              {block.text && <Translation text={translationOf(parts.find(part => part.markdown === block.markdown)!)} target={target} />}
            </>
          )}
        </div>
      ))}
    </>
  );
  return <>{content}{mirror && createPortal(original, mirror)}</>;
}

interface CopilotProps {
  // The open interview session; switching to another session reloads everything from it.
  session: Session;
  onSessionChange: (patch: Partial<Pick<Session, "title" | "transcript" | "messages" | "prompt" | "documents" | "knowledge" | "answerViewStart">>) => void;
  // Saves (or updates, after "Go ahead") an answer in the session.
  onAnswer: (answer: Omit<SessionAnswer, "starred" | "createdAt">) => void;
  onToggleStar: (answerId: string) => void;
  onOpenSettings?: () => void;
  // False while another view (Dashboard, Settings) is shown: shortcuts are then ignored.
  active: boolean;
}

// Streams answers from /api/completion.
function useGeminiCompletion(body: any, headers: Record<string, string>) {
  const [completion, setCompletion] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);
  const [extractedQuestion, setExtractedQuestion] = useState<string>("");
  const [citations, setCitations] = useState<any[]>([]);
  // Identifies the current answer in the session; "Go ahead" keeps the same id.
  const [answerId, setAnswerId] = useState<string>("");

  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);
  // Sample the next frame after React commits the sentence. Store durations only.
  const latency = useRef<{ start: number; prefix: number; signal: AbortSignal; word?: number; first?: number } | null>(null);
  useLayoutEffect(() => {
    const sample = latency.current;
    if (!sample || sample.signal.aborted || completion.trimStart().startsWith("\u26a0")) return;
    const text = completion.slice(sample.prefix).trimStart();
    const sentence = openingSentence(text, !isLoading);
    if (!text || (!sentence && sample.word !== undefined)) return;
    requestAnimationFrame(() => {
      if (sample.signal.aborted || sample !== latency.current) return;
      const now = performance.now();
      if (sample.word === undefined) {
        sample.word = now;
        performance.measure("interview.first-word", { start: sample.start, end: now });
      }
      if (!sentence) return;
      if (sample.first === undefined) {
        sample.first = now;
        performance.measure("interview.first-sentence", { start: sample.start, end: now });
      }
      if (text.slice(sentence.length).trim()) {
        performance.measure("interview.continuation-gap", { start: sample.first, end: now });
        latency.current = null;
      }
    });
  }, [completion, isLoading]);
  // The conversation the current answer was built from, reused by "Go ahead".
  const lastRequest = useRef<SessionAnswer["requestContext"]>(undefined);

  // The whole transcript is always sent; hints focus retrieval and the prompt on the recent turn.
  // `previousAnswer` makes this a continuation that is appended to that answer ("Go ahead").
  const submit = useCallback(async (text: string, hints: SubmitHints = {}, previousAnswer?: string) => {
    if (!text.trim()) return;

    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    latency.current = body.flag === FLAGS.COPILOT
      ? { start: performance.now(), prefix: previousAnswer ? previousAnswer.trimEnd().length + 2 : 0, signal: controller.signal }
      : null;
    if (latency.current) performance.mark("interview.answer-requested");
    if (!previousAnswer) lastRequest.current = { text: fitConversation(text), hints };
    setIsLoading(true);
    setError(null);
    if (!previousAnswer) {
      setCompletion("");
      setExtractedQuestion("");
      setCitations([]);
      setAnswerId(newId());
    }

    try {
      const response = await fetch("/api/completion", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify({
          ...body,
          stream: true,
          prompt: text,
          question: hints.question,
          recent: hints.recent,
          previousAnswer,
          // "Go ahead" already sends the answer it extends; do not send it twice.
          earlierAnswers: previousAnswer
            ? body.earlierAnswers?.filter((a: { id: string }) => a.id !== answerId)
            : body.earlierAnswers,
        }),
      });

      if (controller.signal.aborted) return;
      if (!response.ok) {
        // Handle error responses (missing key, overloaded API)
        if (response.status === 503 || response.status === 401 || response.status === 400 || response.status === 413) {
          const errorData = await response.json();
          if (previousAnswer) throw new Error(errorData.error || "Could not extend this answer.");
          setCompletion(`⚠️ ${errorData.error || "AI service is temporarily unavailable. Please try again in a moment."}`);
          
          if (errorData.extractedQuestion) {
            setExtractedQuestion(errorData.extractedQuestion);
          }
          if (errorData.citations && errorData.citations.length > 0) {
            setCitations(errorData.citations);
          }
          return;
        }
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (!reader) {
        throw new Error("No response body");
      }

      const prefix = previousAnswer ? `${previousAnswer.trimEnd()}\n\n` : "";
      let result = "";
      const parser = createCompletionStreamParser(
        text => {
          result += text;
          setCompletion(prefix + result.trimStart());
        },
        data => {
          // What the answer used, for the Usage page (an answer that failed counts its tokens only).
          if (data.usage) recordUsage(data.usage, { answer: data.type === 'citations' });
          if (previousAnswer && data.type === 'usage') {
            throw new Error(result.match(/\u26a0\ufe0f?\s*([^\n]+)/)?.[1] || "Could not extend this answer.");
          }
          if (data.type === 'citations') {
            setCitations(data.citations || []);
            setExtractedQuestion(data.extractedQuestion || '');
          }
        },
      );
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (controller.signal.aborted) break;
          if (done) {
            parser.push(decoder.decode());
            parser.finish();
            break;
          }
          parser.push(decoder.decode(value, { stream: true }));
        }
      } finally {
        reader.releaseLock();
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        if (previousAnswer) setCompletion(previousAnswer);
        setError(err instanceof Error ? err : new Error("Unknown error"));
      }
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setIsLoading(false);
      }
    }
  }, [body, headers, answerId]);

  /** Extends the current answer with more depth for the same question. */
  const goAhead = useCallback((currentAnswer: string) => {
    const last = lastRequest.current;
    if (last && currentAnswer.trim()) submit(last.text, last.hints, currentAnswer);
  }, [submit]);

  const stop = useCallback(() => {
    activeRequest.current?.abort();
    setIsLoading(false);
  }, []);

  /** Shows a saved answer (or nothing) when another session is opened. */
  const restore = useCallback((answer: SessionAnswer | undefined, transcript: string) => {
    activeRequest.current?.abort();
    activeRequest.current = null;
    setIsLoading(false);
    setError(null);
    setCitations([]);
    setCompletion(answer?.text ?? "");
    setExtractedQuestion(answer?.question ?? "");
    setAnswerId(answer?.id ?? "");
    const savedQuestion = answer?.question?.trim();
    const fallback = savedQuestion || transcript.trim();
    lastRequest.current = answer?.requestContext ?? (answer && fallback
      ? { text: fallback, hints: { recent: savedQuestion, question: savedQuestion } }
      : undefined);
  }, []);

  return {
    completion,
    lastRequest,
    isLoading,
    error,
    submit,
    goAhead,
    stop,
    restore,
    extractedQuestion,
    citations,
    answerId,
  };
}

export function Copilot({ session, onSessionChange, onAnswer, onToggleStar, onOpenSettings, active }: CopilotProps) {
  const activeRef = useRef(active);
  activeRef.current = active;
  const keys = useKeys();
  const missingKeys = missingRequiredKeys(keys);
  const [transcribedText, setTranscribedText] = useState<string>(session.transcript);
  const [flag, setFlag] = useState<FLAGS>(FLAGS.COPILOT);
  // The session's applied prompt (instructions and notes).
  const [bg, setBg] = useState<string>(session.prompt);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  // Words the caption model is still recognizing, shown live at the end of the captions.
  const [interimCaption, setInterimCaption] = useState<LiveWords>(NO_LIVE_WORDS);
  const setLiveWords = useCallback((text: string, speaker: "interviewer" | "me") =>
    setInterimCaption(previous => (previous[speaker] === text ? previous : { ...previous, [speaker]: text })), []);
  const [showChatView, setShowChatView] = useState<boolean>(true);
  const chatText = useMemo(() => formatChatTranscript(chatMessages), [chatMessages]);
  const [autoAnswer, setAutoAnswer] = useState<boolean>(false);
  const [autoStatus, setAutoStatus] = useState<string>("");
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
  const [toolsCollapsed, setToolsCollapsed] = useState(false);
  const [floatingBody, setFloatingBody] = useState<HTMLDivElement | null>(null);
  const followAnswers = useRef(true);
  const answerScrollRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLTextAreaElement>(null);
  // Transcript length already checked for questions, so each question is answered once.
  const autoCheckedUpTo = useRef(0);
  // True when live transcription added text that has not been checked yet.
  const liveTextPending = useRef(false);
  // Same, for starting the document search early (prefetch).
  const prefetchPending = useRef(false);
  const lastPrefetched = useRef("");
  const [pdfModal, setPdfModal] = useState<{
    isOpen: boolean, 
    filename: string, 
    page?: number, 
    citation?: any
  }>({
    isOpen: false,
    filename: '',
    page: undefined,
    citation: undefined
  });

  // Keys and this session's document namespace travel with every request.
  const headers = useMemo(() => apiHeaders(keys, session.namespace), [keys, session.namespace]);
  // The session's earlier answers go with each request, so new answers build on them.
  const earlierAnswers = useMemo(
    () => session.answers
      .filter(a => a.mode === "copilot" && a.text.trim() && !a.text.trimStart().startsWith("\u26a0"))
      .slice(-EARLIER_ANSWERS_SENT)
      .map(a => ({ id: a.id, question: a.question, text: a.text })),
    [session.answers],
  );
  // The session's knowledge profile (studied from its documents and prompt) goes with every answer.
  const knowledge = session.knowledge?.profile;
  const body = useMemo(() => ({ bg, flag, earlierAnswers, knowledge }), [bg, flag, earlierAnswers, knowledge]);
  const { completion, lastRequest, isLoading, error, submit, goAhead, restore, extractedQuestion, citations, answerId } =
    useGeminiCompletion(body, headers);

  // Ctrl+G = "Go ahead"; a ref keeps the window key handler on the latest answer.
  const goAheadRef = useRef(() => {});
  const visibleAnswers = session.answers.slice(session.answerViewStart ?? 0);
  const previousAnswers = visibleAnswers.filter(answer => answer.id !== answerId);
  const canExtend = session.answers.find(answer => answer.id === answerId)?.mode !== "summarizer" && flag === FLAGS.COPILOT && !isLoading && !!completion && !completion.startsWith("⚠️");
  goAheadRef.current = () => {
    if (canExtend) goAhead(completion);
  };

  const formRef = useRef<HTMLFormElement>(null);

  // The four areas fill the window from where they start down to its bottom edge, so no
  // area (the captions included) grows taller than the window; each scrolls inside itself.
  const workAreaRef = useRef<HTMLDivElement>(null);
  const [workAreaHeight, setWorkAreaHeight] = useState<number | string>("calc(100vh - 11rem)");
  useLayoutEffect(() => {
    const fit = () => {
      const top = workAreaRef.current?.getBoundingClientRect().top;
      if (top !== undefined) setWorkAreaHeight(Math.max(520, Math.floor(window.innerHeight - (top + window.scrollY) - 16)));
    };
    fit();
    window.addEventListener("resize", fit);
    const observer = new ResizeObserver(fit);
    if (workAreaRef.current?.parentElement) observer.observe(workAreaRef.current.parentElement);
    return () => { window.removeEventListener("resize", fit); observer.disconnect(); };
  }, []);
  const handleKeyDown = useCallback((event: KeyboardEvent) => {
    if (event.ctrlKey && !event.shiftKey && activeRef.current) {
      switch (event.key) {
        case "Enter":
          event.preventDefault();
          if (formRef.current) {
            const submitEvent = new Event("submit", {
              cancelable: true,
              bubbles: true,
            });
            formRef.current.dispatchEvent(submitEvent);
          }
          break;
        case "g":
          event.preventDefault();
          goAheadRef.current();
          break;
      }
    }
  }, []);

  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleKeyDown]);

  // Update chat messages periodically
  useEffect(() => {
    const interval = setInterval(() => {
      setChatMessages(transcriptionManager.getMessages());
    }, 500);

    return () => clearInterval(interval);
  }, []);

  const addTextinTranscription = (text: string, speaker: 'user' | 'system' | 'external' = 'external') => {
    // Use the transcription manager to format and prevent duplicates
    const formattedText = transcriptionManager.formatWithTimestamp(text);
    liveTextPending.current = true;
    prefetchPending.current = true;
    // Microphone captions are the candidate: labelled ME, so they never count as a question.
    const role = speaker === 'user' ? 'me' : 'interviewer';
    const append = (prev: string) => prev + speakerLabelFor(prev, role) + formattedText;

    setTranscribedText(append);
    
    // Update chat messages from transcription manager
    setChatMessages(transcriptionManager.getMessages());
  };

  const addSpeakerLabel = (speaker: string) => {
    const label = `\n\n--- ${speaker} ---\n`;
    setTranscribedText((prev) => prev + label);
  };
  
  const openPDFModal = (filename: string, page?: number, citation?: any) => {
    setPdfModal({
      isOpen: true,
      filename,
      page,
      citation
    });
  };

  const closePDFModal = () => {
    setPdfModal({
      isOpen: false,
      filename: '',
      page: undefined,
      citation: undefined
    });
  };
  function replaceTranscript(text: string, messages: ChatMessage[]) {
    transcriptionManager.load(messages);
    setChatMessages(transcriptionManager.getMessages());
    setTranscribedText(text);
    setInterimCaption(NO_LIVE_WORDS);
    autoCheckedUpTo.current = text.length;
    liveTextPending.current = false;
    prefetchPending.current = false;
    lastPrefetched.current = "";
  }

  function clearTranscript() {
    replaceTranscript("", []);
    setAutoStatus("");
  }

  useEffect(() => {
    const enabled = localStorage.getItem("autoAnswer") === "true";
    setAutoAnswer(enabled);
    if (enabled) setAutoStatus("Listening for questions…");
  }, []);

  // Opening another session (or a new one) replaces everything on screen with its data.
  const loadedSessionId = useRef<string | null>(null);
  useEffect(() => {
    if (loadedSessionId.current === session.id) return;
    loadedSessionId.current = session.id;
    replaceTranscript(session.transcript, session.messages);
    setBg(session.prompt);
    setAutoStatus(localStorage.getItem("autoAnswer") === "true" ? "Listening for questions…" : "");
    // Show the session's newest answer again.
    followAnswers.current = true;
    restore(session.answers.slice(session.answerViewStart ?? 0).at(-1), session.transcript);
    // Only the session id matters here; the other values are read once on switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  // Save the transcript, prompt, and captions into the session as they change.
  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;
  useSaveToSession(session.id, transcribedText, transcript => onSessionChangeRef.current({ transcript }));
  useSaveToSession(session.id, bg, prompt => onSessionChangeRef.current({ prompt }));
  // Captions are polled every 500 ms; save only when a new final caption arrived.
  const finalCaptions = chatMessages.filter(m => !m.isInterim);
  const captionsSignature = `${finalCaptions.length}|${finalCaptions[finalCaptions.length - 1]?.id ?? ""}`;
  useSaveToSession(session.id, captionsSignature, () => {
    onSessionChangeRef.current({ messages: transcriptionManager.getMessages().filter(m => !m.isInterim) });
  });

  // Every finished answer is saved in the session ("Go ahead" updates the same answer).
  const onAnswerRef = useRef(onAnswer);
  onAnswerRef.current = onAnswer;
  useEffect(() => {
    if (isLoading || !answerId || !completion.trim() || completion.trimStart().startsWith("⚠")) return;
    if (session.answers.some(a => a.id === answerId && a.text === completion)) return;
    onAnswerRef.current({
      id: answerId,
      requestContext: lastRequest.current,
      question: extractedQuestion,
      text: completion,
      mode: flag === FLAGS.COPILOT ? "copilot" : "summarizer",
    });
    // Saved once per finished answer; the mode and question are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, answerId, completion]);
  const starred = session.answers.find(a => a.id === answerId)?.starred ?? false;

  const toggleAutoAnswer = (checked: boolean) => {
    setAutoAnswer(checked);
    localStorage.setItem("autoAnswer", String(checked));
    // Only questions asked from now on are answered automatically.
    autoCheckedUpTo.current = transcribedText.length;
    liveTextPending.current = false;
    setAutoStatus(checked ? "Listening for questions…" : "");
  };

  // Prefetch: search the documents for the latest 30-second window while the interviewer
  // is still talking. The answer request then reuses the finished search.
  useEffect(() => {
    if (flag !== FLAGS.COPILOT || !prefetchPending.current) return;
    const timer = setTimeout(() => {
      prefetchPending.current = false;
      const recent = recentCaptions(transcribedText);
      if (!recent || recent === lastPrefetched.current) return;
      lastPrefetched.current = recent;
      const unchecked = transcribedText.slice(Math.min(autoCheckedUpTo.current, transcribedText.length));
      const question = findLastQuestion(unchecked);
      fetch("/api/completion", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ flag, bg, knowledge, prompt: transcribedText, recent, question,
          prefetch: true, prepareOpening: autoAnswer && !!question }),
      }).then(async response => {
        if (response.ok && response.status !== 204) {
          const data = await response.json();
          if (data.usage) recordUsage(data.usage, { answer: false });
        }
      }).catch(() => {});
    }, PREFETCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [transcribedText, flag, headers, bg, knowledge, autoAnswer]);

  // Auto answer: once live speech pauses, answer the newest question in the new text.
  // Manual edits never trigger it; a newer question replaces an answer in progress.
  useEffect(() => {
    if (!autoAnswer || flag !== FLAGS.COPILOT || !liveTextPending.current) return;
    const timer = setTimeout(() => {
      liveTextPending.current = false;
      if (transcribedText.length < autoCheckedUpTo.current) autoCheckedUpTo.current = 0;
      const newText = transcribedText.slice(autoCheckedUpTo.current);
      autoCheckedUpTo.current = transcribedText.length;
      const question = findLastQuestion(newText);
      if (!question) return;
      setAutoStatus(`Auto-answering: “${question}”`);
      submit(transcribedText, { question, recent: recentCaptions(transcribedText) });

    }, AUTO_ANSWER_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [transcribedText, autoAnswer, flag, submit]);

  // Text view follows new live captions, except while the user is editing it.
  useEffect(() => {
    const el = transcriptRef.current;
    if (el && document.activeElement !== el) el.scrollTop = el.scrollHeight;
  }, [transcribedText, showChatView]);

  // Follow growing answers until the reader scrolls back to an earlier question.
  useLayoutEffect(() => {
    const pane = answerScrollRef.current;
    const content = pane?.firstElementChild;
    if (!pane || !content) return;
    const follow = () => {
      if (followAnswers.current && pane.clientHeight) pane.scrollTop = pane.scrollHeight;
    };
    const observer = new ResizeObserver(follow);
    observer.observe(content);
    observer.observe(pane);
    follow();
    return () => observer.disconnect();
  }, [session.id]);

  function clearAnswerView() {
    followAnswers.current = true;
    onSessionChange({ answerViewStart: session.answers.length });
    restore(undefined, transcribedText);
  }

  function exportRecord() {
    // Include the current stream if Save is pressed before the answer is committed.
    const answers = [...session.answers];
    if (answerId && completion.trim() && !completion.trimStart().startsWith("\u26a0")) {
      const index = answers.findIndex(answer => answer.id === answerId);
      const current: SessionAnswer = {
        id: answerId, createdAt: new Date().toISOString(), question: extractedQuestion,
        mode: flag === FLAGS.COPILOT ? "copilot" : "summarizer", starred: false,
        text: completion,
      };
      if (index < 0) answers.push(current);
      else answers[index] = { ...answers[index], text: completion };
    }
    downloadInterviewText({ ...session, transcript: transcribedText, messages: finalCaptions, answers });
  }

  return (
    <div>
      <div className="space-y-6">
        {/* Header: the session's name (editable) */}
        <div className="px-2 pt-2">
          <div className="flex items-center justify-between gap-4">
            <input
              aria-label="Session name"
              value={session.title}
              onChange={e => onSessionChange({ title: e.target.value.slice(0, 80) })}
              className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 text-xl font-bold text-gray-800 font-poppins hover:border-gray-200 focus:border-blue-400 focus:outline-none"
            />
            <Button type="button" variant="outline" size="sm" onClick={exportRecord}>Save as TXT</Button>
            {error && (
              <div className="bg-red-100 px-3 py-2">
                <p className="text-red-700 text-sm font-medium">⚠️ {error.message}</p>
              </div>
            )}
          </div>
          {missingKeys.length > 0 && (
            <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              <span>{onOpenSettings ? "Set up in Settings" : "Ask the admin to configure"}: {missingKeys.join(" and ")}.</span>
              {onOpenSettings && <button type="button" onClick={onOpenSettings} className="rounded bg-amber-600 px-3 py-1 text-xs font-medium text-white hover:bg-amber-700">
                Open Settings
              </button>}
            </div>
          )}
        </div>

        {/* Main Content */}
        <div className="px-2">
          <form
            ref={formRef}
            onSubmit={event => {
              event.preventDefault();
              submit(transcribedText, { recent: recentCaptions(transcribedText) });
            }}
            aria-label="Interview controls"
            className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl border border-gray-200 bg-white p-2 shadow-sm"
          >
            <div ref={setControlsHost} />
            <div role="group" aria-label="Answer mode" className="flex items-center gap-1 border-l border-gray-200 pl-2">
              {([["Summarizer", FLAGS.SUMMERIZER], ["AI Mode", FLAGS.COPILOT]] as const).map(([label, mode]) => (
                <button key={mode} type="button" aria-pressed={flag === mode} onClick={() => setFlag(mode)}
                  className="rounded-lg px-2.5 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 aria-pressed:bg-indigo-50 aria-pressed:text-indigo-700">
                  {label}
                </button>
              ))}
            </div>
            <button type="button" aria-label="Auto answer" aria-pressed={autoAnswer}
              disabled={flag !== FLAGS.COPILOT} onClick={() => toggleAutoAnswer(!autoAnswer)}
              className="flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-gray-700 aria-pressed:bg-indigo-50 disabled:opacity-50">
              <span aria-hidden className={`flex h-4 w-7 items-center rounded-full px-0.5 ${autoAnswer ? "justify-end bg-indigo-600" : "bg-gray-300"}`}><span className="h-3 w-3 rounded-full bg-white" /></span>
              Auto answer
            </button>
            <FloatingAnswer onBody={setFloatingBody} hasAnswer={!!completion} loading={isLoading} active={active} />
            <button type="submit" disabled={isLoading} title="Process (Ctrl+Enter)"
              className="ml-auto flex min-h-[52px] min-w-[148px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 px-5 text-base font-semibold text-white shadow-md hover:brightness-110 disabled:opacity-60 max-[900px]:w-full">
              <Sparkles aria-hidden className="h-4 w-4" />{isLoading ? "Generating..." : "Process"}<ArrowRight aria-hidden className="h-4 w-4" />
            </button>
          </form>

          {/* Four areas, each resizable: the answer beside the live captions, above the audio
              controls beside the knowledge base. Drag a handle to resize; double-click resets. */}
          <div ref={workAreaRef} className="min-h-[520px] pb-2" style={{ height: workAreaHeight }}>
            <Split
              direction="vertical"
              id="interview-rows"
              secondCollapsed={toolsCollapsed}
              onToggleSecond={() => setToolsCollapsed(previous => !previous)}
              label="Resize the top and bottom areas"
              defaultSize={68}
              minSize={20}
              className="h-full"
              first={
                <Split
                  direction="horizontal"
                  id="answer-captions"
                  label="Resize the answer and the captions"
                  defaultSize={60}
                  minSize={20}
                  className="h-full"
                  first={
            <div className="h-full pr-1">
            <div className="flex h-full flex-col border border-gray-200 rounded-lg bg-white shadow-sm scroll-mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b bg-gray-50 rounded-t-lg">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="flex items-center gap-2 text-base font-semibold text-gray-800"><MessageSquareText aria-hidden className="h-4 w-4 text-blue-600" />What to say</h3>
                  {isLoading && (
                    <span role="status" className="text-xs text-indigo-600">
                      {completion ? "Streaming answer..." : "Preparing answer..."}
                    </span>
                  )}
                  {autoAnswer && flag === FLAGS.COPILOT && autoStatus && (
                    <span role="status" className="flex items-center gap-1 text-xs text-green-700"><Headphones aria-hidden className="h-3.5 w-3.5" />{autoStatus}</span>
                  )}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {completion && canExtend && (
                      <button
                        type="button"
                        onClick={() => goAhead(completion)}
                        title="Extend this answer with more detail (Ctrl + G)"
                        className="flex items-center gap-1 rounded-md bg-green-600 px-3 py-1 text-xs font-medium text-white hover:bg-green-700"
                      >
                        <Plus aria-hidden className="h-3.5 w-3.5" strokeWidth={2.5} />Go ahead
                      </button>
                    )}
                    {completion && <CopyButton text={completion} />}
                    {(completion || previousAnswers.length > 0) && (
                      <Button type="button" variant="toolbar" size="compact" disabled={isLoading} onClick={clearAnswerView}
                        title="Clear the pane and keep the interview record">
                        <Eraser aria-hidden size={16} />Clear answers
                      </Button>
                    )}
                    {completion && !isLoading && answerId && !completion.startsWith("⚠") && (
                      <Button
                        type="button"
                        aria-pressed={starred}
                        variant="toolbar"
                        size="compact"
                        className={starred ? "text-amber-600 hover:text-amber-700" : "hover:text-amber-600"}
                        onClick={() => onToggleStar(answerId)}
                        title="Every answer is saved in this session. Star the important ones."
                      >
                        <Star aria-hidden className="h-4 w-4" fill={starred ? "currentColor" : "none"} />{starred ? "Starred" : "Star"}
                      </Button>
                    )}
                </div>
              </div>
              <div ref={answerScrollRef} role="region" aria-label="Answer history" onScroll={event => {
                const pane = event.currentTarget;
                followAnswers.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 24;
              }} className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] px-4 py-3">
              <div>
              {previousAnswers.map(answer => (
                <article key={answer.id} className="mb-4 space-y-2 border-b pb-4">
                  <h4 className="text-sm font-medium text-blue-900">{answer.question || (answer.mode === "summarizer" ? "Summary" : "Answer")}</h4>
                  <div className="space-y-3 leading-relaxed text-gray-800">
                    <ReactMarkdown components={markdownComponents}>{answer.text}</ReactMarkdown>
                  </div>
                </article>
              ))}
              {extractedQuestion && (
                <p className="px-4 pt-3 text-sm text-blue-900">
                  <Target aria-hidden className="mr-1 inline h-3.5 w-3.5 align-[-2px]" /><span className="font-semibold">Responding to:</span> <span className="italic">&ldquo;{extractedQuestion}&rdquo;</span>
                </p>
              )}

                <div data-testid="answer">
                {completion ? (
                  <div className="text-gray-800 leading-relaxed space-y-3">
                    <TranslatedAnswer answer={completion} streaming={isLoading} mirror={loadedSessionId.current === session.id ? floatingBody : null} />
                  </div>
                ) : (
                  <p className="text-sm text-gray-400 py-6 text-center">
                    {isLoading
                      ? "Reading your documents..."
                      : autoAnswer && flag === FLAGS.COPILOT
                        ? "Answers will appear here automatically when the interviewer asks a question."
                        : "Press Process (Ctrl + Enter) to answer based on the conversation, or turn on Auto answer."}
                  </p>
                )}
                </div>
              {/* Citations with Enhanced Context Information */}
              {citations && citations.length > 0 && (
                <details className="mt-3 group">
                  <summary className="cursor-pointer select-none text-sm font-medium text-yellow-800 hover:text-yellow-900">
                    <BookOpen aria-hidden className="mr-1 inline h-4 w-4 align-[-3px]" />Sources ({citations.length}) <span className="text-xs font-normal text-yellow-600 group-open:hidden">– click to show</span>
                  </summary>
                <div className="mt-2 p-4 bg-gradient-to-r from-yellow-50 to-amber-50 border border-yellow-200 rounded-lg shadow-sm">
                  <div className="flex items-center gap-3 mb-4">
                    <div className="p-2 bg-yellow-100 rounded-full">
                      <BookOpen aria-hidden className="h-5 w-5 text-yellow-700" />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-yellow-800">Sources & Citations</h4>
                      <p className="text-xs text-yellow-600">Found {citations.length} relevant source{citations.length > 1 ? 's' : ''}</p>
                    </div>
                  </div>
                  
                  <div className="space-y-4">
                    {citations.map((citation, index) => (
                      <div key={index} className="bg-white p-4 rounded-lg border border-yellow-100 shadow-sm">
                        <div className="flex items-start gap-3">
                          <div className="bg-yellow-100 text-yellow-800 text-xs font-bold rounded-full w-6 h-6 flex items-center justify-center flex-shrink-0">
                            {index + 1}
                          </div>
                          <div className="flex-1 min-w-0">
                            {/* Source Header */}
                            <div className="flex items-center gap-2 mb-2 flex-wrap">
                              <div className="flex items-center gap-2">
                                {citation.sourceType !== 'web' ? (
                                  <span className="inline-flex items-center px-2 py-1 bg-blue-100 text-blue-800 text-xs font-medium rounded-full">
                                    <FileText aria-hidden className="mr-1 h-3 w-3" />{citation.sourceType === 'pdf' ? 'PDF' : 'Document'}
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-2 py-1 bg-green-100 text-green-800 text-xs font-medium rounded-full">
                                    <Globe aria-hidden className="mr-1 h-3 w-3" />Web
                                  </span>
                                )}
                                
                                <span className="font-medium text-gray-800 text-sm truncate">
                                  {citation.filename || citation.source}
                                </span>
                              </div>
                              
                              {/* Page Information for PDFs */}
                              {citation.sourceType === 'pdf' && citation.pageRange && (
                                <span className="inline-flex items-center px-2 py-1 bg-purple-100 text-purple-800 text-xs font-medium rounded-full">
                                  <BookOpen aria-hidden className="mr-1 h-3 w-3" />{citation.pageRange}
                                </span>
                              )}
                              
                              {/* Relevance Score */}
                              <span className="inline-flex items-center px-2 py-1 bg-gray-100 text-gray-700 text-xs font-medium rounded-full">
                                {Math.round(citation.score * 100)}% relevant
                              </span>
                            </div>
                            
                            {/* Content Preview */}
                            <div className="mb-3">
                              <p className="text-sm text-gray-700 leading-relaxed">
                                {citation.contextSnippet || citation.content.substring(0, 200)}
                                {(citation.content.length > 200 && !citation.contextSnippet) ? "..." : ""}
                              </p>
                            </div>
                            
                            {/* Action Buttons */}
                            <div className="flex items-center gap-2 flex-wrap">
                              {citation.url && citation.sourceType === 'web' && (
                                <a 
                                  href={citation.url} 
                                  target="_blank" 
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 px-3 py-1 bg-blue-50 text-blue-700 hover:bg-blue-100 text-xs font-medium rounded-md border border-blue-200 transition-colors"
                                >
                                  <ExternalLink aria-hidden className="h-3 w-3" />View Source
                                </a>
                              )}
                              
                              {citation.sourceType === 'pdf' && citation.filename && citation.page && (
                                <button
                                  onClick={() => openPDFModal(citation.filename, citation.page, citation)}
                                  className="inline-flex items-center gap-1 px-3 py-1 bg-purple-50 text-purple-700 hover:bg-purple-100 text-xs font-medium rounded-md border border-purple-200 transition-colors"
                                >
                                  <BookOpen aria-hidden className="h-3 w-3" />Open Page {citation.page}
                                </button>
                              )}
                              
                              {/* Show additional pages if it's a range */}
                              {citation.sourceType === 'pdf' && citation.startPage && citation.endPage && citation.startPage !== citation.endPage && (
                                <span className="text-xs text-gray-500">
                                  Content spans {citation.endPage - citation.startPage + 1} page{citation.endPage - citation.startPage > 0 ? 's' : ''}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                  
                  {/* Summary Footer */}
                  <div className="mt-4 pt-3 border-t border-yellow-200">
                    <div className="text-xs text-yellow-700 flex items-center gap-4">
                      <span>
                        <FileText aria-hidden className="mr-1 inline h-3 w-3" />Document Sources: {citations.filter(c => c.sourceType !== 'web').length}
                      </span>
                      <span>
                        <Globe aria-hidden className="mr-1 inline h-3 w-3" />Web Sources: {citations.filter(c => c.sourceType === 'web').length}
                      </span>
                      <span>
                        <BarChart3 aria-hidden className="mr-1 inline h-3 w-3" />Avg. Relevance: {Math.round(citations.reduce((sum, c) => sum + c.score, 0) / citations.length * 100)}%
                      </span>
                    </div>
                  </div>
                </div>
                </details>
              )}
              </div>
              </div>
            </div>
            </div>
                  }
                  second={
            <div className="flex h-full min-w-0 flex-col gap-1.5 pl-1">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <Label htmlFor="transcription" className="text-green-800">
                Transcription
              </Label>
              <div className="flex max-w-full flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-xs h-7"
                  onClick={() => setShowChatView(!showChatView)}
                >
                  {showChatView ? <><LayoutList aria-hidden className="mr-1 h-3.5 w-3.5" />Text View</> : <><MessagesSquare aria-hidden className="mr-1 h-3.5 w-3.5" />Chat View</>}
                </Button>
                <CopyButton label="Copy all" text={showChatView ? chatText : transcribedText} />
                <Button
                  type="button"
                  variant="toolbar"
                  size="compact"
                  title="Clear transcription"
                  onClick={clearTranscript}
                >
                  <Eraser aria-hidden size={16} />Clear
                </Button>
              </div>
            </div>
            
            {showChatView ? (
              <div className="min-h-0 flex-1 overflow-hidden border rounded-md">
                <ChatTranscription 
                  messages={chatMessages}
                  interim={interimCaption}
                  className="h-full"
                />
              </div>
            ) : (
              <>
                <Textarea
                  ref={transcriptRef}
                  id="transcription"
                  className="min-h-0 flex-1 mt-2 resize-none"
                  placeholder="Your transcribed text will appear here. Use the buttons below to mark who is speaking."
                  value={transcribedText}
                  onChange={event => setTranscribedText(event.target.value)}
                />
                <div className="flex flex-wrap gap-1.5 mt-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="max-w-full whitespace-normal text-xs min-h-7 h-auto py-1 bg-blue-50 hover:bg-blue-100 text-blue-700"
                    onClick={() => addSpeakerLabel("INTERVIEWER")}
                  >
                    Mark as Interviewer
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="max-w-full whitespace-normal text-xs min-h-7 h-auto py-1 bg-green-50 hover:bg-green-100 text-green-700"
                    onClick={() => addSpeakerLabel("ME")}
                  >
                    Mark as Me
                  </Button>
                </div>
              </>
            )}
            </div>
                  }
                />
              }
              second={
                <Split
                  direction="horizontal"
                  id="audio-knowledge"
                  label="Resize the audio controls and the knowledge base"
                  defaultSize={50}
                  minSize={20}
                  className="h-full pt-1"
                  first={
            <div className="h-full min-w-0 overflow-y-auto pr-2">
              <RecorderTranscriber
                controlsHost={controlsHost}
                addTextinTranscription={addTextinTranscription}
                onOpenSettings={onOpenSettings}
                onInterim={setLiveWords}
              />
            </div>
                  }
                  second={
            <div className="h-full min-w-0 overflow-y-auto pl-2">
            <PDFManager
              key={session.id}
              notes={bg}
              onNotesChange={setBg}
              namespace={session.namespace}
              documents={session.documents}
              onDocumentsChange={documents => onSessionChange({ documents })}
              knowledge={session.knowledge}
              onKnowledgeChange={knowledge => onSessionChange({ knowledge })}
              onOpenSettings={onOpenSettings}
            />
            </div>
                  }
                />
              }
            />
          </div>
        </div>

        {/* PDF Modal */}
        <PDFModal
          isOpen={pdfModal.isOpen}
          onClose={closePDFModal}
          filename={pdfModal.filename}
          page={pdfModal.page}
          citation={pdfModal.citation}
        />
      </div>
    </div>
  );
}
