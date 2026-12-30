import { beforeEach, describe, expect, it, vi } from "vitest";

// Groq and document retrieval are mocked; everything else in the answer route is real.
const groqCalls: { model: string; max_tokens: number; messages: { role: string; content: string }[] }[] = [];
let mainFailure: { status: number } | null = null;
// Delay per word of the main answer: 0 = done at once; larger = slower than the outline deadline.
let mainText = "";
let mainWordDelayMs = 0;
let outlineFailure = false;
let interruptOpening = false;
let outlineLimited = false;
let outlineText = "";
let outlineWordDelayMs = 0;
let beforeStop: Promise<void> | undefined;
let streamTrailer: Promise<void> | undefined;
// Usage Groq reports in the final chunk of the main answer's stream (null: none).
let mainUsage: Record<string, unknown> | null = null;

const OUTLINE = "I'd cover how I built the pipeline and how I tested it.";
const MAIN = "Great question. First, I built the pipeline. Then I tested it.";

function stream(text: string, delayMs = 0, usage: Record<string, unknown> | null = null) {
  return (async function* () {
    for (const part of text.match(/\S+\s*/g) ?? []) {
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      yield { choices: [{ delta: { content: part } }] };
    }
    if (interruptOpening && text === outlineText) throw new Error("Interrupted opening stream");
    await beforeStop;
    yield { choices: [{ delta: {}, finish_reason: "stop" }] };
    await streamTrailer;
    if (usage) yield { choices: [{ delta: {} }], x_groq: { usage } };
  })();
}

vi.mock("@/lib/groq", () => ({
  GROQ_MODEL: "openai/gpt-oss-120b",
  groqClient: () => ({
    chat: {
      completions: {
        create: async (params: { model: string; max_tokens: number; messages: { role: string; content: string }[] }) => {
          groqCalls.push(params);
          const isOutline = params.max_tokens === 400;
          if (isOutline && outlineFailure) throw Object.assign(new Error("outline failed"), { status: 500 });
          if (isOutline && outlineLimited && params.model === "openai/gpt-oss-120b") throw Object.assign(new Error("rate limited"), { status: 429 });
          if (!isOutline && mainFailure && params.model === "openai/gpt-oss-120b") throw mainFailure;
          return isOutline ? stream(outlineText || OUTLINE, outlineWordDelayMs) : stream(mainText || MAIN, mainWordDelayMs, mainUsage);
        },
      },
    },
  }),
}));

const originalChunks = vi.fn();
vi.mock("@/lib/documentStore", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/documentStore")>(),
  loadedDocumentChunks: (...args: unknown[]) => originalChunks(...args),
}));
const retrieval = vi.fn();
vi.mock("@/lib/retrievalCache", () => ({ cachedRetrieval: (...args: unknown[]) => retrieval(...args) }));

// Once its sources are ready, the answer waits at most this long for its first sentence
// (the app default is 1500 ms).
process.env.OUTLINE_WAIT_MS = "300";
const { POST } = await import("@/app/api/completion/route");
const { recordRateHeaders, resetBudgets } = await import("@/lib/rateBudget");

/** Groq's per-minute token headers. */
function rateHeaders(limit: number, remaining: number) {
  return new Headers({
    "x-ratelimit-limit-tokens": String(limit),
    "x-ratelimit-remaining-tokens": String(remaining),
    "x-ratelimit-reset-tokens": "59s",
  });
}

const KEYS = { "x-groq-key": "gsk_test_123456", "x-pinecone-key": "pc_test_123456", "x-session-namespace": "session-abc" };

function request(body: Record<string, unknown>, headers: Record<string, string> = KEYS) {
  return new Request("http://localhost/api/completion", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const ask = { flag: "copilot", prompt: "Interviewer: Tell me about a project you built.", recent: "Tell me about a project you built." };

beforeEach(() => {
  groqCalls.length = 0;
  beforeStop = undefined;
  streamTrailer = undefined;
  mainFailure = null;
  mainText = "";
  mainWordDelayMs = 0;
  outlineFailure = false;
  interruptOpening = false;
  outlineLimited = false;
  outlineText = "";
  outlineWordDelayMs = 0;
  mainUsage = null;
  resetBudgets();
  originalChunks.mockReset().mockReturnValue([]);
  retrieval.mockReset();
  retrieval.mockResolvedValue({
    recent: ask.recent,
    question: ask.recent,
    context: "[Source 1] resume.pdf\nBuilt a data pipeline at Contoso.",
    citations: [{ source: "resume.pdf", filename: "resume.pdf", content: "Built a data pipeline", score: 0.8, sourceType: "pdf" }],
    sourceKind: "documents",
  });
});

describe("POST /api/completion", () => {
  it("streams the sixth sentence and allows continuations after five sentences", async () => {
    outlineText = "First point. Unwanted second opener.";
    mainText = "Second point. Third point. Fourth point. Fifth point. Sixth point.";
    const answer = async (body: Record<string, unknown>) =>
      (await (await POST(request(body))).text()).split("\n\n---SOURCES---\n")[0].trim();
    expect(await answer(ask)).toBe("First point. Second point. Third point. Fourth point. Fifth point. Sixth point.");

    expect(await answer({ ...ask, previousAnswer: "One. Two. Three. Four. Five." })).toBe(mainText);
  });

  it("passes a candidate prompt above the former 10,000-character limit to the opener and main answer", async () => {
    const prompt = Array.from({ length: 6 }, (_, i) =>
      `Page ${i + 1}: ${"Interview project details. ".repeat(100)}End of page ${i + 1}.`).join("\n\n");
    await (await POST(request({ ...ask, bg: prompt }))).text();
    expect(groqCalls).toHaveLength(2);
    for (const call of groqCalls) expect(call.messages[0].content).toContain(prompt);
  });

  it("sends all original pages to the main answer even when search returned only a snippet", async () => {
    const pages = Array.from({ length: 30 }, (_, i) => ({
      filename: "portfolio.pdf", id: `page-${i}`, chunkIndex: i, chunkCount: 30,
      paged: true, startPage: i + 1, endPage: i + 1, overlap: 0, score: 0,
      content: `Page ${i + 1}: ${"Specific project implementation details. ".repeat(50)}`,
    }));
    originalChunks.mockReturnValue(pages);
    await (await POST(request({ ...ask, bg: "Use my documents." }))).text();
    const main = groqCalls.find(call => call.max_tokens !== 400)!;
    for (const page of pages) expect(main.messages[1].content).toContain(page.content);
    expect(main.messages[1].content).toContain("Pages 1-30 (complete document)");
  });

  it("rejects a candidate prompt above its token allocation even inside the character guard", async () => {
    const response = await POST(request({ ...ask, bg: " a".repeat(18_360) }));
    expect(response.status).toBe(413);
    expect((await response.json()).error).toContain("18355 tokens");
    expect(groqCalls).toHaveLength(0);
  });

  it("asks for a Groq key when none is sent", async () => {
    const response = await POST(request(ask, {}));
    expect(response.status).toBe(401);
    expect((await response.json()).error).toContain("Groq API key");
  });

  it("rejects empty questions, unknown modes and unsafe sessions", async () => {
    expect((await POST(request({ ...ask, prompt: "  " }))).status).toBe(400);
    expect((await POST(request({ ...ask, flag: "other" }))).status).toBe(400);
    expect((await POST(request(ask, { ...KEYS, "x-session-namespace": "../x" }))).status).toBe(400);
  });

  it("prefetch starts the session's document search and returns at once", async () => {
    const response = await POST(request({ ...ask, prefetch: true }));
    expect(response.status).toBe(204);
    expect(retrieval).toHaveBeenCalledTimes(1);
    expect(retrieval.mock.calls[0][2].docs).toMatchObject({ namespace: "session-abc", indexName: "interview-docs" });
    expect(groqCalls).toHaveLength(0);
  });

  it("reuses only an opener prepared for this session and candidate prompt", async () => {
    const body = { ...ask, bg: "Answer briefly." };
    await POST(request({ ...body, prefetch: true, prepareOpening: true }));
    expect(groqCalls).toHaveLength(1);
    await (await POST(request({ ...body, bg: "Answer in Spanish." }))).text();
    await (await POST(request(body, { ...KEYS, "x-session-namespace": "session-other" }))).text();
    expect(groqCalls).toHaveLength(5);
    const answer = await (await POST(request(body))).text();
    expect(answer.startsWith(OUTLINE)).toBe(true);
    expect(groqCalls).toHaveLength(6);
  });

  it("uses retrieved evidence before answering precise personal questions", async () => {
    await (await POST(request({ ...ask, recent: "How many years did you work there?" }))).text();
    expect(groqCalls).toHaveLength(1);
    expect(groqCalls[0].messages[1].content).toContain("Built a data pipeline");
  });

  it("shows a one-sentence outline first, then the rest of the answer continuing from it", async () => {
    const response = await POST(request({ ...ask, bg: "Keep it under 100 words." }));
    expect(response.headers.get("Content-Type")).toContain("text/plain");
    const [answer, sources] = (await response.text()).split("\n\n---SOURCES---\n");
    expect(answer).toBe(`${OUTLINE} ${MAIN}`);
    expect(JSON.parse(sources)).toMatchObject({ type: "citations", citations: [{ filename: "resume.pdf" }], extractedQuestion: ask.recent });

    // The first sentence: gpt-oss-120b, exactly one sentence.
    const outline = groqCalls.find(call => call.max_tokens === 400)!;
    expect(outline.model).toBe("openai/gpt-oss-120b");
    expect(outline.messages[0].content).toContain("FIRST SENTENCE");
    expect(outline.messages[0].content).toContain("Exactly one sentence");

    // The rest: written to continue from that same sentence, with the documents.
    const main = groqCalls.find(call => call.max_tokens !== 400)!;
    expect(main.model).toBe("openai/gpt-oss-120b");
    expect(main.messages[0].content).toContain("Keep it under 100 words.");
    expect(main.messages[1].content).toContain("Built a data pipeline at Contoso.");
    expect(main.messages[1].content).toContain(`THE ANSWER'S FIRST SENTENCE (already shown`);
    expect(main.messages[1].content).toContain(`"""\n${OUTLINE}\n"""`);
    expect(main.messages[1].content).toContain("continuing directly from that sentence");
  });

  it("sends the first sentence as soon as it is ready, before the document search finishes", async () => {
    let finishSearch!: () => void;
    retrieval.mockImplementation(() => new Promise(resolve => {
      finishSearch = () => resolve({ recent: ask.recent, question: ask.recent, context: "", citations: [], sourceKind: "none" });
    }));
    const reader = (await POST(request(ask))).body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toBe(`${OUTLINE} `);
    // Only the first sentence has been asked for so far.
    expect(groqCalls).toHaveLength(1);
    finishSearch();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest.startsWith(MAIN)).toBe(true);
  });

  it("delivers the opener within one second and streams the continuation before the provider finishes", async () => {
    let finish!: () => void;
    beforeStop = new Promise(resolve => { finish = resolve; });
    streamTrailer = beforeStop;
    mainWordDelayMs = 5;
    const start = Date.now();
    const reader = (await POST(request(ask))).body!.getReader();
    const decoder = new TextDecoder();
    try {
      expect(decoder.decode((await reader.read()).value)).toBe(OUTLINE + " ");
      expect(Date.now() - start).toBeLessThan(1000);
      expect(decoder.decode((await reader.read()).value)).toBe("Great ");
    } finally {
      finish();
    }
    while (!(await reader.read()).done) { /* drain the remaining answer and usage */ }
  });

  it("streams opening words before the full sentence and continues from exactly what was displayed", async () => {
    outlineWordDelayMs = 8;
    const reader = (await POST(request({ ...ask, stream: true }))).body!.getReader();
    const decoder = new TextDecoder();
    const first = decoder.decode((await reader.read()).value);
    expect(first).toBe("I'd");
    let text = first;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    expect(text.split("\n\n---SOURCES---")[0]).toBe(OUTLINE + " " + MAIN);
    expect(groqCalls[1].messages[1].content).toContain(OUTLINE);
  });

  it("continues an interrupted streaming opener from its displayed words", async () => {
    outlineText = "I would start ";
    interruptOpening = true;
    mainText = "by inspecting the query plan.";
    const response = await POST(request({ ...ask, stream: true }));
    expect((await response.text()).split("\n\n---SOURCES---")[0]).toBe("I would start by inspecting the query plan.");
    expect(groqCalls[1].messages[1].content).toContain("I would start");
  });

  it("drops a repeat of the first sentence from the rest of the answer", async () => {
    outlineText = "Great question.";
    const answer = (await (await POST(request(ask))).text()).split("\n\n---SOURCES---\n")[0];
    expect(answer).toBe("Great question. First, I built the pipeline. Then I tested it.");
  });

  it("never shows a first sentence the answer did not continue from (later than the wait)", async () => {
    outlineWordDelayMs = 100;
    const answer = (await (await POST(request(ask))).text()).split("\n\n---SOURCES---\n")[0];
    expect(answer).toBe(MAIN);
    const main = groqCalls.find(call => call.max_tokens !== 400)!;
    expect(main.messages[1].content).not.toContain("THE ANSWER'S FIRST SENTENCE");
  });

  it("writes the first sentence with the fallback model when the 120B opener is rate-limited", async () => {
    outlineLimited = true;
    const answer = (await (await POST(request(ask))).text()).split("\n\n---SOURCES---\n")[0];
    expect(answer.startsWith(`${OUTLINE} `)).toBe(true);
    expect(groqCalls.filter(c => c.max_tokens === 400).map(c => c.model)).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
    // The rest of the answer stays on the answer model, continuing from that sentence.
    const main = groqCalls.find(c => c.max_tokens !== 400)!;
    expect(main.model).toBe("openai/gpt-oss-120b");
    expect(main.messages[1].content).toContain(`"""\n${OUTLINE}\n"""`);
  });

  it("writes the first sentence with gpt-oss-20b when gpt-oss-120b's minute has no room for both requests", async () => {
    // Groq last said 120b has 3,000 of its 250,000 tokens left; one answer needs more than that.
    recordRateHeaders(KEYS["x-groq-key"], "openai/gpt-oss-120b", rateHeaders(250_000, 3_000));
    const answer = (await (await POST(request(ask))).text()).split("\n\n---SOURCES---\n")[0];
    expect(answer).toBe(`${OUTLINE} ${MAIN}`);
    expect(groqCalls.map(c => [c.max_tokens === 400 ? "first" : "rest", c.model])).toEqual([
      ["first", "openai/gpt-oss-20b"],
      ["rest", "openai/gpt-oss-120b"],
    ]);
  });

  it("uses 120B for both stages when it has ample quota", async () => {
    recordRateHeaders(KEYS["x-groq-key"], "openai/gpt-oss-120b", rateHeaders(250_000, 200_000));
    await (await POST(request(ask))).text();
    expect(groqCalls.map(c => c.model)).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-120b"]);
  });

  it("uses the configured 120B opener and honors the answer model selected in Settings", async () => {
    const answer = (await (await POST(request(ask, { ...KEYS, "x-groq-model": "openai/gpt-oss-20b" }))).text()).split("\n\n---SOURCES---\n")[0];
    expect(answer).toBe(`${OUTLINE} ${MAIN}`);
    expect(groqCalls.map(c => c.model)).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  });

  it("writes the whole answer when the first sentence fails", async () => {
    outlineFailure = true;
    const answer = (await (await POST(request(ask))).text()).split("\n\n---SOURCES---\n")[0];
    expect(answer).toBe(MAIN);
  });

  it("uses the no-document prompt when retrieval finds nothing", async () => {
    retrieval.mockResolvedValue({ recent: ask.recent, question: null, context: "", citations: [], sourceKind: "none" });
    await (await POST(request(ask))).text();
    expect(groqCalls[1].messages[0].content).toContain("[project name]");
  });

  it("Go ahead skips the opener and extends the previous answer", async () => {
    const text = await (await POST(request({ ...ask, previousAnswer: "I built a recipe app." }))).text();
    expect(groqCalls).toHaveLength(1);
    expect(groqCalls[0].messages[1].content).toContain("I built a recipe app.");
    expect(text.startsWith("Great question. First, I built")).toBe(true);
  });

  it("retains the opening example and all earlier extensions when continuing a long answer", async () => {
    const previousAnswer = "At Northwind we used a bounded queue. " + "Implementation details. ".repeat(250)
      + "The first extension covered backpressure. The next covered retries.";
    await (await POST(request({ ...ask, previousAnswer }))).text();
    expect(groqCalls).toHaveLength(1);
    expect(groqCalls[0].messages[1].content).toContain(previousAnswer);
  });

  it("summarizer mode needs no retrieval and returns no sources, only its usage", async () => {
    mainUsage = { prompt_tokens: 900, completion_tokens: 50 };
    const text = await (await POST(request({ ...ask, flag: "summerizer" }))).text();
    expect(retrieval).not.toHaveBeenCalled();
    expect(groqCalls).toHaveLength(1);
    expect(groqCalls[0].messages[0].content).toContain("You summarize interview conversations");
    const [, block] = text.split("\n\n---SOURCES---\n");
    expect(JSON.parse(block)).toEqual({ type: "usage", usage: { groq: [{ model: "openai/gpt-oss-120b", part: "summary", prompt: 900, cached: 0, completion: 50 }] } });
  });

  it("includes the session's earlier answers so the next answer builds on them", async () => {
    const earlierAnswers = [{ question: "Tell me about yourself?", text: "I am a data engineer at Contoso." }];
    await (await POST(request({ ...ask, earlierAnswers }))).text();
    const main = groqCalls[1].messages[1].content;
    expect(main).toContain("Answers the candidate was given earlier in this interview");
    expect(main).toContain("I am a data engineer at Contoso.");

    groqCalls.length = 0;
  beforeStop = undefined;
  streamTrailer = undefined;
    await (await POST(request({ ...ask, flag: "summerizer", earlierAnswers }))).text();
    expect(groqCalls[0].messages[1].content).toContain("I am a data engineer at Contoso.");
  });

  it("sends the session's knowledge profile to the model", async () => {
    await (await POST(request({ ...ask, knowledge: "## Experience and projects\n- Booking platform at Northwind." }))).text();
    const main = groqCalls.find(call => call.max_tokens !== 400)!;
    expect(main.messages[0].content).toContain("CANDIDATE KNOWLEDGE PROFILE");
    expect(main.messages[0].content).toContain("Booking platform at Northwind.");
  });

  it("ignores malformed earlier answers", async () => {
    const text = await (await POST(request({ ...ask, earlierAnswers: "not a list" }))).text();
    expect(text).toContain("First, I built the pipeline.");
    expect(groqCalls[1].messages[1].content).not.toContain("earlier in this interview");
  });

  it("switches to the fallback model when the main model is rate-limited", async () => {
    mainFailure = { status: 429 };
    const text = await (await POST(request(ask))).text();
    // Outline, then the answer on the main model (rate-limited), then on the fallback model.
    expect(groqCalls.map(c => c.model)).toEqual(["openai/gpt-oss-120b", "openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
    expect(text).toContain("First, I built the pipeline.");
  });

  it("explains a rejected Groq key inside the stream", async () => {
    mainFailure = { status: 401 };
    const text = await (await POST(request({ ...ask, flag: "summerizer" }))).text();
    expect(text).toContain("Groq rejected your API key");
  });
});

describe("conversation sent with each answer", () => {
  const transcript = "\n\n--- INTERVIEWER ---\n [10:00:01 AM] Welcome to the interview. [10:00:20 AM] Tell me about a project you built.";

  it("drops caption timestamps and does not repeat the recent turn", async () => {
    await (await POST(request({ flag: "copilot", prompt: transcript, recent: "Tell me about a project you built." }))).text();
    const main = groqCalls[groqCalls.length - 1].messages[1].content;
    expect(main).not.toContain("10:00:01");
    expect(main).toContain("up to the interviewer's recent turn (shown below):\n--- INTERVIEWER --- Welcome to the interview.");
    const conversationBlock = main.slice(main.indexOf("(shown below):"), main.indexOf("The interviewer's recent turn"));
    expect(conversationBlock).not.toContain("Tell me about a project you built.");
  });

  it("sends the whole conversation when it does not end with the recent turn", async () => {
    const typed = `${transcript}\n\n--- ME ---\nI built a pipeline.`;
    await (await POST(request({ flag: "copilot", prompt: typed, recent: "Tell me about a project you built." }))).text();
    const main = groqCalls[groqCalls.length - 1].messages[1].content;
    expect(main).toContain("Whole interview conversation so far:\n");
    expect(main).toContain("I built a pipeline.");
  });

  it("summaries still include the recent turn", async () => {
    await (await POST(request({ flag: "summerizer", prompt: transcript, recent: "Tell me about a project you built." }))).text();
    expect(groqCalls[0].messages[1].content).toContain("Tell me about a project you built.");
  });
});

describe("usage report", () => {
  it("sends what the answer used with its sources: tokens per request, search and the minute's budget", async () => {
    mainUsage = { prompt_tokens: 7000, completion_tokens: 600, prompt_tokens_details: { cached_tokens: 4000 } };
    retrieval.mockResolvedValue({ recent: ask.recent, question: ask.recent, context: "x", citations: [], sourceKind: "web", usage: { embedTokens: 40, webSearches: 1 } });
    recordRateHeaders(KEYS["x-groq-key"], "openai/gpt-oss-120b", rateHeaders(250_000, 200_000));
    const [, block] = (await (await POST(request(ask))).text()).split("\n\n---SOURCES---\n");
    const { usage } = JSON.parse(block);
    expect(usage.groq).toEqual([{ model: "openai/gpt-oss-120b", part: "answer", prompt: 7000, cached: 4000, completion: 600 }]);
    expect(usage).toMatchObject({ embedTokens: 40, webSearches: 1 });
    expect(usage.limits["openai/gpt-oss-120b"].limit).toBe(250_000);
  });

  it("still reports usage when the answer fails", async () => {
    mainFailure = { status: 500 };
    const text = await (await POST(request(ask))).text();
    expect(text).toContain("⚠️");
    expect(JSON.parse(text.split("\n\n---SOURCES---\n")[1]).type).toBe("usage");
  });
});

describe("prompt caching report", () => {
  it("logs how many prompt tokens Groq reused from its cache", async () => {
    mainUsage = { prompt_tokens: 4000, completion_tokens: 300, total_tokens: 4300, prompt_tokens_details: { cached_tokens: 3000 } };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await (await POST(request(ask))).text();
    const line = log.mock.calls.map(c => String(c[0])).find(l => l.includes("first token"));
    log.mockRestore();
    expect(line).toContain("4,000 prompt tokens, 3,000 reused (75%)");
  });

  it("says so when Groq reports no usage", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await (await POST(request(ask))).text();
    const line = log.mock.calls.map(c => String(c[0])).find(l => l.includes("first token"));
    log.mockRestore();
    expect(line).toContain("usage not reported");
  });
});
