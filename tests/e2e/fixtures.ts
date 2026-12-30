import { applyReport, dayKey, emptyDay, emptyStore } from "../../lib/usageTotals";
import { normalizeText } from "../../lib/studyFacts";
import type { UsageReport } from "../../lib/usageReport";
import { test as base, expect, type Page, type WebSocketRoute } from "@playwright/test";

// Shared mocks for the browser tests. Each test gets a fresh browser profile
// (empty localStorage and IndexedDB), like a new customer.

export const TEST_KEYS = {
  groq: "gsk_e2e_test_key",
  captionProvider: "deepgram",
  deepgram: "dg_e2e_test_key",
  assemblyai: "",
  sherpaUrl: "ws://localhost:6006",
  pinecone: "pc_e2e_test_key",
  pineconeIndex: "interview-docs",
  tavily: "",
};

/** Starts the app with these keys already in Settings (skips onboarding). */
export async function withKeys(page: Page, keys: Partial<typeof TEST_KEYS> = TEST_KEYS) {
  await page.addInitScript(saved => {
    if (!localStorage.getItem("apiKeys")) localStorage.setItem("apiKeys", JSON.stringify(saved));
  }, keys);
}

/**
 * Stands in for the desktop app (electron/): its bridge, and its capture of the computer's
 * sound as a tone with a blank video (the app drops the video).
 */
async function fakeScreenShare(page: Page, computer: Computer) {
  await page.exposeFunction("fixtureDesktopKeys", (action: string, settings?: Record<string, string>) => {
    if (action === "save" && settings) computer.keys = settings;
    if (action === "clear") computer.keys = null;
    return computer.keys;
  });
  await page.addInitScript(() => {
    const state = { alwaysOnTop: false, stealth: false, preserveFocus: false, hidden: false };
    const subscribers = new Set<(next: typeof state) => void>();
    Object.defineProperty(window, "interviewDesktop", { value: {
      isDesktop: true, platform: "win32", keys: Reflect.get(window, "fixtureDesktopKeys"),
      getWindowState: async () => state,
      setWindowState: async (changes: Partial<typeof state>) => {
        Object.assign(state, changes);
        subscribers.forEach(notify => notify({ ...state }));
        return { ...state };
      },
      onWindowState: (notify: (next: typeof state) => void) => {
        subscribers.add(notify);
        return () => subscribers.delete(notify);
      },
    } });
    navigator.mediaDevices.getDisplayMedia = async () => {
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const destination = audio.createMediaStreamDestination();
      tone.connect(destination);
      tone.start();
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      canvas.getContext("2d")!.fillRect(0, 0, 320, 180);
      const video = canvas.captureStream(5);
      return new MediaStream([...video.getVideoTracks(), ...destination.stream.getAudioTracks()]);
    };
  });
}

export interface CompletionCall {
  body: Record<string, any>;
  headers: Record<string, string>;
}

/** The app's data folder on "this computer", in memory; several browser profiles can share one. */
export interface Computer {
  sessions: Map<string, Record<string, any>>;
  keys: Record<string, string> | null;
}

export const newComputer = (): Computer => ({ sessions: new Map(), keys: null });

async function mockComputer(page: Page, computer: Computer) {
  await page.route("**/api/store/status", route => route.fulfill({ json: { local: true } }));
  await page.route("**/api/store/keys", async route => {
    const method = route.request().method();
    if (method === "PUT") computer.keys = route.request().postDataJSON();
    if (method === "DELETE") computer.keys = null;
    await route.fulfill({ json: method === "GET" ? { keys: computer.keys } : { ok: true } });
  });
  await page.route("**/api/store/sessions**", async route => {
    const request = route.request();
    const id = new URL(request.url()).searchParams.get("id");
    if (request.method() === "PUT") {
      const session = request.postDataJSON();
      computer.sessions.set(session.id, session);
      return route.fulfill({ json: { session } });
    }
    if (request.method() === "DELETE") {
      computer.sessions.delete(id!);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: id ? { session: computer.sessions.get(id) ?? null } : { sessions: Array.from(computer.sessions.values()) } });
  });
}

export interface Mocks {
  computer: Computer;
  completions: CompletionCall[];
  // The mocked Deepgram connection, once the app opens it.
  deepgram: () => Promise<WebSocketRoute>;
  documents: Map<string, { filename: string; chunks: number }[]>;
  studies: { namespace: string; prompt: string; exclude: string[] }[];
  // Each upload: the file name and the text of scanned pages read in the page (form field "ocr").
  uploads: { filename: string; ocr: Record<string, string> | null }[];
}

/** Sends a Deepgram result as if the interviewer said `text`. */
export function caption(ws: WebSocketRoute, text: string, isFinal: boolean) {
  ws.send(JSON.stringify({ type: "Results", is_final: isFinal, channel: { alternatives: [{ transcript: text }] } }));
}

export const OPENER = "Great question, here is my approach.";
export const ANSWER = "I built a data pipeline that cleaned messy data and cut processing time.";
export const MORE = "To go deeper, I would add monitoring and automated tests.";
// What each mocked answer reports it used (first sentence on gpt-oss-20b, the rest on 120b).
export const ANSWER_USAGE: UsageReport = {
  groq: [
    { model: "openai/gpt-oss-20b", part: "first", prompt: 5000, cached: 0, completion: 100 },
    { model: "openai/gpt-oss-120b", part: "answer", prompt: 7000, cached: 3000, completion: 600 },
  ],
  embedTokens: 50,
  webSearches: 1,
  limits: {
    "openai/gpt-oss-120b": { left: 1200, limit: 8000, requestsLeft: 950, requestsLimit: 1000, requestsResetMs: 3_600_000 },
    "openai/gpt-oss-20b": { left: 2900, limit: 8000, requestsLeft: 990, requestsLimit: 1000, requestsResetMs: 600_000 },
  },
};

async function mockApis(page: Page, computer: Computer): Promise<Mocks> {
  await mockComputer(page, computer);
  const usage = emptyStore();
  await page.route("**/api/store/usage", route => route.fulfill({ json: usage }));
  const completions: CompletionCall[] = [];
  const documents = new Map<string, { filename: string; chunks: number }[]>();
  const studies: { namespace: string; prompt: string; exclude: string[] }[] = [];
  const uploads: Mocks["uploads"] = [];
  let resolveDeepgram: (ws: WebSocketRoute) => void;
  const deepgramReady = new Promise<WebSocketRoute>(resolve => { resolveDeepgram = resolve; });

  await page.routeWebSocket(/api\.deepgram\.com/, ws => {
    // Mocked server: accepts audio, sends nothing until a test calls caption().
    ws.onMessage(() => {});
    resolveDeepgram(ws);
  });

  await page.route("**/api/completion", async route => {
    const body = route.request().postDataJSON();
    if (body.prefetch) return route.fulfill({ status: 204 });
    if (body.flag === "copilot") applyReport(usage, usage.days[dayKey()] ??= emptyDay(), ANSWER_USAGE, true);
    completions.push({ body, headers: route.request().headers() });
    const text = body.previousAnswer
      ? MORE
      : body.flag === "summerizer"
        ? "## Summary\nThe interviewer asked about projects."
        : `${OPENER}\n\n${ANSWER}`;
    const sources = body.flag === "copilot"
      ? `\n\n---SOURCES---\n${JSON.stringify({ type: "citations", citations: [], extractedQuestion: body.recent || "the question", usage: ANSWER_USAGE })}`
      : "";
    await route.fulfill({ status: 200, contentType: "text/plain; charset=utf-8", body: text + sources });
  });

  await page.route("**/api/keys/test", route => route.fulfill({ json: { ok: true, message: "Working." } }));

  // Documents per session namespace, like separate Pinecone namespaces.
  await page.route("**/api/pdf**", async route => {
    const request = route.request();
    const namespace = request.headers()["x-session-namespace"] ?? "";
    const list = documents.get(namespace) ?? [];
    const url = new URL(request.url());
    if (request.method() === "GET") return route.fulfill({ json: { documents: list } });
    if (request.method() === "POST") {
      const body = request.postDataBuffer()?.toString("utf8") ?? "";
      const filename = /filename="([^"]+)"/.exec(body)?.[1] ?? "file.txt";
      const ocr = /name="ocr"\r?\n\r?\n([\s\S]*?)\r?\n--/.exec(body)?.[1];
      uploads.push({ filename, ocr: ocr ? JSON.parse(ocr) : null });
      documents.set(namespace, [...list.filter(d => d.filename !== filename), { filename, chunks: 2 }]);
      return route.fulfill({ json: { message: "ok", filename, chunks: 2 } });
    }
    if (url.searchParams.get("all") === "1") documents.delete(namespace);
    else documents.set(namespace, list.filter(d => d.filename !== url.searchParams.get("filename")));
    return route.fulfill({ json: { message: "Deleted", removed: 2 } });
  });

  // The study: a profile naming exactly what was "read", so tests can check it is used.
  await page.route("**/api/knowledge/study", async route => {
    const namespace = route.request().headers()["x-session-namespace"] ?? "";
    const prompt = route.request().postDataJSON().prompt ?? "";
    const exclude: string[] = route.request().postDataJSON().exclude ?? [];
    studies.push({ namespace, prompt, exclude });
    const docs = documents.get(namespace) ?? [];
    // One checked fact per document; facts the candidate removed are left out.
    const allFacts = docs.map((d, i) => ({ id: `F${i + 1}`, file: d.filename, kind: "role", about: "Northwind", text: `Engineer at Northwind (${d.filename}).`, quote: "Engineer at Northwind" }));
    const facts = allFacts.filter(f => !exclude.includes(normalizeText(f.text)));
    const lines = [
      { type: "progress", step: "Reading your documents", done: 0, total: 1 },
      { type: "result",
        profile: `## About the candidate\n- Studied ${docs.map(d => d.filename).join(", ") || "no documents"}.\n\n## Instructions for answers\n- ${prompt || "Nothing in the material."}`,
        model: "openai/gpt-oss-120b",
        studiedAt: new Date().toISOString(),
        readMs: 300,
        studyMs: 1200,
        documents: docs.map(d => ({ ...d, chars: 1000, usedChars: 1000, parts: 1, source: "computer" })),
        promptChars: prompt.length,
        facts,
        stories: facts.length ? [{ title: "Northwind pipeline", situation: "Data was messy.", task: "Clean it.", action: "I built a pipeline.", result: "Processing got faster.", facts: ["F1"] }] : [],
        fit: [{ requirement: "Experience with data pipelines.", status: facts.length ? "strong" : "gap", evidence: facts.length ? "Built a pipeline at Northwind." : "", facts: facts.length ? ["F1"] : [] }],
        factCheck: { kept: facts.length, dropped: 1, unchecked: 0, removed: allFacts.length - facts.length },
        removedFacts: exclude,
      },
    ];
    await route.fulfill({ contentType: "application/x-ndjson", body: lines.map(line => JSON.stringify(line)).join("\n") });
  });

  return { computer, completions, deepgram: () => deepgramReady, documents, studies, uploads };
}

export const test = base.extend<{ mocks: Mocks }>({
  // Automatic: installed before every test and hook, so no page ever reaches the real
  // services or the real screen-share prompt.
  mocks: [async ({ page }, use) => {
    await use(await setUpPage(page));
  }, { auto: true }],
});

export { expect };

/** Fake screen sharing and mocked services for a page; pass a computer to share it with another profile. */
export async function setUpPage(page: Page, computer: Computer = newComputer()): Promise<Mocks> {
  await fakeScreenShare(page, computer);
  return mockApis(page, computer);
}

/** Clicks a sidebar item. */
export async function nav(page: Page, name: "Interview" | "Dashboard" | "Settings") {
  // Settings may carry a "!" badge, so match the start of the name.
  await page.locator("aside").getByRole("button", { name: new RegExp(`^${name}`) }).click();
}
