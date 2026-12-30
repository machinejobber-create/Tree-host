import { createHash } from "node:crypto";
import { recordAccountReport } from "@/lib/accountUsage";
import { groqClient, GROQ_MODEL } from "@/lib/groq";
import { backupModel, isAnswerModel } from "@/lib/models";
import type Groq from "groq-sdk";
import { InvalidRequestError, readKeys, redact } from "@/lib/requestKeys";
import { MAX_PROMPT_CHARS } from "@/lib/knowledge";
import { FLAGS } from "@/lib/types";
import {
  buildDocumentPrompt, buildNoContextPrompt, buildOpenerPrompt, buildSummarizerPrompt, buildWebPrompt, withFirstSentence,
  type PromptMessages, type Turn,
} from "@/lib/prompts";
import { MAX_CONTEXT_CHARS, recentTurn, type RAGResponse } from "@/lib/agents/ragOrchestrator";
import { includeOriginalDocuments, limitSourceContext } from "@/lib/documentContext";
import { loadedDocumentChunks } from "@/lib/documentStore";
import { cachedRetrieval } from "@/lib/retrievalCache";
import { estimateTokens, firstSentenceModelFor, limitsFor, reserveTokens, tokensLeft } from "@/lib/rateBudget";
import { groqUsageOf, streamUsageOf, type UsageReport } from "@/lib/usageReport";
import { findLastQuestion, stripTimestamps, textBefore } from "@/lib/questionDetection";
import { couldRepeatOpening, dropRepeatedOpening, fitConversation, formatEarlierAnswers, optionalText } from "@/lib/answerText";

import { answerBudget } from "@/lib/answerBudget";
import { fitsTokens, fitTokens, tokenCount } from "@/lib/tokenBudget";
import { openingSentence } from "@/lib/openingSentence";

interface OpeningProgress {
  text: string;
  onText?: (text: string) => void;
}
const pendingOpeners = new Map<string, { at: number; sentence: Promise<string>; progress: OpeningProgress }>();

export const runtime = "nodejs";

// Let the desktop server load the route during startup without a provider request.
export function HEAD() {
  return new Response(null, { status: 204 });
}

const SEARCH_WINDOW_CHARS = 2000;

// The knowledge profile is at most 8,000 words (KNOWLEDGE_PROFILE_WORDS); this cap only guards against misuse.
const MAX_KNOWLEDGE_CHARS = 72_000;
// Preserve the initial example and the latest extension if a long chain outgrows the budget.
const MAX_PREVIOUS_ANSWER_CHARS = 48_948;
const MAX_OUTPUT_TOKENS = Number(process.env.GROQ_MAX_TOKENS) || 8192;
const openerSetting = process.env.GROQ_OPENER_MODEL;
const FIRST_SENTENCE_ON = openerSetting !== '';
const OPENER_MODEL = isAnswerModel(openerSetting) ? openerSetting : 'openai/gpt-oss-120b';
// The first sentence needs only the latest exchange (the knowledge profile gives the rest).
const OPENER_CONVERSATION_CHARS = 800;
const OPENER_MAX_TOKENS = 400;
// About how many tokens the document passages or web results add to the rest of the answer
// (RAG_MAX_CONTEXT_CHARS), for the per-minute budget check.
const RETRIEVED_TOKENS = Math.ceil(MAX_CONTEXT_CHARS / 4);
// Leave part of the one-second target for transport and rendering.
const OUTLINE_WAIT_MS = Math.min(1000, Math.max(0, Number(process.env.OUTLINE_WAIT_MS ?? 350) || 0));
const REASONING_EFFORT = process.env.GROQ_REASONING_EFFORT || 'medium';

const RATE_LIMIT_MESSAGE = 'Groq rate limit reached (free tier: 8,000 tokens per minute per model). Wait a few seconds and press Process again.';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

function statusOf(error: unknown) {
  return (error as { status?: number })?.status;
}

interface StreamUsage {
  prompt: number;
  // Prompt tokens Groq reused from its cache (prompt caching); null when not reported.
  cached: number | null;
}

/**
 * Token usage from a stream chunk (Groq sends it in the final chunk), else null. The
 * installed SDK's types predate prompt caching, so the cached count is read defensively.
 */
function usageOf(chunk: unknown): StreamUsage | null {
  const c = chunk as { x_groq?: { usage?: unknown }; usage?: unknown };
  const usage = (c?.x_groq?.usage ?? c?.usage) as {
    prompt_tokens?: number; cached_tokens?: number; prompt_tokens_details?: { cached_tokens?: number };
  } | undefined;
  if (typeof usage?.prompt_tokens !== 'number') return null;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens;
  return { prompt: usage.prompt_tokens, cached: typeof cached === 'number' ? cached : null };
}

/** "3,412 prompt tokens, 2,890 reused (85%)" for the log. */
function describeUsage(usage: StreamUsage | null) {
  if (!usage) return 'usage not reported';
  const reused = usage.cached === null
    ? 'reuse not reported'
    : `${usage.cached.toLocaleString('en-US')} reused (${usage.prompt ? Math.round((usage.cached / usage.prompt) * 100) : 0}%)`;
  return `${usage.prompt.toLocaleString('en-US')} prompt tokens, ${reused}`;
}

function startStream(groq: Groq, messages: PromptMessages, model: string, maxTokens: number, signal: AbortSignal, effort = REASONING_EFFORT) {
  return groq.chat.completions.create({
    model,
    messages: [
      { role: 'system', content: messages.system },
      { role: 'user', content: messages.user },
    ],
    temperature: 0.3,
    max_tokens: maxTokens,
    stream: true,
    // The installed SDK's types predate gpt-oss reasoning levels; the API accepts them.
    ...(/gpt-oss/.test(model) ? { reasoning_effort: effort as 'default' } : {}),
  // No silent retries: a rate-limit retry waits up to a minute, which is useless mid-interview.
  }, { signal, maxRetries: 0 });
}

/**
 * Starts a stream on the chosen model, switching to the other model when the chosen one is
 * over its per-minute quota (each model has its own).
 */
async function startWithBackup(groq: Groq, messages: PromptMessages, model: string, maxTokens: number, signal: AbortSignal, effort = REASONING_EFFORT) {
  try {
    return { model, stream: await startStream(groq, messages, model, maxTokens, signal, effort) };
  } catch (error) {
    // 429 = per-minute quota used up; 413 = this request alone exceeds what is left of it.
    const status = statusOf(error);
    const backup = backupModel(model);
    if ((status !== 429 && status !== 413) || backup === model) throw error;
    return { model: backup, stream: await startStream(groq, messages, backup, maxTokens, signal, effort) };
  }
}

export async function POST(req: Request) {
  const started = Date.now();
  const { bg, flag, prompt: transcript, question: detectedQuestion, recent: recentWindow, previousAnswer: rawPrevious, earlierAnswers: rawEarlier, knowledge: rawKnowledge, prefetch, prepareOpening, stream: incremental } = await req.json();
  if (typeof transcript !== 'string' || !transcript.trim()) {
    return Response.json({ error: 'Enter a question first.' }, { status: 400 });
  }
  if (flag !== FLAGS.COPILOT && flag !== FLAGS.SUMMERIZER) {
    return Response.json({ error: 'Invalid answer mode.' }, { status: 400 });
  }
  // Keys come from the customer's Settings with each request; .env keys are not used.
  let keys;
  try {
    keys = readKeys(req);
  } catch (error) {
    if (error instanceof InvalidRequestError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
  if (!keys.groq) {
    return Response.json({ error: 'Add your Groq API key in Settings to get answers.' }, { status: 401 });
  }
  const groq = groqClient(keys.groq);
  const groqKey = keys.groq;
  // The model chosen in Settings → Answer model (the server default when none is sent). The
  // rest of the answer always uses it; the first sentence may use the other model.
  const answerModel = keys.model ?? GROQ_MODEL;
  const sources = { docs: keys.docs, tavily: keys.tavily, rerank: keys.rerank };
  const recordRetrieval = (usage: NonNullable<RAGResponse["usage"]>) =>
    recordAccountReport(req, { pinecone: keys.docs?.apiKey, tavily: keys.tavily }, usage);
  // What this answer used, sent at the end of the stream for the Usage page.
  const report: UsageReport = { groq: [] };
  const background = typeof bg === "string" ? bg.trim() : undefined;
  if (background && background.length > MAX_PROMPT_CHARS) {
    return Response.json({ error: `Candidate prompt exceeds ${MAX_PROMPT_CHARS} characters.` }, { status: 413 });
  }
  if (background && !fitsTokens(background, answerBudget.candidate)) {
    return Response.json({ error: `Candidate prompt exceeds ${answerBudget.candidate} tokens.` }, { status: 413 });
  }
  const copilot = flag === FLAGS.COPILOT;
  // Caption timestamps (" [10:42:13 AM]") mean nothing to the model; dropping them fits
  // more of the conversation in the same space.
  const spoken = stripTimestamps(transcript);

  // The interviewer's recent turn (client's 30-second caption window, else the transcript end).
  const recentText = stripTimestamps(typeof recentWindow === "string" ? recentWindow : "") || recentTurn(transcript);
  const searchWindow = recentText.slice(-SEARCH_WINDOW_CHARS);
  const requestedQuestion = typeof detectedQuestion === "string" ? detectedQuestion.trim() : findLastQuestion(searchWindow);
  const question = requestedQuestion ? fitTokens(requestedQuestion, answerBudget.conversation) : null;
  // Count precisely only when the UTF-8 byte upper bound would displace context.
  const recentBytes = Buffer.byteLength(recentText);
  const questionBytes = Buffer.byteLength(question ?? "");
  const questionCost = recentBytes + questionBytes < answerBudget.conversation ? questionBytes : tokenCount(question ?? "");
  const recent = fitTokens(recentText, answerBudget.conversation - questionCost, "end");
  // The conversation is sent without the recent turn at its end (the prompt shows that turn
  // separately), so the same words are not sent twice.
  const beforeRecent = textBefore(spoken, recent);

  // Prefetch: start the document search for this window now (while the interviewer is
  // still talking) and return at once; the answer request finds it in the cache.
  const prepare = prefetch === true && prepareOpening === true && copilot && !!question && FIRST_SENTENCE_ON;
  if (prefetch === true && !prepare) {
    if (copilot) cachedRetrieval(transcript, searchWindow, sources, recordRetrieval).catch(() => {});
    return new Response(null, { status: 204 });
  }

  const transcriptContext = fitConversation(beforeRecent ?? spoken);
  const fitsWithoutCounting = Buffer.byteLength(transcriptContext) + recentBytes + questionBytes <= answerBudget.conversation;
  const conversation = fitsWithoutCounting ? transcriptContext : fitTokens(transcriptContext,
    answerBudget.conversation - tokenCount(recent) - tokenCount(question ?? ""), "end");

  // Set by "Go ahead": extend this answer instead of writing a new one.
  const previousAnswer = typeof rawPrevious === "string" && rawPrevious.trim()
    ? fitTokens(fitConversation(rawPrevious.trim(), MAX_PREVIOUS_ANSWER_CHARS), answerBudget.previous, "end") : undefined;
  // The session's earlier answers: keeps this answer consistent with what was already said.
  const earlierAnswers = fitTokens(formatEarlierAnswers(rawEarlier) ?? "", answerBudget.history, "end");
  // The session's knowledge profile (studied from all its documents and the prompt).
  const knowledge = fitTokens(optionalText(rawKnowledge, MAX_KNOWLEDGE_CHARS) ?? "", answerBudget.profile);
  const turn: Turn = { conversation, conversationEndsBeforeRecent: beforeRecent !== null, recent, question, previousAnswer, earlierAnswers, knowledge };
  // Shown above the answer: the recent turn it responds to (its last part when long).
  const focus = recent.length > 240 ? `…${recent.slice(-240).replace(/^\S*\s/, '')}` : recent;

  // Snapshot before reserving this answer's own tokens.
  const documentRequestWindow = Math.min(131_072, tokensLeft(groqKey, answerModel)?.left ?? 131_072);

  // Document search starts now; the outline and the main answer start as soon as possible.
  const retrieval: Promise<RAGResponse> | null = copilot
    ? cachedRetrieval(transcript, searchWindow, sources, recordRetrieval)
    : null;
  retrieval?.catch(() => {});

  // The first sentence: a one-sentence outline, written in parallel with the document search
  // and shown as soon as it is ready. The rest of the answer continues from it.
  const outlineAbort = new AbortController();
  const stopOutline = () => outlineAbort.abort();
  req.signal.addEventListener('abort', stopOutline);
  let publishOpening!: (sentence: string) => void;
  const openingReady = new Promise<string>(resolve => { publishOpening = resolve; });
  const openerMessages = buildOpenerPrompt(background, { ...turn, conversation: fitConversation(beforeRecent ?? spoken, OPENER_CONVERSATION_CHARS) });
  const openerKey = createHash("sha256").update(JSON.stringify([groqKey, req.headers.get("x-session-namespace"),
    sources.docs?.id, answerModel, question, openerMessages])).digest("hex");
  for (const [key, entry] of Array.from(pendingOpeners)) {
    if (started - entry.at > 15_000) pendingOpeners.delete(key);
  }
  const prepared = copilot && !previousAnswer ? pendingOpeners.get(openerKey) : undefined;
  if (prepare && prepared) {
    req.signal.removeEventListener("abort", stopOutline);
    return new Response(null, { status: 204 });
  }
  if (prepared) pendingOpeners.delete(openerKey);
  const progress: OpeningProgress = prepared?.progress ?? { text: "" };
  // A precise biographical answer needs primary evidence. The main stream already uses
  // prefetched passages and can start as soon as they arrive.
  const needsEvidence = /\b(your|you|my)\b/i.test(recent)
    && /\b(exact|how many|how much|what year|which year|percent(?:age)?|salary|graduat\w*)\b/i.test(recent);
  const directAnswer = !prepare && !prepared && !sources.docs && !sources.tavily;
  const outline: Promise<string> = copilot && FIRST_SENTENCE_ON && !previousAnswer && !needsEvidence && !directAnswer
    ? prepared?.sentence ?? (async () => {
      const messages = openerMessages;
      // The rest of the answer needs the answer model's minute: when it has no room for both
      // requests, the first sentence is written by the other model.
      const firstNeeds = estimateTokens(messages.system + messages.user) + OPENER_MAX_TOKENS;
      const restPrompt = buildNoContextPrompt(background, turn);
      const restNeeds = estimateTokens(restPrompt.system + restPrompt.user) + RETRIEVED_TOKENS + MAX_OUTPUT_TOKENS;
      const otherModel = backupModel(OPENER_MODEL);
      const chosen = firstSentenceModelFor(
        OPENER_MODEL, otherModel,
        tokensLeft(groqKey, OPENER_MODEL)?.left ?? null, tokensLeft(groqKey, otherModel)?.left ?? null,
        firstNeeds, OPENER_MODEL === answerModel ? restNeeds : 0,
      );
      reserveTokens(groqKey, chosen, firstNeeds);
      if (!prepare) reserveTokens(groqKey, answerModel, restNeeds);
      if (chosen !== answerModel) console.log(`[completion] first sentence on ${chosen}: ${answerModel} is kept for the rest of the answer`);
      // Still over the limit (another answer used it meanwhile): the other model takes over.
      const { model, stream } = await startWithBackup(groq, messages, chosen, OPENER_MAX_TOKENS, outlineAbort.signal, 'low');
      let text = '';
      let usage: StreamUsage | null = null;
      let raw: unknown = null;
      for await (const chunk of stream) {
        text += chunk.choices[0]?.delta?.content ?? '';
        const sentence = openingSentence(text, chunk.choices[0]?.finish_reason === "stop");
        // Complete words can be displayed immediately. Never publish a partial word
        // or a second sentence from an opener that ignored its length instruction.
        const prefix = sentence || text.trimStart().replace(/\S+$/, "").trimEnd();
        if (prefix.length > progress.text.length && prefix.startsWith(progress.text)) {
          progress.text = prefix;
          progress.onText?.(prefix);
        }
        if (sentence) publishOpening(sentence);
        usage = usageOf(chunk) ?? usage;
        raw = streamUsageOf(chunk) ?? raw;
      }
      const used = groqUsageOf(model, 'first', raw);
      if (used) report.groq.push(used);
      console.log(`[completion] first sentence (${model}): ${describeUsage(usage)}`);
      return openingSentence(text, true);
    })().catch(error => {
      // The answer still comes; the outline is only a head start.
      if (!outlineAbort.signal.aborted) console.warn('Outline skipped:', error instanceof Error ? redact(error.message, groqKey) : error);
      return '';
    })
    : Promise.resolve('');

  if (prepare) {
    if (pendingOpeners.size >= 64) pendingOpeners.delete(pendingOpeners.keys().next().value!);
    pendingOpeners.set(openerKey, { at: started, sentence: Promise.race([openingReady, outline]), progress });
    try {
      await outline;
      await recordAccountReport(req, { groq: groqKey }, report);
      return Response.json({ usage: report });
    } finally {
      req.signal.removeEventListener("abort", stopOutline);
    }
  }

  const encoder = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      const write = (text: string) => controller.enqueue(encoder.encode(text));

      // The main answer is collected as it arrives, so it can be shown alone (when it is
      // done quickly) or after the outline (when it takes longer).
      const main = { text: '', done: false, error: null as unknown, model: '', firstAt: 0, startedAt: 0, retrievedAt: 0, usage: null as StreamUsage | null, raw: null as unknown };
      let changed = deferred();
      const notify = () => { const current = changed; changed = deferred(); current.resolve(); };
      // The first sentence the answer continues from: decided once, by whichever comes first:
      // the sentence arriving, or the answer giving up waiting for it ('' = none).
      let plan: string | null = null;
      let displayed = "";
      let firstShownAt = 0;
      if (incremental === true) {
        progress.onText = text => {
          if (plan !== null || req.signal.aborted || !text.startsWith(displayed)) return;
          const delta = text.slice(displayed.length);
          if (delta) {
            write(delta);
            displayed = text;
            firstShownAt ||= Date.now();
          }
        };
        progress.onText(progress.text);
      }
      const planDecided = deferred();
      const decidePlan = (text: string) => {
        if (plan !== null) return;
        plan = text || displayed;
        progress.onText = undefined;
        planDecided.resolve();
      };
      if (!copilot || !FIRST_SENTENCE_ON || previousAnswer) decidePlan('');
      openingReady.then(decidePlan);
      outline.then(decidePlan);
      let rag: RAGResponse | null = null;
      // The finished answer's usage, and how much of each model's minute is left.
      const finishReport = async (answered = false) => {
        await outline;
        const used = main.model ? groqUsageOf(main.model, copilot ? 'answer' : 'summary', main.raw) : null;
        if (used) report.groq.push(used);
        const limits = limitsFor(groqKey, [answerModel, backupModel(answerModel)]);
        if (Object.keys(limits).length) report.limits = limits;
        await recordAccountReport(req, { groq: groqKey }, report, answered);
      };
      const mainRun = (async () => {
        // A summary covers the whole conversation, recent turn included.
        let messages = buildSummarizerPrompt(fitConversation(spoken), earlierAnswers);
        if (retrieval) {
          rag = await retrieval;
          if (rag.usage) {
            report.embedTokens = rag.usage.embedTokens;
            report.webSearches = rag.usage.webSearches;
          }
        }
        main.retrievedAt = Date.now();
        const wait = prepared ? Math.max(OUTLINE_WAIT_MS, 850) : OUTLINE_WAIT_MS;
        const giveUp = setTimeout(() => {
          if (!displayed) decidePlan('');
        }, Math.max(0, started + wait - Date.now()));
        // Once words are visible, allow the opener to finish. A stalled opener hands
        // the exact displayed fragment to the main model to complete.
        const stalled = setTimeout(() => {
          decidePlan('');
          stopOutline();
        }, Math.max(0, started + 2_000 - Date.now()));
        await planDecided.promise;
        clearTimeout(giveUp);
        clearTimeout(stalled);
        if (rag) {
          const chunks = keys.docs ? loadedDocumentChunks(keys.docs) : [];
          if (chunks.length) {
            const empty = buildDocumentPrompt(background, turn, "");
            rag = includeOriginalDocuments(rag, chunks, plan ? withFirstSentence(empty, plan) : empty, MAX_OUTPUT_TOKENS, documentRequestWindow);
          }
          // Applies to cached retrieval and web results as well as local originals.
          rag = limitSourceContext(rag);
          messages = rag.sourceKind === 'documents'
            ? buildDocumentPrompt(background, turn, rag.context)
            : rag.sourceKind === 'web'
              ? buildWebPrompt(background, turn, rag.context)
              : buildNoContextPrompt(background, turn);
        }
        if (plan) messages = withFirstSentence(messages, plan);
        // Always the answer model, even when the other model wrote the first sentence.
        const { model, stream } = await startWithBackup(groq, messages, answerModel, MAX_OUTPUT_TOKENS, req.signal);
        main.model = model;
        main.startedAt = Date.now();
        for await (const chunk of stream) {
          main.usage = usageOf(chunk) ?? main.usage;
          main.raw = streamUsageOf(chunk) ?? main.raw;
          const text = chunk.choices[0]?.delta?.content;
          if (!text) continue;
          main.firstAt ||= Date.now();
          main.text += text;
          notify();
        }
      })().then(
        () => { main.done = true; notify(); },
        error => { main.error = error; main.done = true; notify(); },
      );

      try {
        // 1. The first sentence, the moment it is decided: shown at once when the rest of the
        // answer continues from it. (Go ahead, summaries, or no sentence in time: none.)
        await Promise.race([planDecided.promise, mainRun]);
        const firstSentence = (plan as string | null) ?? '';
        const shownOutline = firstSentence;
        if (firstSentence) write(`${firstSentence.slice(displayed.length)} `);
        if (!firstSentence) stopOutline();
        if (firstSentence) firstShownAt ||= Date.now();

        // 2. The rest of the answer: what has arrived so far, then the rest as it streams in.
        // After the first sentence, its start is held back briefly so a repeat can be dropped.
        let sent = 0;
        let released = !shownOutline;
        for (;;) {
          const waiting = changed;
          if (!released) {
            if (main.done || !couldRepeatOpening(main.text, shownOutline)) {
              write(shownOutline ? dropRepeatedOpening(main.text, shownOutline).trimStart() : main.text);
              sent = main.text.length;
              released = true;
              continue;
            }
          } else if (sent < main.text.length) {
            firstShownAt ||= Date.now();
            write(main.text.slice(sent));
            sent = main.text.length;
            continue;
          }
          if (main.done) break;
          await waiting.promise;
        }
        if (main.error) throw main.error;

        console.log(`[completion] ${shownOutline ? 'first sentence + rest' : 'answer only'}, first words ${firstShownAt - started} ms, retrieval ready ${main.retrievedAt - started} ms, ${main.model} first token ${main.firstAt ? main.firstAt - main.startedAt : '-'} ms, total ${Date.now() - started} ms, ${describeUsage(main.usage)}`);

        await finishReport(copilot);
        write('\n\n---SOURCES---\n' + JSON.stringify(copilot
          ? { type: 'citations', citations: (rag as RAGResponse | null)?.citations ?? [], extractedQuestion: focus, usage: report }
          : { type: 'usage', usage: report }));
        controller.close();
      } catch (error) {
        stopOutline();
        if (req.signal.aborted) return controller.close();
        console.error('AI response failed:', error instanceof Error ? redact(error.message, groqKey) : 'Unknown error');
        const status = statusOf(error);
        write(`\n\n⚠️ ${status === 413 || status === 429
          ? RATE_LIMIT_MESSAGE
          : status === 401
            ? 'Groq rejected your API key. Check it in Settings.'
            : 'AI service is currently unavailable. Please try again.'}`);
        await finishReport();
        write('\n\n---SOURCES---\n' + JSON.stringify({ type: 'usage', usage: report }));
        controller.close();
      } finally {
        progress.onText = undefined;
        req.signal.removeEventListener('abort', stopOutline);
      }
    },
  });

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
