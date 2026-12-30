/** A period at a chunk boundary can still be part of a decimal or abbreviation. */
export function openingSentence(text: string, finished = false): string {
  const value = text.trimStart();
  for (const match of Array.from(value.matchAll(/[.!?。！？]+["'”’)]*(?=\s|$)|[。！？]/g))) {
    const end = match.index! + match[0].length;
    const sentence = value.slice(0, end);
    if (match[0] === ".") {
      if (/\b(?:[A-Za-z]|(?:[A-Za-z]\.)+[A-Za-z]|Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|e\.g|i\.e)\.$/i.test(sentence)) continue;
      if (end === value.length && /\d\.$/.test(sentence) && !finished) continue;
    }
    return sentence;
  }
  return finished && /[.!?。！？]["'”’)]*\s*$/.test(value) ? value.trimEnd() : "";
}
