// Keyword side of search: BM25 over the session's passages, and correction of misheard words
// in caption queries against the documents' own vocabulary. Pure functions, no I/O.

const STOPWORDS = new Set(("a about after all also an and any are as at be been but by can could did do does doing for from had has have " +
  "he her here hers him his how i if in into is it its just me more most my no not of on one or our out over she so some such " +
  "than that the their them then there these they this those through to too up us very was we were what when where which while " +
  "who whom why will with would you your yours yourself tell walk talk describe explain give say said okay ok yeah um uh like " +
  "really kind sort bit thing things lot get got make made go went").split(" "));

function stem(word: string) {
  if (word.length > 6 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 5 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 5 && /(ss|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** Lowercase content words (stop words removed, light stemming). */
export function keywordTokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9+#]*(?:[.-][a-z0-9+#]+)*/g) ?? [])
    .filter(word => !STOPWORDS.has(word))
    .map(stem);
}

export interface KeywordIndex {
  docs: Map<string, number>[];
  lengths: number[];
  avgLength: number;
  df: Map<string, number>;
  // Every word of the documents (lowercase, unstemmed), for correcting misheard query words.
  vocabulary: Set<string>;
}

export function buildKeywordIndex(texts: string[]): KeywordIndex {
  const docs = texts.map(text => {
    const counts = new Map<string, number>();
    for (const token of keywordTokens(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
    return counts;
  });
  const lengths = docs.map(d => Array.from(d.values()).reduce((a, b) => a + b, 0));
  const df = new Map<string, number>();
  for (const d of docs) for (const token of Array.from(d.keys())) df.set(token, (df.get(token) ?? 0) + 1);
  const vocabulary = new Set<string>();
  for (const text of texts) for (const word of text.toLowerCase().match(/[a-z][a-z0-9+#-]{3,}/g) ?? []) vocabulary.add(word);
  return { docs, lengths, avgLength: lengths.reduce((a, b) => a + b, 0) / (lengths.length || 1) || 1, df, vocabulary };
}

const K1 = 1.2;
const B = 0.75;

/** BM25 score of each passage for the query. */
export function keywordScores(index: KeywordIndex, query: string): number[] {
  const terms = Array.from(new Set(keywordTokens(query)));
  const n = index.docs.length;
  return index.docs.map((doc, i) => {
    let score = 0;
    for (const term of terms) {
      const tf = doc.get(term);
      if (!tf) continue;
      const df = index.df.get(term) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      score += idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * index.lengths[i] / index.avgLength));
    }
    return score;
  });
}

function editDistance(a: string, b: string, max: number) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, current[j]);
    }
    if (best > max) return max + 1;
    previous = current;
  }
  return previous[b.length];
}

// Letters speech recognition commonly swaps for one another.
const SOUNDS = (word: string) => word.replace(/ph/g, "f").replace(/c(?=[aou])|ck|q/g, "k").replace(/c/g, "s").replace(/z/g, "s").replace(/(.)\1+/g, "$1");

function closest(heard: string, vocabulary: Set<string>): string | null {
  if (heard.length < 5 || vocabulary.has(heard)) return null;
  const max = Math.max(1, Math.floor(heard.length / 4));
  let best: string | null = null;
  let bestDistance = max + 1;
  for (const word of Array.from(vocabulary)) {
    const distance = Math.min(editDistance(heard, word, max), editDistance(SOUNDS(heard), SOUNDS(word), max));
    if (distance < bestDistance) {
      best = word;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Words of the documents that the caption probably meant: "cube ernetes" -> "kubernetes",
 * Checks single
 * words and two words heard as one. Returns the query with the corrections added at the end
 * (the original words stay, in case the correction is wrong).
 */
export function correctQuery(query: string, vocabulary: Set<string>): string {
  const words: string[] = query.toLowerCase().match(/[a-z][a-z0-9+#-]*/g) ?? [];
  const found = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    if (STOPWORDS.has(words[i])) continue;
    const pair = i + 1 < words.length && !STOPWORDS.has(words[i + 1]) && !vocabulary.has(words[i]) && !vocabulary.has(words[i + 1])
      ? closest(words[i] + words[i + 1], vocabulary) : null;
    const single = pair ? null : closest(words[i], vocabulary);
    const fix = pair ?? single;
    if (fix && !words.includes(fix)) found.add(fix);
  }
  return found.size ? `${query} ${Array.from(found).join(" ")}` : query;
}
