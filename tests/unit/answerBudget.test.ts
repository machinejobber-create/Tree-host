import { expect, it } from "vitest";
import { openingSentence } from "@/lib/openingSentence";
import { answerBudget } from "@/lib/answerBudget";
import { fitTokens, tokenCount } from "@/lib/tokenBudget";
import { buildNoContextPrompt, withFirstSentence } from "@/lib/prompts";

it("recognizes a complete streamed sentence before the stop event", () => {
  expect(openingSentence("We use an index.")).toBe("We use an index.");
  expect(openingSentence("I worked in the U.S.")).toBe("");
  expect(openingSentence("It took 2.")).toBe("");
  expect(openingSentence("It took 2.5 seconds. Next")).toBe("It took 2.5 seconds.");
});

it("allocates the available input and fits assistant instructions inside their share", () => {
  expect(Object.values(answerBudget).reduce((a, b) => a + b, 0)).toBe(122368);
  const instructions = withFirstSentence(buildNoContextPrompt("x", { conversation: "", recent: "", question: "?", previousAnswer: "x", knowledge: "x", earlierAnswers: "x" }), "x");
  expect(tokenCount(instructions.system + instructions.user)).toBeLessThan(answerBudget.instructions);
  const text = "12345 delta! ".repeat(6000);
  for (const side of ["start", "end"] as const) {
    expect(tokenCount(fitTokens(text, answerBudget.documents, side))).toBeLessThanOrEqual(answerBudget.documents);
  }
});
