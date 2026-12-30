// Shared by the browser (auto answer) and the server (retrieval query).

const QUESTION_START = /^(what|what's|why|how|when|where|which|who|whom|whose|can|could|would|will|do|does|did|is|are|was|were|have|has|should|tell me|walk me|take me|describe|explain|talk (me )?(about|through)|give me|share|define|compare|name|list|elaborate|go over|help me understand)\b/i;
// Spoken lead-ins before a question: "So, tell me...", "Okay now, how would you...".
const FILLER = /^((so|and|okay|ok|alright|all right|right|well|now|great|cool|then|um|uh|next|perfect|good)\b[,\s]*)+/i;
const SPEAKER_LABEL = /\s*---\s*(INTERVIEWER|ME)\s*---\s*/;
const MIN_QUESTION_WORDS = 4;

/**
 * The speaker label to add before a caption, or "" when none is needed. Captions of the
 * microphone are the candidate ("--- ME ---"); once the transcript has a ME part, the next
 * caption of the computer's sound starts an INTERVIEWER part again. Transcripts with no
 * microphone captions get no labels.
 */
export function speakerLabelFor(transcript: string, speaker: 'me' | 'interviewer'): string {
  const labels = transcript.match(new RegExp(SPEAKER_LABEL.source, 'g'));
  const last = labels?.[labels.length - 1]?.match(SPEAKER_LABEL)?.[1];
  if (speaker === 'me') return last === 'ME' ? '' : '\n\n--- ME ---\n';
  return last === 'ME' ? '\n\n--- INTERVIEWER ---\n' : '';
}

/** Removes live-transcription timestamps such as " [10:42:13 AM]". */
export function stripTimestamps(text: string): string {
  return text.replace(/\s*\[[0-9:.\s]+(?:[AaPp]\.?\s?[Mm]\.?)?\]\s*/g, ' ').trim();
}

/**
 * The text before `tail`, when `text` ends with it (spacing may differ), else null.
 * Used to send the conversation without repeating the interviewer's recent turn.
 */
export function textBefore(text: string, tail: string): string | null {
  const need = tail.replace(/\s+/g, '');
  if (!need) return null;
  let i = text.length;
  let j = need.length;
  while (j > 0 && i > 0) {
    i--;
    if (/\s/.test(text[i])) continue;
    if (text[i] !== need[j - 1]) return null;
    j--;
  }
  return j === 0 ? text.slice(0, i).trimEnd() : null;
}

function isQuestion(sentence: string) {
  const words = sentence.split(/\s+/).filter(Boolean).length;
  if (words < MIN_QUESTION_WORDS) return false;
  return sentence.endsWith('?') || QUESTION_START.test(sentence.replace(FILLER, ''));
}

/** True when an unpunctuated sentence (e.g. from a caption model without punctuation) reads as a question. */
export function startsLikeQuestion(sentence: string) {
  return QUESTION_START.test(sentence.trim().replace(FILLER, ''));
}

/**
 * Returns the last question in `text` (with the sentence before it when that
 * sentence gives context), or null when the text contains no question.
 * Text after a "--- ME ---" label is the candidate speaking, so it is ignored.
 */
export function findLastQuestion(text: string): string | null {
  let segment = stripTimestamps(text);
  const parts = segment.split(SPEAKER_LABEL);
  if (parts.length > 1) {
    // parts = [before, label, text, label, text, ...]
    if (parts[parts.length - 2] === 'ME') return null;
    segment = parts[parts.length - 1];
  }
  const sentences = segment.match(/[^.?!]+[.?!]*/g)?.map(s => s.trim()).filter(Boolean) ?? [];
  for (let i = sentences.length - 1; i >= 0; i--) {
    if (!isQuestion(sentences[i])) continue;
    const previous = sentences[i - 1];
    // Keep a short lead-in such as "Let's talk about your last role." for context.
    return previous && !isQuestion(previous) && previous.split(/\s+/).length <= 20
      ? `${previous} ${sentences[i]}`
      : sentences[i];
  }
  return null;
}
