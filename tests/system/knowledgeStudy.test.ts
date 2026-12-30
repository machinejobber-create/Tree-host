import { existsSync, readdirSync, rmSync } from "fs";
import path from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The model and the search index are mocked; the study route, the study engine, and the
// data folder (a temporary one, see tests/setup.ts) are real.
type Call = { model: string; max_tokens: number; messages: { role: string; content: string }[] };
const calls: Call[] = [];
let failures: unknown[] = [];
let noteLength = 50;
// The facts reply is prose instead of JSON (a model that ignores the format).
let proseFacts = false;

const kindOf = (call: Call) => {
  const system = call.messages[0].content;
  if (system.includes("extract every fact")) return "facts";
  if (system.includes("You prepare a job candidate")) return "stories";
  if (system.includes("take complete notes")) return "notes";
  return system.includes("You combine notes") ? "combine" : "profile";
};

/** One checked fact per document part: its first words as the quote (so the check passes). */
function factsReply(user: string) {
  const facts = Array.from(user.matchAll(/\[Document: ([^,\]]+)(?:, part (\d+) of (\d+))?\]\n"""\n([\s\S]*?)\n"""/g)).map(m => {
    const quote = m[4].split(/\s+/).slice(0, 6).join(" ");
    return { file: m[1], kind: "project", about: `${m[1]}, part ${m[2] ?? 1} of ${m[3] ?? 1}`, text: `${quote} ${"n".repeat(noteLength)}`, quote };
  });
  return JSON.stringify({ documents: facts.map(f => ({ file: f.file, type: "resume" })), facts });
}
const STORIES = JSON.stringify({ stories: [{ title: "Booking service", situation: "s", task: "t", action: "Built it", result: "Done", facts: ["F1"] }], fit: [] });

vi.mock("@/lib/groq", () => ({
  GROQ_MODEL: "openai/gpt-oss-120b",
  groqClient: () => ({
    chat: {
      completions: {
        create: async (params: Call) => {
          calls.push(params);
          const failure = failures.shift();
          if (failure) throw failure;
          const kind = kindOf(params);
          const part = /\[(.+?, part \d+ of \d+)\]/.exec(params.messages[1].content)?.[1];
          const content = kind === "facts" ? (proseFacts ? "Alex Kim works at Northwind." : factsReply(params.messages[1].content))
            : kind === "stories" ? STORIES
            : kind === "notes" ? `- Note on ${part}: ${"n".repeat(noteLength)}`
            : kind === "combine" ? "- Combined notes." : "## About the candidate\n- Alex Kim, engineer at Northwind.";
          return { choices: [{ message: { content } }] };
        },
      },
    },
  }),
}));

const listDocuments = vi.fn();
const readDocuments = vi.fn();
const indexStudy = vi.fn(async () => 0);
vi.mock("@/lib/documentStore", () => ({
  listDocuments: (...args: unknown[]) => listDocuments(...args),
  readDocuments: (...args: unknown[]) => readDocuments(...args),
  indexStudy: (...args: unknown[]) => indexStudy(...(args as [])),
}));

// Small sizes so tests can use short texts: parts of 1,000 characters, notes combined above 2,000.
process.env.STUDY_PART_CHARS = "1000";
process.env.STUDY_COMBINE_CHARS = "2000";
const { POST } = await import("@/app/api/knowledge/study/route");
const { studyMaterial } = await import("@/lib/knowledgeStudy");
const { saveDocumentText } = await import("@/lib/localStore");

let namespace = "session-a";
const keys = () => ({ "x-groq-key": "gsk_test_123456", "x-pinecone-key": "pc_test_123456", "x-session-namespace": namespace });
// `host: localhost` = the app running on this computer, which keeps text and notes in its data folder.
const study = (body: Record<string, unknown>, headers: Record<string, string> = { host: "localhost:3000", ...keys() }) =>
  POST(new Request("http://localhost:3000/api/knowledge/study", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }));

async function events(response: Response) {
  return (await response.text()).trim().split("\n").map(line => JSON.parse(line));
}
const resultOf = async (response: Response) => (await events(response)).at(-1);

const sentence = (i: number) => `Project ${i}: built a booking service with Go and Postgres, cutting latency by ${i}%.`;
const longText = Array.from({ length: 40 }, (_, i) => sentence(i)).join(" ");

let session = 0;
beforeEach(() => {
  calls.length = 0;
  failures = [];
  noteLength = 50;
  proseFacts = false;
  // Facts already read are kept in memory by text; each test starts without them.
  (globalThis as { __studyNotes?: Map<string, string> }).__studyNotes?.clear();
  rmSync(path.join(process.env.DATA_DIR!, "study-notes"), { recursive: true, force: true });
  // A fresh session (namespace) per test, so saved copies never leak between tests.
  namespace = `session-t${++session}`;
  listDocuments.mockReset();
  readDocuments.mockReset();
  indexStudy.mockReset();
  indexStudy.mockResolvedValue(0);
  listDocuments.mockResolvedValue([{ filename: "resume.txt", chunks: 1 }]);
  readDocuments.mockResolvedValue([{ filename: "resume.txt", chunks: 1, text: "Alex Kim. Engineer at Northwind." }]);
});

describe("POST /api/knowledge/study", () => {
  it("passes a candidate prompt above the former 10,000-character limit to the model", async () => {
    const prompt = Array.from({ length: 6 }, (_, i) =>
      `Page ${i + 1}: ${"Interview project details. ".repeat(100)}End of page ${i + 1}.`).join("\n\n");
    const result = await resultOf(await study({ prompt }));
    expect(result.promptChars).toBe(prompt.length);
    expect(calls.at(-1)!.messages[1].content).toContain(prompt);
  });

  it("needs a Groq key", async () => {
    expect((await study({ prompt: "x" }, {})).status).toBe(401);
  });

  it("studies small material in three requests (facts, profile, stories) and reports that everything was read", async () => {
    const response = await study({ prompt: "Applying at Contoso." });
    expect(response.headers.get("Content-Type")).toContain("ndjson");
    const all = await events(response);
    expect(all[0]).toMatchObject({ type: "progress", step: "Reading your documents" });
    const result = all.at(-1);
    expect(result).toMatchObject({
      type: "result",
      profile: "## About the candidate\n- Alex Kim, engineer at Northwind.\n\n## Ready stories\n- Booking service: Done",
      model: "openai/gpt-oss-120b",
      promptChars: "Applying at Contoso.".length,
      documents: [{ filename: "resume.txt", chunks: 1, chars: 32, usedChars: 32, parts: 1, source: "search index", type: "resume" }],
      factCheck: { kept: 1, dropped: 0, unchecked: 0 },
      stories: [{ title: "Booking service", facts: ["F1"] }],
    });
    expect(result.facts[0]).toMatchObject({ id: "F1", file: "resume.txt", quote: "Alex Kim. Engineer at Northwind." });
    expect(calls.map(kindOf)).toEqual(["facts", "profile", "stories"]);
    expect(calls[0].messages[1].content).toContain("Alex Kim. Engineer at Northwind.");
    // The profile is written from the checked facts and the prompt.
    expect(calls[1].messages[1].content).toContain("Applying at Contoso.");
    expect(calls[1].messages[1].content).toContain("Alex Kim. Engineer at Northwind.");
  });

  it("keeps each document's text on this computer and reads it from there next time", async () => {
    await resultOf(await study({}));
    expect(readdirSync(path.join(process.env.DATA_DIR!, "documents", namespace))).toHaveLength(1);
    readDocuments.mockClear();
    const result = await resultOf(await study({}));
    expect(readDocuments).not.toHaveBeenCalled();
    expect(result.documents[0].source).toBe("computer");
  });

  it("prefers the full text saved at upload, with its line breaks", async () => {
    await saveDocumentText(namespace, { filename: "resume.txt", chunks: 1, text: "Alex Kim\nEngineer at Northwind" });
    await resultOf(await study({}));
    expect(readDocuments).not.toHaveBeenCalled();
    expect(calls[0].messages[1].content).toContain("Alex Kim\nEngineer at Northwind");
  });

  it("reads every part of a long document, then writes the profile from all notes", async () => {
    listDocuments.mockResolvedValue([{ filename: "portfolio.pdf", chunks: 9 }]);
    readDocuments.mockResolvedValue([{ filename: "portfolio.pdf", chunks: 9, text: longText }]);
    const all = await events(await study({ prompt: "Keep it short." }));
    const result = all.at(-1);

    const notes = calls.filter(c => kindOf(c) === "facts");
    const parts = result.documents[0].parts;
    expect(parts).toBeGreaterThanOrEqual(Math.ceil(longText.length / 1000));
    expect(notes).toHaveLength(parts);
    // The chosen model (default gpt-oss-120b) does every step.
    expect(notes.every(c => c.model === "openai/gpt-oss-120b")).toBe(true);
    // Every sentence of the document was sent to the model in some part.
    const sent = notes.map(c => c.messages[1].content).join(" ");
    for (let i = 0; i < 40; i++) expect(sent).toContain(sentence(i));

    const final = calls.find(c => kindOf(c) === "profile")!;
    expect(final.model).toBe("openai/gpt-oss-120b");
    expect(final.messages[1].content).toContain(`notes taken from all ${parts} parts`);
    for (let i = 1; i <= parts; i++) expect(final.messages[1].content).toContain(`portfolio.pdf, part ${i} of ${parts}`);
    expect(result).toMatchObject({ type: "result", notesModel: "openai/gpt-oss-120b", documents: [{ chars: longText.length, usedChars: longText.length }] });

    // Progress went step by step, up to "Done".
    const progress = all.filter(e => e.type === "progress");
    expect(progress.some(e => /Reading facts: portfolio\.pdf, part 2 of/.test(e.step))).toBe(true);
    expect(progress.at(-1)).toMatchObject({ step: "Done" });
  });

  it("sends all thirty pages of extracted text through study with the expanded note and profile budgets", async () => {
    const pages = Array.from({ length: 30 }, (_, i) =>
      `Page marker ${i + 1}: project code PX-${1000 + i}. ${sentence(i).repeat(24)}`);
    const text = pages.join("\n\n");
    readDocuments.mockResolvedValue([{ filename: "portfolio.txt", chunks: 60, text }]);
    listDocuments.mockResolvedValue([{ filename: "portfolio.txt", chunks: 60 }]);
    const prompt = "Interview instructions. ".repeat(250).trim();
    const result = await resultOf(await study({ prompt }));
    expect(calls.at(-1)!.messages[1].content).toContain(prompt);
    const notes = calls.filter(call => kindOf(call) === "facts");
    const input = notes.map(call => call.messages[1].content).join(" ");
    for (let i = 0; i < pages.length; i++) expect(input).toContain(`PX-${1000 + i}`);
    expect(notes.every(call => call.max_tokens === 8000)).toBe(true);
    expect(calls.find(call => kindOf(call) === "profile")?.max_tokens).toBe(17600);
    expect(result.documents[0].usedChars).toBe(text.length);
  });

  it("reuses facts already read, so a changed prompt costs two requests (profile and stories)", async () => {
    listDocuments.mockResolvedValue([{ filename: "portfolio.pdf", chunks: 9 }]);
    readDocuments.mockResolvedValue([{ filename: "portfolio.pdf", chunks: 9, text: longText }]);
    await resultOf(await study({ prompt: "First prompt." }));
    calls.length = 0;
    await resultOf(await study({ prompt: "Second prompt." }));
    expect(calls.map(kindOf)).toEqual(["profile", "stories"]);
    expect(existsSync(path.join(process.env.DATA_DIR!, "study-notes"))).toBe(true);
  });

  it("combines long notes before writing the profile", async () => {
    noteLength = 700;
    listDocuments.mockResolvedValue([{ filename: "thesis.pdf", chunks: 20 }]);
    readDocuments.mockResolvedValue([{ filename: "thesis.pdf", chunks: 20, text: `${longText} ${longText}` }]);
    const result = await resultOf(await study({}));
    expect(result.type).toBe("result");
    expect(calls.some(c => kindOf(c) === "combine")).toBe(true);
    const final = calls.find(c => kindOf(c) === "profile")!;
    expect(final.messages[1].content).toContain("- Combined notes.");
    expect(final.messages[1].content.length).toBeLessThan(6000);
  });

  it("makes the ready stories searchable in the session, and still answers if that fails", async () => {
    const result = await resultOf(await study({}));
    expect(result.type).toBe("result");
    const [scope, passages] = indexStudy.mock.calls[0] as unknown as [{ namespace: string }, { title: string; text: string }[]];
    expect(scope.namespace).toBe(namespace);
    expect(passages).toEqual([{ title: "Story: Booking service", text: "Situation: s\nTask: t\nAction: Built it\nResult: Done" }]);
    indexStudy.mockRejectedValue(new Error("Pinecone down pc_test_123456"));
    expect((await resultOf(await study({ prompt: "again" }))).type).toBe("result");
  });

  it("leaves facts the candidate removed out of the profile and stories, and reports them", async () => {
    const result = await resultOf(await study({ exclude: ["ALEX KIM. Engineer at Northwind. " + "n".repeat(50)] }));
    expect(result).toMatchObject({ type: "result", facts: [], stories: [], factCheck: { kept: 0, removed: 1 } });
    expect(result.removedFacts).toHaveLength(1);
    // No candidate facts left: no stories request.
    expect(calls.map(kindOf)).toEqual(["facts", "profile"]);
    expect(calls[1].messages[1].content).not.toContain("Alex Kim. Engineer at Northwind.");
  });

  it("falls back to plain notes, marked unchecked, when the facts cannot be read", async () => {
    proseFacts = true;
    const result = await resultOf(await study({}));
    expect(calls.map(kindOf)).toEqual(["facts", "notes", "profile"]);
    expect(result).toMatchObject({ type: "result", factCheck: { kept: 0, dropped: 0, unchecked: 1 }, facts: [], stories: [] });
    expect(calls[2].messages[1].content).toContain("- Note on");
  });

  it("uses the model chosen in Settings", async () => {
    const result = await resultOf(await study({ prompt: "x" }, { host: "localhost:3000", ...keys(), "x-groq-model": "openai/gpt-oss-20b" }));
    expect(result.model).toBe("openai/gpt-oss-20b");
    expect(calls.length).toBe(3);
    expect(calls.every(c => c.model === "openai/gpt-oss-20b")).toBe(true);
  });

  it("studies the prompt alone when there is no Pinecone key", async () => {
    const result = await resultOf(await study({ prompt: "Keep answers short." }, { host: "localhost:3000", "x-groq-key": "gsk_test_123456" }));
    expect(listDocuments).not.toHaveBeenCalled();
    expect(result.documents).toEqual([]);
  });

  it("reports when there is nothing to study", async () => {
    listDocuments.mockResolvedValue([]);
    const result = await resultOf(await study({ prompt: "  " }));
    expect(result).toMatchObject({ type: "error", status: 400 });
    expect(calls).toHaveLength(0);
  });

  it("explains failures", async () => {
    failures = [{ status: 401 }];
    expect(await resultOf(await study({}))).toMatchObject({ type: "error", error: expect.stringContaining("Groq rejected your API key") });
    listDocuments.mockRejectedValue(new Error("401 pc_test_123456"));
    const unreadable = await resultOf(await study({}));
    expect(unreadable.error).toContain("Could not read this session's documents");
    expect(unreadable.error).not.toContain("pc_test_123456");
  });

  it("saves nothing in the data folder when the app is not running on this computer", async () => {
    await resultOf(await study({}, keys()));
    expect(existsSync(path.join(process.env.DATA_DIR!, "documents", namespace))).toBe(false);
  });
});

describe("studyMaterial and Groq's per-minute limit", () => {
  const documents = [{ filename: "cv.txt", chunks: 1, text: "Engineer at Northwind.", source: "computer" as const }];
  const limited = (seconds: number) => ({ status: 429, headers: { "retry-after": String(seconds) } });

  it("tries the other model first, then waits and continues", async () => {
    const sleep = vi.fn(async () => {});
    const waits: number[] = [];
    failures = [limited(3), limited(5)];
    const result = await studyMaterial({
      groqKey: "gsk_test_123456",
      prompt: "",
      documents,
      saveOnComputer: false,
      sleep,
      onEvent: event => { if (event.type === "waiting") waits.push(event.seconds); },
    });
    // The facts request: limited on both models, then waits; the profile and stories follow.
    expect(calls.map(c => c.model)).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-20b", "openai/gpt-oss-120b", "openai/gpt-oss-120b", "openai/gpt-oss-120b"]);
    expect(waits).toEqual([3]);
    expect(sleep).toHaveBeenCalledWith(3000);
    expect(result.model).toBe("openai/gpt-oss-120b");
  });

  it("uses the other model without waiting when only one is limited", async () => {
    const sleep = vi.fn(async () => {});
    failures = [limited(30)];
    const result = await studyMaterial({ groqKey: "gsk_test_123456", prompt: "", documents, saveOnComputer: false, sleep });
    expect(result.notesModel).toBe("openai/gpt-oss-20b");
    expect(sleep).not.toHaveBeenCalled();
  });
});
