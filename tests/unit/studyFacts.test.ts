import { describe, expect, it } from "vitest";
import {
  checkFacts, checkStoriesAndFit, factNotes, fitAndStoriesSections, normalizeText, numberFacts,
  numbersInSource, parseJsonObject, quoteInSource, type StudyFact,
} from "@/lib/studyFacts";

const RESUME = `Northwind Payments - Senior Backend Engineer (2021 - 2024)
- Led the rewrite of the card settlement service, cutting nightly settlement time from 4 hours to 35 minutes.
- Introduced idempotency keys, which reduced duplicate charges by 98%.
Salary: around 95,000 EUR.`;
const JOB = "Requirements: 8+ years of software engineering experience. Experience with Kafka.";
const sources = new Map([["resume.txt", RESUME], ["job.txt", JOB]]);

const reply = (facts: object[], documents: object[] = []) => JSON.stringify({ documents, facts });

describe("checking facts against the document", () => {
  it("normalises case, punctuation, quotes and thousands separators", () => {
    expect(normalizeText("Cutting Time — from 4 hours (to 35 min)!")).toBe("cutting time from 4 hours to 35 min");
    expect(normalizeText("95,000 EUR")).toBe("95000 eur");
  });

  it("accepts a quote that is in the source word for word, and nothing looser", () => {
    expect(quoteInSource("cutting nightly settlement time from 4 hours", RESUME)).toBe(true);
    expect(quoteInSource("Cutting nightly settlement-time from 4 hours!", RESUME)).toBe(true);
    expect(quoteInSource("cutting settlement time from 4 hours", RESUME)).toBe(false);
    // Too short to be evidence.
    expect(quoteInSource("4 hours", RESUME)).toBe(false);
  });

  it("rejects numbers that the source does not contain", () => {
    expect(numbersInSource("Cut settlement from 4 hours to 35 minutes", RESUME)).toBe(true);
    expect(numbersInSource("Cut settlement from 4 hours to 30 minutes", RESUME)).toBe(false);
    expect(numbersInSource("Salary around 95000 EUR", RESUME)).toBe(true);
  });

  it("keeps supported facts and drops invented ones", () => {
    const result = checkFacts(reply([
      { file: "resume.txt", kind: "project", about: "Northwind", text: "Cut settlement time from 4 hours to 35 minutes.", quote: "cutting nightly settlement time from 4 hours to 35 minutes" },
      // The quote is real but the number is invented.
      { file: "resume.txt", kind: "achievement", about: "Northwind", text: "Reduced duplicate charges by 99%.", quote: "which reduced duplicate charges by 98%" },
      // The quote is not in the document.
      { file: "resume.txt", kind: "role", about: "Northwind", text: "Managed a team of 12.", quote: "managed a team of twelve engineers" },
      // Unknown file and kind.
      { file: "other.txt", kind: "project", text: "x", quote: "Led the rewrite of" },
      { file: "resume.txt", kind: "hobby", text: "x", quote: "Led the rewrite of" },
      { file: "job.txt", kind: "requirement", about: "the role", text: "8+ years of software engineering experience.", quote: "8+ years of software engineering experience" },
    ], [{ file: "resume.txt", type: "resume" }, { file: "job.txt", type: "job_description" }, { file: "job.txt", type: "nonsense" }]), sources)!;
    expect(result.facts.map(f => f.text)).toEqual(["Cut settlement time from 4 hours to 35 minutes.", "8+ years of software engineering experience."]);
    expect(result.dropped).toBe(4);
    expect(result.types).toEqual({ "resume.txt": "resume", "job.txt": "job_description" });
  });

  it("reads JSON wrapped in prose or a code fence, and reports an unreadable reply", () => {
    expect(parseJsonObject('Here you go:\n```json\n{"facts": []}\n```')).toEqual({ facts: [] });
    expect(checkFacts("I could not find any facts.", sources)).toBeNull();
    expect(checkFacts('{"facts": "none"}', sources)).toBeNull();
  });

  it("uses the only document when a fact leaves out its file", () => {
    const single = new Map([["resume.txt", RESUME]]);
    const result = checkFacts(reply([{ kind: "project", text: "Led the settlement rewrite.", quote: "Led the rewrite of the card settlement service" }]), single)!;
    expect(result.facts[0].file).toBe("resume.txt");
  });
});

const facts: StudyFact[] = numberFacts([[
  { file: "resume.txt", kind: "project", about: "Northwind", text: "Cut settlement time from 4 hours to 35 minutes.", quote: "from 4 hours to 35 minutes" },
  { file: "resume.txt", kind: "achievement", about: "Northwind", text: "Reduced duplicate charges by 98%.", quote: "reduced duplicate charges by 98%" },
], [
  // The same fact again from another batch: numbered once.
  { file: "resume.txt", kind: "project", about: "Northwind", text: "Cut settlement time from 4 hours to 35 minutes.", quote: "from 4 hours to 35 minutes" },
  { file: "job.txt", kind: "requirement", about: "the role", text: "Experience with Kafka.", quote: "Experience with Kafka" },
]]);

describe("stories and fit", () => {
  it("numbers facts once across batches", () => {
    expect(facts.map(f => f.id)).toEqual(["F1", "F2", "F3"]);
    expect(factNotes(facts.slice(0, 2))).toBe("Project: Northwind\n- Cut settlement time from 4 hours to 35 minutes.\n\nAchievement: Northwind\n- Reduced duplicate charges by 98%.");
  });

  it("keeps stories that cite known facts and use only their numbers", () => {
    const result = checkStoriesAndFit(JSON.stringify({
      stories: [
        { title: "Settlement rewrite", situation: "Settlement took 4 hours.", task: "Make it faster.", action: "I rewrote it in Go.", result: "It took 35 minutes.", facts: ["F1"] },
        // Invented number.
        { title: "Faster settlement", situation: "s", task: "t", action: "I rewrote it.", result: "It took 20 minutes.", facts: ["F1"] },
        // No known facts (a requirement is not the candidate's evidence).
        { title: "Kafka", situation: "s", task: "t", action: "I used Kafka.", result: "r", facts: ["F3", "F99"] },
      ],
      fit: [
        { requirement: "F3", status: "strong", evidence: "Shown by the rewrite.", facts: ["F1"] },
        // "partial" with no evidence becomes a gap.
        { requirement: "F3", status: "partial", evidence: "Maybe.", facts: [] },
        // Not a requirement.
        { requirement: "F1", status: "strong", facts: ["F1"] },
      ],
    }), facts);
    expect(result.stories.map(s => s.title)).toEqual(["Settlement rewrite"]);
    expect(result.fit).toEqual([
      { requirement: "Experience with Kafka.", status: "strong", evidence: "Shown by the rewrite.", facts: ["F1"] },
      { requirement: "Experience with Kafka.", status: "gap", evidence: "", facts: [] },
    ]);
    expect(result.dropped).toBe(3);
  });

  it("writes the fit and stories as profile sections", () => {
    const text = fitAndStoriesSections(
      [{ requirement: "Experience with Kafka.", status: "gap", evidence: "", facts: [] }],
      [{ title: "Settlement rewrite", situation: "", task: "", action: "Rewrote it.", result: "35 minutes.", facts: ["F1"] }],
    );
    expect(text).toBe("## Fit for the target role\n- Gap: Experience with Kafka.\n\n## Ready stories\n- Settlement rewrite: 35 minutes.");
    expect(fitAndStoriesSections([], [])).toBe("");
  });
});
