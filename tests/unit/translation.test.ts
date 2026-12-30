import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TRANSLATION_LANGUAGES, TranslationQueue, answerLines, splitSentences, noKeyMessage, prepareTranslator, resetTranslators,
  saveTranslationLanguage, savedTranslationLanguage, translatorStatus, type Translating,
} from "@/lib/translation";

/** A translator whose translations finish only when the test says so. */
function controlledTranslator() {
  const calls: { text: string; finish: (result?: string) => void; fail: () => void }[] = [];
  const translator: Translating = {
    translate: text => new Promise<string>((resolve, reject) => {
      calls.push({ text, finish: result => resolve(result ?? `[es] ${text}`), fail: () => reject(new Error("failed")) });
    }),
  };
  return { translator, calls };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("translation languages", () => {
  it("offers 20 languages with unique codes", () => {
    expect(TRANSLATION_LANGUAGES).toHaveLength(20);
    expect(new Set(TRANSLATION_LANGUAGES.map(l => l.code)).size).toBe(20);
    expect(TRANSLATION_LANGUAGES.find(l => l.code === "ar")?.rtl).toBe(true);
  });
});

describe("TranslationQueue", () => {
  it("translates one caption at a time, newest first, and each text only once", async () => {
    const { translator, calls } = controlledTranslator();
    const done: string[] = [];
    const queue = new TranslationQueue(translator, (text, translation) => done.push(`${text} => ${translation}`));

    queue.request(["one", "two", "three"]);
    queue.request(["one", "two", "three"]);
    expect(calls.map(c => c.text)).toEqual(["three"]);

    calls[0].finish();
    await flush();
    expect(calls.map(c => c.text)).toEqual(["three", "two"]);
    // A newer caption arriving meanwhile jumps ahead of the older ones.
    queue.request(["one", "two", "three", "four"]);
    calls[1].finish();
    await flush();
    expect(calls[2].text).toBe("four");
    calls[2].finish();
    await flush();
    calls[3].finish();
    await flush();

    expect(calls.map(c => c.text)).toEqual(["three", "two", "four", "one"]);
    expect(done).toEqual(["three => [es] three", "two => [es] two", "four => [es] four", "one => [es] one"]);
    expect(queue.get("two")).toBe("[es] two");
  });

  it("keeps going after a failed caption and does not retry it", async () => {
    const { translator, calls } = controlledTranslator();
    const queue = new TranslationQueue(translator, () => {});
    queue.request(["good", "bad"]);
    calls[0].fail();
    await flush();
    calls[1].finish();
    await flush();
    expect(queue.get("bad")).toBe("");
    expect(queue.get("good")).toBe("[es] good");
    queue.request(["good", "bad"]);
    expect(calls).toHaveLength(2);
  });

  it("stops translating when stopped", async () => {
    const { translator, calls } = controlledTranslator();
    const onTranslated = vi.fn();
    const queue = new TranslationQueue(translator, onTranslated);
    queue.request(["a", "b"]);
    queue.stop();
    calls[0].finish();
    await flush();
    expect(onTranslated).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });
});

describe("the translator", () => {
  beforeEach(() => resetTranslators());
  afterEach(() => vi.unstubAllGlobals());

  /** The Groq key in Settings, and /api/translate answering. */
  function groqServer(key = "gsk_test_key_123") {
    vi.stubGlobal("localStorage", { getItem: (name: string) => (name === "apiKeys" ? JSON.stringify({ groq: key }) : null) });
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const { texts } = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ translations: texts.map((text: string) => `[llm] ${text}`) }));
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("translates with the LLM on Groq, several texts per request", async () => {
    const fetchMock = groqServer();
    const translator = await prepareTranslator("ja");
    expect(translatorStatus("ja")).toEqual({ kind: "ready" });
    expect(await translator!.translateMany!(["Hello", "Thanks"])).toEqual(["[llm] Hello", "[llm] Thanks"]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/translate");
    expect((init.headers as Record<string, string>)["x-groq-key"]).toBe("gsk_test_key_123");
    expect(JSON.parse(String(init.body)).target).toBe("ja");
  });

  it("never uses the browser's built-in translator, even when it has the language", async () => {
    const create = vi.fn(async () => ({ translate: async (text: string) => `[chrome] ${text}` }));
    vi.stubGlobal("Translator", { availability: vi.fn(async () => "available"), create });
    groqServer();
    expect(await (await prepareTranslator("fr"))!.translate("Hello")).toBe("[llm] Hello");
    expect(create).not.toHaveBeenCalled();
  });

  it("asks for a Groq key when there is none", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    expect(await prepareTranslator("bn")).toBeNull();
    expect(translatorStatus("bn")).toEqual({ kind: "error", message: noKeyMessage("Bengali") });
  });
});

describe("TranslationQueue with Groq", () => {
  it("translates waiting texts together in one request, the newest first", async () => {
    const batches: string[][] = [];
    let release: () => void = () => {};
    const translator: Translating = {
      translate: async text => text,
      translateMany: texts => {
        batches.push(texts);
        return batches.length === 1
          ? new Promise(resolve => { release = () => resolve(texts.map(text => `[ja] ${text}`)); })
          : Promise.resolve(texts.map(text => `[ja] ${text}`));
      },
    };
    const done: Record<string, string> = {};
    const queue = new TranslationQueue(translator, (text, translation) => { done[text] = translation; });
    queue.request(["one"]);
    queue.request(["one", "two", "three"]);
    release();
    await vi.waitFor(() => expect(Object.keys(done)).toHaveLength(3));
    expect(batches).toEqual([["one"], ["three", "two"]]);
    expect(done).toEqual({ one: "[ja] one", two: "[ja] two", three: "[ja] three" });
  });
});

describe("saved language", () => {
  it("is off without storage and ignores unknown codes", () => {
    expect(savedTranslationLanguage()).toBe("");
    saveTranslationLanguage("xx");
    expect(savedTranslationLanguage()).toBe("");
  });
});

describe("answerLines", () => {
  it("keeps headings, bullets and numbers, and drops emphasis from the text", () => {
    const lines = answerLines("### Summary\n\n- I **built** a `pipeline`\n2. It was fast\n> quoted");
    expect(lines.map(line => [line.prefix, line.text])).toEqual([
      ["### ", "Summary"],
      ["", ""],
      ["- ", "I built a pipeline"],
      ["2. ", "It was fast"],
      ["> ", "quoted"],
    ]);
  });

  it("leaves code blocks untranslated", () => {
    const lines = answerLines("Run it:\n```\nnpm test\n```\nDone");
    expect(lines.map(line => line.text)).toEqual(["Run it:", "", "", "", "Done"]);
    expect(lines[2].original).toBe("npm test");
  });

  it("leaves out the unfinished last line while streaming", () => {
    expect(answerLines("First line\nSecond li", true).map(line => line.text)).toEqual(["First line"]);
    expect(answerLines("First line\nSecond line").map(line => line.text)).toEqual(["First line", "Second line"]);
  });
});

describe("splitSentences", () => {
  it("splits a line into sentences and keeps their Markdown", () => {
    expect(splitSentences("I built a **pipeline**. It cut time by 40%! Why? Because of caching.")).toEqual([
      "I built a **pipeline**.", "It cut time by 40%!", "Why?", "Because of caching.",
    ]);
  });

  it("keeps a single sentence whole", () => {
    expect(splitSentences("Great question, here is my approach.")).toEqual(["Great question, here is my approach."]);
  });
});
