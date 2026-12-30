import type { FitLine, StudyFact, StudyStory } from "./studyFacts";
// A session's knowledge: what the model studied from the session's documents and prompt.
// Produced by /api/knowledge/study, saved with the session, and sent with every answer.

const configuredPromptLimit = Number(process.env.NEXT_PUBLIC_CANDIDATE_PROMPT_MAX_CHARS);
export const MAX_PROMPT_CHARS = Number.isSafeInteger(configuredPromptLimit) && configuredPromptLimit > 0
  ? configuredPromptLimit : 73_420;

export interface StudiedDocument {
  filename: string;
  // Sections the document is stored as (search index).
  chunks: number;
  // Characters of text in the document, and how many of them the study read.
  chars: number;
  usedChars: number;
  // Parts the document was read in (each part gets its own notes), and where its text came from.
  parts?: number;
  source?: "computer" | "search index";
  // What the study found the document to be (resume, job_description, project_notes, ...).
  type?: string;
}

export interface SessionKnowledge {
  profile: string;
  model: string;
  // The model that took notes on the parts of long documents (absent when read in one request).
  notesModel?: string;
  studiedAt: string;
  readMs: number;
  studyMs: number;
  documents: StudiedDocument[];
  promptChars: number;
  // What was studied (documents and prompt); a different value means the study is out of date.
  signature: string;
  // Facts checked against the documents, ready stories and fit with the role (studies since v4).
  facts?: StudyFact[];
  stories?: StudyStory[];
  fit?: FitLine[];
  factCheck?: { kept: number; dropped: number; unchecked: number; removed?: number };
  // Facts the candidate removed (their normalized text); left out of every later study too.
  removedFacts?: string[];
}

// Version of how the profile is written; changing it makes every session study again
// when the richer section notes and profile become available.
const STUDY_VERSION = "v4";

/** Identifies the material a study covered: the documents (with sizes), the prompt and the facts removed. */
export function materialSignature(documents: { filename: string; chunks: number }[], prompt: string, removedFacts: string[] = []) {
  const docs = documents.map(d => `${d.filename}:${d.chunks}`).sort().join("|");
  const removed = removedFacts.length ? `#removed:${[...removedFacts].sort().join("|")}` : "";
  return `${STUDY_VERSION}#${docs}#${prompt.trim()}${removed}`;
}

// At most this many removed facts are kept and sent with a study.
export const MAX_REMOVED_FACTS = 500;
