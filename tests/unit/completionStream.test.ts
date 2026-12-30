import { describe, expect, it } from "vitest";
import { createCompletionStreamParser } from "@/lib/completionStream";

function parse(chunks: string[]) {
  let text = "";
  let sources: unknown = null;
  const parser = createCompletionStreamParser(t => { text += t; }, data => { sources = data; });
  chunks.forEach(chunk => parser.push(chunk));
  parser.finish();
  return { text, sources };
}

describe("completion stream parser", () => {
  it("passes plain text through", () => {
    expect(parse(["Hello ", "world"]).text).toBe("Hello world");
  });

  it("separates the citations block from the answer", () => {
    const result = parse(["Answer text\n\n---SOURCES---\n", '{"type":"citations","citations":[]}']);
    expect(result.text).toBe("Answer text\n\n");
    expect(result.sources).toEqual({ type: "citations", citations: [] });
  });

  it("handles a marker split across network chunks", () => {
    const result = parse(["Answer---SOU", "RCES---", '{"type":"citations","extractedQuestion":"Q"}']);
    expect(result.text).toBe("Answer");
    expect(result.sources).toMatchObject({ extractedQuestion: "Q" });
  });

  it("does not hold back text that only looks like the start of the marker at the end", () => {
    expect(parse(["Range 1---", "2 items"]).text).toBe("Range 1---2 items");
  });
});
