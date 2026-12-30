import { describe, expect, it } from "vitest";
import { findLastQuestion, startsLikeQuestion, stripTimestamps, textBefore } from "@/lib/questionDetection";

describe("stripTimestamps", () => {
  it("removes live-caption timestamps", () => {
    expect(stripTimestamps(" [10:42:13 AM] Hello there [10:42:15 PM] How are you?")).toBe("Hello there How are you?");
  });
});

describe("findLastQuestion", () => {
  it("finds a question ending with a question mark", () => {
    expect(findLastQuestion("Thanks for coming. What is your biggest strength?")).toBe("Thanks for coming. What is your biggest strength?");
  });

  it("finds an unpunctuated question by its first words, after spoken fillers", () => {
    expect(findLastQuestion("Okay so tell me about your last project.")).toBe("Okay so tell me about your last project.");
  });

  it("returns the newest question and keeps a short lead-in for context", () => {
    const text = "How are you today? Let's talk about your last role. Why did you leave that company?";
    expect(findLastQuestion(text)).toBe("Let's talk about your last role. Why did you leave that company?");
  });

  it("ignores very short fragments", () => {
    expect(findLastQuestion("Why?")).toBeNull();
  });

  it("returns null when the candidate spoke last", () => {
    expect(findLastQuestion("--- INTERVIEWER --- What do you do? --- ME --- I build web apps.")).toBeNull();
  });

  it("returns null when there is no question", () => {
    expect(findLastQuestion("That sounds great. We will be in touch.")).toBeNull();
  });
});

describe("startsLikeQuestion", () => {
  it("detects questions without punctuation", () => {
    expect(startsLikeQuestion("so how would you design a cache")).toBe(true);
    expect(startsLikeQuestion("the weather is nice")).toBe(false);
  });
});

describe("textBefore", () => {
  it("returns the text before a matching ending, ignoring spacing differences", () => {
    expect(textBefore("Hello there.\n--- INTERVIEWER --- Tell me  about\nyour work", "Tell me about your work")).toBe("Hello there.\n--- INTERVIEWER ---");
  });

  it("returns an empty string when the whole text is the ending", () => {
    expect(textBefore("Tell me about it", "Tell me about it")).toBe("");
  });

  it("returns null when the text does not end with it", () => {
    expect(textBefore("Tell me about it. --- ME --- Sure.", "Tell me about it.")).toBeNull();
    expect(textBefore("anything", "")).toBeNull();
  });
});
