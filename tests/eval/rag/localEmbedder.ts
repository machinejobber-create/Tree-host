// A deterministic stand-in for Pinecone's embedding model, so the evaluation runs offline:
// hashed word and word-pair counts in 768 dimensions. It matches words, not meaning, so its
// scores are a lower bound: it shows what chunking, cleanup and ranking changes do, while
// the real model (RAG_EVAL_PINECONE_KEY) shows the end result.

const DIMENSIONS = 768;
const STOPWORDS = new Set("a an and are as at be but by can did do does for from had has have how i in is it its me my of on or so that the this to was we what when where which who why will with you your yours".split(" "));

function stem(word: string) {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s")) return word.slice(0, -1);
  return word;
}

function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function localTokens(text: string) {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9+#.-]*/g) ?? [])
    .map(word => word.replace(/[.-]+$/, ""))
    .filter(word => word && !STOPWORDS.has(word))
    .map(stem);
}

export function localEmbed(texts: string[]): number[][] {
  return texts.map(text => {
    const vector = new Array<number>(DIMENSIONS).fill(0);
    const words = localTokens(text);
    const features = [...words, ...words.slice(1).map((word, i) => `${words[i]} ${word}`)];
    const counts = new Map<string, number>();
    for (const feature of features) counts.set(feature, (counts.get(feature) ?? 0) + 1);
    for (const [feature, count] of Array.from(counts)) {
      const h = hash(feature);
      vector[h % DIMENSIONS] += (h & 0x80000000 ? -1 : 1) * (1 + Math.log(count));
    }
    return vector;
  });
}
