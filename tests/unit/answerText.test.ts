import { describe, expect, it } from "vitest";
import { answerDigest, dropRepeatedOpening, fitConversation, formatEarlierAnswers, optionalText } from "@/lib/answerText";

describe("fitConversation", () => {
  it("keeps short conversations unchanged", () => {
    expect(fitConversation("short text", 100)).toBe("short text");
  });

  it("keeps the start and the end of long conversations, eliding the middle", () => {
    const text = "A".repeat(500) + "B".repeat(500) + "C".repeat(500);
    const fitted = fitConversation(text, 400);
    expect(fitted.startsWith("A".repeat(100))).toBe(true);
    expect(fitted.endsWith("C".repeat(300))).toBe(true);
    expect(fitted).toContain("middle of the conversation omitted");
    expect(fitted).not.toContain("B");
  });
});

describe("optionalText", () => {
  it("trims and keeps the end of long text", () => {
    expect(optionalText("  hello world  ", 5)).toBe("world");
  });
  it("returns undefined for empty or non-string values", () => {
    expect(optionalText("   ", 10)).toBeUndefined();
    expect(optionalText(42, 10)).toBeUndefined();
    expect(optionalText(undefined, 10)).toBeUndefined();
  });
});

describe("dropRepeatedOpening", () => {
  const opener = "Great question. I'd break this into three parts.";

  it("drops the whole opener when the answer repeats it", () => {
    expect(dropRepeatedOpening("Great question! I'd break this into three parts. First, the data model.", opener))
      .toBe("First, the data model.");
  });

  it("drops only the repeated first sentence", () => {
    expect(dropRepeatedOpening("Great question. Let's start with the data model.", opener))
      .toBe("Let's start with the data model.");
  });

  it("leaves answers that do not repeat the opener unchanged", () => {
    expect(dropRepeatedOpening("First, the data model.", opener)).toBe("First, the data model.");
  });

  it("ignores case and punctuation when comparing", () => {
    expect(dropRepeatedOpening("GREAT QUESTION... next part", "Great question.")).toBe("next part");
  });
});

describe("formatEarlierAnswers", () => {
  const answers = [
    { question: "Tell me about yourself?", text: "I am a data engineer at Contoso." },
    { question: "Why this role?", text: "I want to build ML pipelines." },
    { text: "Thank you." },
  ];

  it("lists earlier answers oldest first with their questions", () => {
    const text = formatEarlierAnswers(answers)!;
    expect(text.indexOf("I am a data engineer")).toBeLessThan(text.indexOf("I want to build"));
    expect(text).toContain('[Earlier answer 1]\nAsked: "Tell me about yourself?"\nAnswered: I am a data engineer at Contoso.');
    expect(text).toContain("[Earlier answer 3]\nAnswered: Thank you.");
  });

  it("keeps the newest answers when over the size limit", () => {
    const text = formatEarlierAnswers(answers, 100)!;
    expect(text).toContain("Thank you.");
    expect(text).toContain("ML pipelines");
    expect(text).not.toContain("Contoso");
  });

  it("always keeps the newest answer, shortened if needed", () => {
    expect(formatEarlierAnswers([{ text: "x".repeat(500) }], 50)).toMatch(/^\[Earlier answer 1\]\nAnswered: x+ …$/);
  });

  it("sends the newest answer whole and older ones as digests, so many more fit", () => {
    const long = (project: string) => `I led the ${project} project. We moved the API from Express to Fastify at Northwind and cut latency by 40% for 2 million users. Then I added caching with Redis. ${"More detail about it. ".repeat(20)}`;
    const many = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"].map(p => ({ question: `Tell me about ${p}?`, text: long(p) }));
    const text = formatEarlierAnswers(many, 2000)!;
    for (const p of ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"]) expect(text).toContain(`I led the ${p} project.`);
    expect(text).toContain("(digest) I led the Alpha project. (also mentioned: API, Express, Fastify, Northwind, 40%, 2 million, Redis)");
    // The newest answer is not a digest.
    expect(text).toContain("Answered: I led the Foxtrot project. We moved the API");
  });

  it("ignores invalid input", () => {
    expect(formatEarlierAnswers(undefined)).toBeUndefined();
    expect(formatEarlierAnswers("text")).toBeUndefined();
    expect(formatEarlierAnswers([{ text: "  " }, null, { question: "q" }])).toBeUndefined();
  });
});

describe("answerDigest", () => {
  it("keeps the opening sentence and the names and numbers used later", () => {
    expect(answerDigest("My strongest project was the booking platform. Then I built it on Node.js and PostgreSQL for 300 users."))
      .toBe("My strongest project was the booking platform. (also mentioned: Node.js, PostgreSQL, 300 users)");
  });

  it("returns just the opening when nothing else is named", () => {
    expect(answerDigest("I enjoy working with people. It keeps me motivated.")).toBe("I enjoy working with people.");
  });
});
