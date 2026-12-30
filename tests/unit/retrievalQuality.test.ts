import { describe, expect, it } from "vitest";
import { chunkDocument, embeddingText, headingLevel } from "@/lib/retrieval/chunking";
import { buildKeywordIndex, correctQuery, keywordScores, keywordTokens } from "@/lib/retrieval/keywords";
import { prepareQueries, rankEntry, searchLibrary } from "@/lib/retrieval/rank";
import type { DocumentChunk } from "@/lib/documentStore";

const RESUME = `JANE DOE
Platform Engineer

EXPERIENCE

Acme Corp - Senior Engineer (2020 - 2024)
- Built the billing service in Go.
- Moved deployments to Kubernetes and cut release time in half.

Globex - Engineer (2016 - 2020)
- Wrote data pipelines in Python and Kafka.

SKILLS
Go, Python, Kafka, Kubernetes, Terraform

EDUCATION
B.Sc. Computer Science, State University, 2016`;

describe("section chunking", () => {
  it("recognises section titles and entries", () => {
    expect(headingLevel("EXPERIENCE")).toBe(1);
    expect(headingLevel("# Projects")).toBe(1);
    expect(headingLevel("Acme Corp - Senior Engineer (2020 - 2024)")).toBe(2);
    expect(headingLevel("1. Card settlement rewrite (Northwind, 2022)")).toBe(2);
    expect(headingLevel("- Built the billing service in Go.")).toBe(0);
    expect(headingLevel("I worked there from 2020 to 2024.")).toBe(0);
    expect(headingLevel("Languages: Go, Python")).toBe(0);
  });

  it("keeps each job in its own passage, with its section path", () => {
    const chunks = chunkDocument({ pages: [RESUME] });
    const acme = chunks.find(c => c.text.includes("billing service"))!;
    expect(acme.section).toBe("Experience › Acme Corp - Senior Engineer (2020 - 2024)");
    expect(acme.text).toContain("Acme Corp - Senior Engineer (2020 - 2024)");
    expect(acme.text).not.toContain("Globex");
    // Small sections are packed, but a job never shares a passage with an unrelated section.
    expect(chunks.find(c => c.text.includes("data pipelines"))!.text).not.toContain("Terraform");
  });

  it("joins a short untitled preamble to what follows", () => {
    const chunks = chunkDocument({ pages: ["NOTES - Jane\n\n1. Billing rewrite (Acme, 2022)\nWe rewrote billing in Go to cut run time."] });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text.startsWith("NOTES - Jane")).toBe(true);
  });

  it("splits paragraphs that start with a short title, only outside jobs and projects", () => {
    const notes = "PREP\n\nWhy Acme\nI like payments.\n\nSalary expectations\nAround 90,000 EUR.";
    const chunks = chunkDocument({ pages: [notes] });
    expect(chunks.map(c => c.section)).toEqual(["Prep › Why Acme · Salary expectations"]);
    const project = chunkDocument({ pages: ["1. Billing rewrite (Acme, 2022)\n\nChallenges\nRounding errors."] });
    expect(project[0].section).toBe("1. Billing rewrite (Acme, 2022)");
    expect(project[0].text).toContain("Challenges Rounding errors.");
  });

  it("splits text without headings exactly as before (220 words, 40 overlap)", () => {
    const words = Array.from({ length: 500 }, (_, i) => `w${i}`).join(" ");
    const chunks = chunkDocument({ pages: [words] });
    expect(chunks.map(c => c.text.split(" ").length)).toEqual([220, 220, 140]);
    expect(chunks[1]).toMatchObject({ overlap: 40, section: "" });
  });

  it("embeds a passage with its document and section", () => {
    expect(embeddingText("resume.pdf", "Experience › Acme", "Built billing.")).toBe("resume › Experience › Acme\nBuilt billing.");
    expect(embeddingText("notes.txt", "", "Text.")).toBe("notes\nText.");
  });
});

describe("keywords", () => {
  it("keeps content words and drops filler", () => {
    expect(keywordTokens("Can you tell me about your Kafka pipelines?")).toEqual(["kafka", "pipeline"]);
  });

  it("scores passages that contain the exact term higher", () => {
    const index = buildKeywordIndex(["We used Kafka for events.", "We used Postgres for storage.", "Team lunch on Fridays."]);
    const [kafka, postgres, lunch] = keywordScores(index, "kafka experience");
    expect(kafka).toBeGreaterThan(0);
    expect(postgres).toBe(0);
    expect(lunch).toBe(0);
  });

  it("corrects misheard words against the documents' vocabulary", () => {
    const vocabulary = buildKeywordIndex(["Deployed services on Kubernetes with Terraform."]).vocabulary;
    expect(correctQuery("whats your experience with cube ernetes", vocabulary)).toBe("whats your experience with cube ernetes kubernetes");
    expect(correctQuery("have you used terraformm", vocabulary)).toContain("terraform");
    // Ordinary words are left alone.
    expect(correctQuery("how did you handle the deadline", vocabulary)).toBe("how did you handle the deadline");
  });
});

describe("hybrid ranking", () => {
  const chunk = (id: string, content: string): DocumentChunk => ({ id, filename: "notes.txt", content, score: 0, overlap: 0, paged: false });

  it("lifts the passage with the exact term above an equally similar one", () => {
    // Identical vectors: only the keyword bonus separates them.
    const entries = [rankEntry(chunk("a", "We stored sessions in Redis."), [1, 0]), rankEntry(chunk("b", "We stored sessions in memory."), [1, 0])];
    const [results] = searchLibrary(entries, ["redis"], [[1, 0]], 2);
    expect(results.map(r => r.id)).toEqual(["a", "b"]);
    expect(results[0].score).toBeCloseTo(1.15, 5);
    expect(results[1].score).toBeCloseTo(1, 5);
  });

  it("keeps the similarity order when no passage has the query's words", () => {
    const entries = [rankEntry(chunk("a", "alpha"), [0, 1]), rankEntry(chunk("b", "beta"), [1, 0])];
    const [results] = searchLibrary(entries, ["gamma"], [[1, 0]], 2);
    expect(results.map(r => r.id)).toEqual(["b", "a"]);
  });

  it("prepares queries only when the library is loaded", () => {
    const entries = [rankEntry(chunk("a", "Kubernetes clusters"), [1])];
    expect(prepareQueries(null, ["cube ernetes"])).toEqual(["cube ernetes"]);
    expect(prepareQueries(entries, ["cube ernetes"])).toEqual(["cube ernetes kubernetes"]);
  });
});

describe("routing and duplicates", () => {
  const chunk = (id: string, content: string, docType?: string): DocumentChunk => ({ id, filename: `${id}.txt`, content, score: 0, overlap: 0, paged: false, docType });

  it("favours the job description for questions about the role, and not for experience", async () => {
    const { routeBonus } = await import("@/lib/retrieval/rank");
    expect(routeBonus("why do you want to join our team", "job_description")).toBeGreaterThan(0);
    expect(routeBonus("what does this role require", "resume")).toBe(0);
    expect(routeBonus("tell me about a time you led a migration", "job_description")).toBeLessThan(0);
    expect(routeBonus("tell me about a time you led a migration", "study")).toBeGreaterThan(0);
    expect(routeBonus("what is a hash map", "job_description")).toBe(0);
  });

  it("ranks a job requirement below equally similar experience for an experience question", () => {
    const entries = [rankEntry(chunk("jd", "Lead migrations across teams.", "job_description"), [1, 0]), rankEntry(chunk("cv", "Led a database migration.", "resume"), [1, 0])];
    const [results] = searchLibrary(entries, ["tell me about a time you did a migration"], [[1, 0]], 2);
    expect(results.map(r => r.id)).toEqual(["cv", "jd"]);
  });

  it("skips a near-duplicate of a better passage and fills the place with the next one", () => {
    const text = "Built the payment service in Go with PostgreSQL and Kafka for events.";
    const entries = [
      rankEntry(chunk("a", text), [1, 0]),
      rankEntry(chunk("b", `${text}`), [0.99, 0.1]),
      rankEntry(chunk("c", "Mentored four junior engineers."), [0.5, 0.5]),
    ];
    const [results] = searchLibrary(entries, ["payment service"], [[1, 0]], 2);
    expect(results.map(r => r.id)).toEqual(["a", "c"]);
    // A short passage contained in a longer one is not a duplicate.
    const contained = [rankEntry(chunk("long", `${text} Also ran on-call.`), [1, 0]), rankEntry(chunk("short", "Kafka for events"), [0.9, 0.1])];
    expect(searchLibrary(contained, ["kafka"], [[1, 0]], 2)[0].map(r => r.id)).toContain("short");
  });
});
