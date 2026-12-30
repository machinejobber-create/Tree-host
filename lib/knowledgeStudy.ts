import { answerBudget } from "./answerBudget";
import { fitsTokens } from "./tokenBudget";
import { groqClient, GROQ_MODEL } from './groq';
import { groqUsageOf, type GroqUsage } from './usageReport';
import { backupModel } from './models';
import { listDocuments, readDocuments } from './documentStore';
import { readDocumentTexts, readStudyNotes, saveDocumentText, writeStudyNotes } from './localStore';
import { buildCombineNotesPrompt, buildFactsPrompt, buildNotesPrompt, buildStoriesPrompt, buildStudyPrompt, type FactSource, type PromptMessages, type StudyMaterial } from './prompts';
import { checkFacts, checkStoriesAndFit, factNotes, fitAndStoriesSections, JOB_KINDS, normalizeText, numberFacts, type DocumentType, type ExtractedFacts, type FitLine, type StudyFact, type StudyStory } from './studyFacts';
import type { DocScope } from './requestKeys';
import { MAX_PROMPT_CHARS, type StudiedDocument } from './knowledge';

// The study step, server side: reads ALL of a session's documents and the prompt and writes
// the knowledge profile.
//
// Small material is studied in one request. Larger material is studied in parts: the model
// takes notes on every part of every document, the notes are combined (in rounds if they
// are long), and the profile is written from the notes, so nothing is left unread.
// The study waits and retries when it reaches a provider rate limit.

// One part of a document (roughly 7,500 English tokens). Material up to this size is studied in one request.
export const STUDY_PART_CHARS = Number(process.env.STUDY_PART_CHARS) || 30_000;
// The most notes the final step reads at once; longer notes are combined first.
const COMBINE_INPUT_CHARS = Number(process.env.STUDY_COMBINE_CHARS) || 96_000;
// Word budget for the profile supplied with each interview answer.
export const PROFILE_WORDS = Math.min(8000, Math.max(300, Number(process.env.KNOWLEDGE_PROFILE_WORDS) || 8000));
const REASONING_EFFORT = process.env.GROQ_REASONING_EFFORT || 'medium';
// Notes depend on this version of the note prompt; change it to retake every note.
const NOTES_VERSION = 'notes-v2';
// Facts depend on this version of the fact prompt and checks; change it to read every part again.
const FACTS_VERSION = 'facts-v1';
// Room for one part's facts as JSON (and the model's reasoning), and for stories and fit lines.
const FACT_TOKENS = 8000;
const STORY_TOKENS = 6000;

/** The model's reply could not be read as facts. */
class UnreadableReply extends Error {}
// How long one study may keep waiting for the rate limit in total.
const MAX_WAIT_MS = 10 * 60_000;

export type StudyEvent =
  | { type: 'progress'; step: string; done: number; total: number }
  | { type: 'waiting'; seconds: number };

export interface StudyResult {
  profile: string;
  model: string;
  notesModel?: string;
  readMs: number;
  studyMs: number;
  documents: StudiedDocument[];
  promptChars: number;
  // Every Groq request the study made (notes already taken are reused and cost nothing).
  usage: GroqUsage[];
  // The checked facts, the ready stories and the fit with the target role (lib/studyFacts.ts).
  facts: StudyFact[];
  stories: StudyStory[];
  fit: FitLine[];
  // Facts kept, facts discarded because the document does not support them, and documents
  // read without checks (the model's facts could not be read).
  factCheck: { kept: number; dropped: number; unchecked: number; removed: number };
}

export class StudyError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

interface DocumentToStudy {
  filename: string;
  chunks: number;
  text: string;
  source: 'computer' | 'search index';
}

/**
 * The full text of each of the session's documents. The search index (Pinecone) says which
 * documents the session has; their text comes from the copy saved on this computer at
 * upload, or (for documents uploaded before that, or when online) is rebuilt from the index,
 * and then saved on this computer for next time.
 */
export async function loadStudyDocuments(scope: DocScope | null, saveOnComputer: boolean): Promise<DocumentToStudy[]> {
  if (!scope) return [];
  const listed = await listDocuments(scope);
  if (!listed.length) return [];
  const saved = saveOnComputer ? await readDocumentTexts(scope.namespace).catch(() => []) : [];
  const onComputer = new Map(saved.map(d => [d.filename, d]));
  const usable = (filename: string, chunks: number) => {
    const copy = onComputer.get(filename);
    return copy && copy.chunks === chunks && copy.text.trim() ? copy : null;
  };
  const fromIndex = listed.some(d => !usable(d.filename, d.chunks))
    ? new Map((await readDocuments(scope)).map(d => [d.filename, d]))
    : new Map();
  const documents: DocumentToStudy[] = [];
  for (const { filename, chunks } of listed) {
    const copy = usable(filename, chunks);
    if (copy) {
      documents.push({ filename, chunks, text: copy.text, source: 'computer' });
      continue;
    }
    const rebuilt = fromIndex.get(filename);
    if (!rebuilt?.text.trim()) continue;
    documents.push({ filename, chunks, text: rebuilt.text, source: 'search index' });
    if (saveOnComputer) await saveDocumentText(scope.namespace, { filename, chunks, text: rebuilt.text }).catch(() => {});
  }
  return documents;
}

/** Splits text into nearly equal parts of at most `size` characters, at paragraph or sentence ends where possible. */
export function splitIntoParts(text: string, size = STUDY_PART_CHARS): string[] {
  const clean = text.trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const count = Math.ceil(clean.length / size);
  const target = Math.ceil(clean.length / count);
  const parts: string[] = [];
  let start = 0;
  while (start < clean.length) {
    if (clean.length - start <= size) {
      parts.push(clean.slice(start).trim());
      break;
    }
    const window = clean.slice(start + Math.floor(target * 0.75), start + target);
    const breaks = ['\n\n', '\n', '. ', ' '].map(mark => window.lastIndexOf(mark));
    const at = breaks.find(index => index >= 0);
    const end = at === undefined ? start + target : start + Math.floor(target * 0.75) + at + 1;
    parts.push(clean.slice(start, end).trim());
    start = end;
  }
  return parts.filter(Boolean);
}

// Notes already taken, by the exact text they were taken from (also kept on this computer).
const shared = globalThis as typeof globalThis & { __studyNotes?: Map<string, string> };
const notesInMemory = (shared.__studyNotes ??= new Map());
const MAX_NOTES_IN_MEMORY = 2000;

const status = (error: unknown) => (error as { status?: number })?.status;

function retryAfterSeconds(error: unknown): number | null {
  const headers = (error as { headers?: unknown })?.headers;
  const raw = headers instanceof Headers
    ? headers.get('retry-after')
    : (headers as Record<string, string> | undefined)?.['retry-after'];
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

interface StudyOptions {
  groqKey: string;
  // The model chosen in Settings → Answer model (default: GROQ_MODEL); the other one is the
  // backup when it is over Groq's per-minute limit.
  model?: string;
  prompt: string;
  documents: DocumentToStudy[];
  // Keep notes on this computer (the app runs locally).
  saveOnComputer: boolean;
  onEvent?: (event: StudyEvent) => void;
  signal?: AbortSignal;
  // Facts the candidate removed (their text, any case or punctuation): left out of the study.
  exclude?: string[];
  // Replaceable in tests.
  sleep?: (ms: number) => Promise<void>;
  readMs?: number;
}

export async function studyMaterial(options: StudyOptions): Promise<StudyResult> {
  const { groqKey, documents, saveOnComputer, onEvent, signal } = options;
  const prompt = options.prompt.trim();
  if (prompt.length > MAX_PROMPT_CHARS) throw new StudyError(`Candidate prompt exceeds ${MAX_PROMPT_CHARS} characters.`, 413);
  if (!fitsTokens(prompt, answerBudget.candidate)) throw new StudyError(`Candidate prompt exceeds ${answerBudget.candidate} tokens.`, 413);
  if (!documents.length && !prompt) throw new StudyError('Nothing to study yet: upload a document or apply a prompt.', 400);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const groq = groqClient(groqKey);
  const chosen = options.model ?? GROQ_MODEL;
  const models = [chosen, backupModel(chosen)];
  const started = Date.now();
  let waitedMs = 0;
  const usage: GroqUsage[] = [];

  /** One model request; on the rate limit tries the other model, then waits and tries again. */
  async function complete(messages: PromptMessages, models: string[], maxTokens: number): Promise<{ text: string; model: string }> {
    const candidates = Array.from(new Set(models.filter(Boolean)));
    for (;;) {
      let wait: number | null = null;
      for (const model of candidates) {
        if (signal?.aborted) throw new StudyError('The study was stopped.', 499);
        try {
          const completion = await groq.chat.completions.create({
            model,
            messages: [
              { role: 'system', content: messages.system },
              { role: 'user', content: messages.user },
            ],
            temperature: 0.1,
            max_tokens: maxTokens,
            ...(/gpt-oss/.test(model) ? { reasoning_effort: REASONING_EFFORT as 'default' } : {}),
          }, { maxRetries: 0, signal });
          const used = groqUsageOf(model, 'study', completion.usage);
          if (used) usage.push(used);
          const text = completion.choices[0]?.message?.content?.trim() ?? '';
          if (!text) throw new StudyError('The model returned an empty study. Try again.', 502);
          return { text, model };
        } catch (error) {
          const code = status(error);
          if (code === 401) throw new StudyError('Groq rejected your API key. Check it in Settings.', 401);
          if (code !== 429 && code !== 413) throw error;
          const seconds = retryAfterSeconds(error) ?? 10;
          wait = wait === null ? seconds : Math.min(wait, seconds);
        }
      }
      // Every model is over its per-minute limit: wait for the limit to reset.
      const ms = Math.min(Math.max(wait ?? 10, 2), 60) * 1000;
      if (waitedMs + ms > MAX_WAIT_MS) {
        throw new StudyError('Groq rate limit: the study waited too long. Click Study again later; notes already taken are kept.', 429);
      }
      onEvent?.({ type: 'waiting', seconds: Math.round(ms / 1000) });
      waitedMs += ms;
      await sleep(ms);
    }
  }

  async function cachedNotes(key: string, take: () => Promise<{ text: string; model: string }>) {
    const known = notesInMemory.get(key) ?? (saveOnComputer ? await readStudyNotes(key).catch(() => null) : null);
    if (known) return { text: known, model: null };
    const fresh = await take();
    if (notesInMemory.size >= MAX_NOTES_IN_MEMORY) notesInMemory.delete(notesInMemory.keys().next().value!);
    notesInMemory.set(key, fresh.text);
    if (saveOnComputer) await writeStudyNotes(key, fresh.text).catch(() => {});
    return fresh;
  }

  const studied: StudiedDocument[] = documents.map(d => ({
    filename: d.filename,
    chunks: d.chunks,
    chars: d.text.length,
    usedChars: d.text.length,
    parts: 1,
    source: d.source,
  }));
  const profileTokenBudget = Math.round(PROFILE_WORDS * 2.2);

  // 1. Facts from every part of every document, checked against the text (lib/studyFacts.ts).
  //    Small documents share a request; a long one is read in parts.
  const plan = documents.map(d => ({ document: d, parts: splitIntoParts(d.text) }));
  plan.forEach((p, i) => { studied[i].parts = p.parts.length; });
  const pieces: FactSource[] = plan.flatMap(({ document, parts }) =>
    parts.map((text, i) => ({ filename: document.filename, part: i + 1, parts: parts.length, text })));
  const batches: FactSource[][] = [];
  let batchChars = 0;
  for (const piece of pieces) {
    const sameFile = batches[batches.length - 1]?.some(p => p.filename === piece.filename);
    if (!batches.length || sameFile || batchChars + piece.text.length > STUDY_PART_CHARS) {
      batches.push([]);
      batchChars = 0;
    }
    batches[batches.length - 1].push(piece);
    batchChars += piece.text.length;
  }

  let total = batches.length + 2;
  let done = 0;
  const notesModels = new Set<string>();
  const types: Record<string, DocumentType> = {};
  const factBatches: Omit<StudyFact, 'id'>[][] = [];
  // Parts whose facts could not be read as JSON: their plain notes are used, unchecked.
  const uncheckedNotes = new Map<string, string[]>();
  let dropped = 0;

  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    const names = Array.from(new Set(batch.map(p => p.filename)));
    const label = batch.length === 1 && batch[0].parts > 1 ? `${batch[0].filename}, part ${batch[0].part} of ${batch[0].parts}` : names.join(', ');
    onEvent?.({ type: 'progress', step: `Reading facts: ${label}`, done, total });
    const sources = new Map(batch.map(p => [p.filename, p.text]));
    const key = `${FACTS_VERSION}\n${batch.map(p => `${p.filename}\n${p.part}/${p.parts}\n${p.text}`).join('\n\n')}`;
    let checked: ExtractedFacts | null = null;
    try {
      const result = await cachedNotes(key, async () => {
        const reply = await complete(buildFactsPrompt(batch), models, FACT_TOKENS);
        const facts = checkFacts(reply.text, sources);
        if (!facts) throw new UnreadableReply();
        return { text: JSON.stringify(facts), model: reply.model };
      });
      if (result.model) notesModels.add(result.model);
      checked = JSON.parse(result.text) as ExtractedFacts;
    } catch (error) {
      if (!(error instanceof UnreadableReply)) throw error;
    }
    if (checked) {
      Object.assign(types, checked.types);
      factBatches.push(checked.facts);
      dropped += checked.dropped;
    } else {
      // The model did not return readable facts: take plain notes for these parts instead.
      for (const piece of batch) {
        const notes = await cachedNotes(`${NOTES_VERSION}\n${piece.filename}\n${piece.part}/${piece.parts}\n${piece.text}`, () =>
          complete(buildNotesPrompt(piece.filename, piece.part, piece.parts, piece.text), models, 4400));
        if (notes.model) notesModels.add(notes.model);
        uncheckedNotes.set(piece.filename, [...(uncheckedNotes.get(piece.filename) ?? []), notes.text]);
      }
    }
    done++;
  }
  // Facts the candidate removed stay out of the profile, stories and fit.
  const excluded = new Set((options.exclude ?? []).map(normalizeText).filter(Boolean));
  const allFacts = numberFacts(factBatches);
  const facts = numberFacts([allFacts.filter(f => !excluded.has(normalizeText(f.text)))]);
  const removed = allFacts.length - facts.length;

  // 2. The notes the profile is written from: each document's checked facts.
  let notes = plan.map(({ document, parts }) => ({
    label: document.filename,
    text: [factNotes(facts.filter(f => f.file === document.filename)), ...(uncheckedNotes.get(document.filename) ?? [])].filter(Boolean).join('\n\n'),
    parts: parts.length,
    type: types[document.filename],
  }));

  // Combine notes until they fit in the final request (very large material only).
  let combined: { label: string; text: string }[] = notes;
  for (let round = 1; combined.reduce((sum, n) => sum + n.text.length + n.label.length, 0) > COMBINE_INPUT_CHARS && round <= 4; round++) {
    const groups: { label: string; text: string }[][] = [];
    let size = 0;
    for (const note of combined) {
      const length = note.text.length + note.label.length;
      if (!groups.length || size + length > COMBINE_INPUT_CHARS) {
        groups.push([]);
        size = 0;
      }
      groups[groups.length - 1].push(note);
      size += length;
    }
    if (groups.length === combined.length) {
      groups.length = 0;
      for (let i = 0; i < combined.length; i += 2) groups.push(combined.slice(i, i + 2));
    }
    total += groups.length;
    const next: { label: string; text: string }[] = [];
    for (let g = 0; g < groups.length; g++) {
      onEvent?.({ type: 'progress', step: `Combining notes (round ${round}, ${g + 1} of ${groups.length})`, done, total });
      const group = groups[g];
      const maxWords = Math.max(300, Math.floor(PROFILE_WORDS / groups.length) * 2);
      const key = `${NOTES_VERSION}\ncombine\n${maxWords}\n${group.map(n => `${n.label}\n${n.text}`).join('\n\n')}`;
      const result = await cachedNotes(key, () => complete(buildCombineNotesPrompt(group, Math.min(maxWords, PROFILE_WORDS)), models, Math.round(PROFILE_WORDS * 1.8)));
      if (result.model) notesModels.add(result.model);
      const first = group[0].label;
      const last = group[group.length - 1].label;
      next.push({ label: group.length === 1 ? first : `${first} to ${last}`, text: result.text });
      done++;
    }
    combined = next;
  }

  // 3. The knowledge profile, written from the notes.
  onEvent?.({ type: 'progress', step: 'Writing the knowledge profile', done, total });
  const typeLabel = (type?: DocumentType) => (type ? ` (${type.replace(/_/g, ' ')})` : '');
  const material: StudyMaterial[] = combined === notes
    ? notes.map(n => ({ filename: `${n.label}${typeLabel(n.type)}`, notesFromParts: n.parts, text: n.text || '- Nothing relevant.' }))
    : [{ filename: documents.map(d => d.filename).join(', '), notesFromParts: pieces.length, text: combined.map(n => `[${n.label}]\n${n.text}`).join('\n\n') }];
  const { text: profileText, model } = documents.length || prompt
    ? await complete(buildStudyPrompt(prompt, material, { maxWords: PROFILE_WORDS }), models, profileTokenBudget)
    : { text: '', model: chosen };
  done++;

  // 4. Ready stories and the fit with the target role, from the checked facts.
  let stories: StudyStory[] = [];
  let fit: FitLine[] = [];
  const candidateFacts = facts.filter(f => !JOB_KINDS.includes(f.kind));
  const requirements = facts.filter(f => f.kind === 'requirement');
  if (candidateFacts.length) {
    onEvent?.({ type: 'progress', step: 'Preparing stories and the fit with the role', done, total });
    const line = (f: StudyFact) => `${f.id} [${f.kind}${f.about ? `, ${f.about}` : ''}] ${f.text}`;
    try {
      const reply = await complete(buildStoriesPrompt(candidateFacts.map(line).join('\n'), requirements.map(line).join('\n'), prompt), models, STORY_TOKENS);
      const checkedStories = checkStoriesAndFit(reply.text, facts);
      stories = checkedStories.stories;
      fit = checkedStories.fit;
      dropped += checkedStories.dropped;
    } catch (error) {
      // Stories are an extra: the profile is still useful without them. A stopped study stops.
      if (error instanceof StudyError && error.status !== 502) throw error;
      console.warn('[study] stories skipped:', error instanceof Error ? error.message : error);
    }
  }
  done = total;
  onEvent?.({ type: 'progress', step: 'Done', done, total });

  const extra = fitAndStoriesSections(fit, stories);
  return {
    profile: extra ? `${profileText.trim()}\n\n${extra}` : profileText,
    model,
    notesModel: notesModels.size ? Array.from(notesModels).join(', ') : undefined,
    readMs: options.readMs ?? 0,
    studyMs: Date.now() - started,
    documents: studied.map(d => ({ ...d, type: types[d.filename] })),
    promptChars: prompt.length,
    usage,
    facts,
    stories,
    fit,
    factCheck: { kept: facts.length, dropped, unchecked: uncheckedNotes.size, removed },
  };
}
