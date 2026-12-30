// Text helpers for the answer route (kept here so they can be unit-tested).

// Conversation budget per request. Long interviews keep their opening (role, company,
// introductions) and their most recent part; the middle is elided.
export const MAX_CONVERSATION_CHARS = Number(process.env.CONVERSATION_MAX_CHARS) || 97_892;
const CONVERSATION_HEAD_CHARS = 1000;

export function fitConversation(text: string, max = MAX_CONVERSATION_CHARS) {
  if (text.length <= max) return text;
  const head = Math.min(CONVERSATION_HEAD_CHARS, Math.floor(max / 4));
  return `${text.slice(0, head)}\n[… middle of the conversation omitted …]\n${text.slice(-(max - head))}`;
}

// Earlier answers of the session sent with each request, so a new answer stays
// consistent with what the candidate already said. The newest answer (which follow-ups
// usually refer to) is sent nearly whole; older ones as short digests, so many more fit.
export const MAX_EARLIER_ANSWERS_CHARS = Number(process.env.EARLIER_ANSWERS_MAX_CHARS) || 48_948;
const MAX_EARLIER_ANSWERS = 10;
const NEWEST_ANSWER_CHARS = 700;
const QUESTION_CHARS = 150;
const DIGEST_OPENING_CHARS = 180;
const DIGEST_TERMS = 12;

export interface EarlierAnswer {
  question?: string;
  text: string;
}

// Words that start a sentence but are no names.
const COMMON_CAPITALIZED = new Set(['The', 'More', 'Most', 'Some', 'Many', 'Each', 'Every', 'Both', 'After', 'Before', 'Because', 'Since', 'While', 'During', 'Once', 'Now', 'Here', 'Next', 'Later', 'Today', 'Currently', 'Recently', 'Lastly', 'However', 'Additionally', 'Instead', 'Specifically', 'Using', 'By', 'From', 'Of', 'Not', 'Just', 'Even', 'They', 'He', 'She', 'You', 'Your', 'Its', 'Their', 'Like', 'Over', 'A', 'An', 'And', 'But', 'So', 'In', 'On', 'At', 'For', 'With', 'That', 'This', 'It', 'We', 'My', 'Our', 'Then', 'First', 'Second', 'Finally', 'Also', 'When', 'What', 'How', 'If', 'As', 'To', 'Yes', 'No', 'One', 'Overall', 'There']);

/**
 * A short digest of an answer: its opening sentence, then the names and numbers it used
 * (projects, companies, tools, results), which is what keeps later answers consistent.
 */
export function answerDigest(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const opening = clean.match(/^[^.!?]*[.!?]/)?.[0] ?? clean;
  const shortOpening = opening.length > DIGEST_OPENING_CHARS ? `${opening.slice(0, DIGEST_OPENING_CHARS)} …` : opening;
  const rest = clean.slice(opening.length);
  const terms: string[] = [];
  const seen = new Set<string>();
  // Names (capitalized words and runs of them, acronyms, tools like Node.js) and numbers with units.
  for (const match of Array.from(rest.matchAll(/\b[A-Z][\w.+#-]*[\w+#](?:\s+[A-Z][\w.+#-]*[\w+#])*|\b\d[\d.,]*(?:\s?(?:%|percent|ms|k|K|M|million|users|requests|hours|days|weeks|months|years)\b|%|x\b)?/g))) {
    // A run starting a sentence ("Then Kafka") loses its common first word.
    const words = match[0].trim().split(/\s+/);
    while (words.length && COMMON_CAPITALIZED.has(words[0])) words.shift();
    const term = words.join(' ');
    if (!term || seen.has(term.toLowerCase()) || shortOpening.includes(term)) continue;
    seen.add(term.toLowerCase());
    terms.push(term);
    if (terms.length >= DIGEST_TERMS) break;
  }
  return terms.length ? `${shortOpening} (also mentioned: ${terms.join(', ')})` : shortOpening;
}

/**
 * Formats the session's earlier answers for the prompt, oldest first, within `max`
 * characters: the newest answer nearly whole, older ones as digests, newest kept first.
 * Returns undefined when there are none.
 */
export function formatEarlierAnswers(raw: unknown, max = MAX_EARLIER_ANSWERS_CHARS): string | undefined {
  if (!Array.isArray(raw) || max <= 0) return undefined;
  const items = raw
    .slice(-MAX_EARLIER_ANSWERS)
    .filter((item): item is EarlierAnswer => !!item && typeof item.text === 'string' && !!item.text.trim())
    .map(item => ({
      question: typeof item.question === 'string' ? item.question.replace(/\s+/g, ' ').trim().slice(0, QUESTION_CHARS) : '',
      text: item.text.trim(),
    }));
  const fullHistory = items.map(({ question, text }, i) =>
    `[Earlier answer ${i + 1}]\n${question ? `Asked: "${question}"\n` : ''}Answered: ${text}`).join('\n\n');
  if (fullHistory && fullHistory.length <= max) return fullHistory;
  const blocks: string[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const { question, text } = items[i];
    const newest = i === items.length - 1;
    const answer = newest
      ? (text.length > NEWEST_ANSWER_CHARS ? `${text.slice(0, NEWEST_ANSWER_CHARS)} …` : text)
      : `(digest) ${answerDigest(text)}`;
    const block = `${question ? `Asked: "${question}"\n` : ''}Answered: ${answer}`;
    if (used + block.length > max) {
      // Always keep at least the newest answer, shortened to fit.
      if (!blocks.length) blocks.push(`${block.slice(0, max)} …`);
      break;
    }
    blocks.push(block);
    used += block.length;
  }
  if (!blocks.length) return undefined;
  return blocks.reverse().map((block, i) => `[Earlier answer ${i + 1}]\n${block}`).join('\n\n');
}

/** A trimmed string of at most `max` characters (its end is kept), or undefined when empty or not a string. */
export function optionalText(value: unknown, max: number) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(-max) : undefined;
}

// Compares words ignoring case and punctuation (letters incl. accented/non-Latin, digits).
const wordKey = (word: string) => word.toLowerCase().replace(/[^a-z0-9À-￿]/g, '');

/** Wait only while the streamed words could still be a repeat of the opener. */
export function couldRepeatOpening(text: string, opener: string) {
  const expected = opener.trim().split(/\s+/).map(wordKey);
  const complete = text.trimStart().split(/\s+/).slice(0, -1);
  return complete.length < expected.length && complete.every((word, i) => wordKey(word) === expected[i]);
}

/** Removes the first `count` words of `text` if they match `words`; keeps the rest's formatting. */
function stripLeadingWords(text: string, words: string[]): string | null {
  const matches = Array.from(text.matchAll(/\S+/g)).slice(0, words.length);
  if (matches.length < words.length || matches.some((m, i) => wordKey(m[0]) !== wordKey(words[i]))) return null;
  const last = matches[matches.length - 1];
  return text.slice(last.index! + last[0].length).replace(/^\s+/, '');
}

/**
 * Safety net for the two-stage answer: if the main model starts by repeating the opener
 * (or its first sentence), drop that repeat so the candidate does not read it twice.
 */
export function dropRepeatedOpening(text: string, opener: string): string {
  const openerWords = opener.split(/\s+/).filter(Boolean);
  const firstSentence = opener.match(/^[^.!?]*[.!?]/)?.[0] ?? '';
  const firstWords = firstSentence.split(/\s+/).filter(Boolean);
  return stripLeadingWords(text, openerWords)
    ?? (firstWords.length ? stripLeadingWords(text, firstWords) : null)
    ?? text;
}
