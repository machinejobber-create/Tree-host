import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { missingCaptionSetting, splitCaption, openCaptionSession, testSherpaServer, type CaptionHandlers } from "@/lib/captions";

// Minimal stand-in for the browser WebSocket: records what the client sends and lets
// each test play the server's side.
class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  binaryType = "blob";
  sent: unknown[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { reason?: string }) => void) | null = null;
  constructor(public url: string, public protocols?: string[]) { FakeWebSocket.instances.push(this); }
  send(data: unknown) { this.sent.push(data); }
  close() { this.closed = true; }
  // Server side:
  open() { this.readyState = 1; this.onopen?.(); }
  message(data: unknown) { this.onmessage?.({ data: typeof data === "string" ? data : JSON.stringify(data) }); }
  drop(reason = "") { this.readyState = 3; this.onclose?.({ reason }); }
}

const config = { deepgramKey: "dg-key-123456", assemblyaiKey: "aai-key-123456", sherpaUrl: "ws://localhost:6006" };

function handlers() {
  const finals: string[] = [];
  const interims: string[] = [];
  const closes: { opened: boolean; reason?: string }[] = [];
  const h: CaptionHandlers = {
    onOpen: vi.fn(),
    onTranscript: (text, isFinal) => (isFinal ? finals : interims).push(text),
    onClose: info => closes.push(info),
  };
  return { h, finals, interims, closes };
}

const socket = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("missingCaptionSetting", () => {
  it("names what the chosen provider still needs", () => {
    const none = { deepgramKey: "", assemblyaiKey: "", sherpaUrl: "" };
    expect(missingCaptionSetting("deepgram", none)).toBe("Deepgram API key");
    expect(missingCaptionSetting("assemblyai", none)).toBe("AssemblyAI API key");
    expect(missingCaptionSetting("sherpa", none)).toBe("Sherpa-ONNX server address");
    expect(missingCaptionSetting("sherpa", { ...none, sherpaUrl: "wss://box:6006" })).toBeNull();
  });
});

describe("Deepgram", () => {
  it("connects with the key as a subprotocol and 16 kHz linear PCM", async () => {
    const { h } = handlers();
    await openCaptionSession("deepgram", config, {}, h);
    expect(socket().protocols).toEqual(["token", "dg-key-123456"]);
    expect(socket().url).toContain("encoding=linear16");
    expect(socket().url).toContain("sample_rate=16000");
  });

  it("reports interim and final results and sends audio as 16-bit PCM", async () => {
    const { h, finals, interims } = handlers();
    const session = await openCaptionSession("deepgram", config, {}, h);
    socket().open();
    session.send(new Float32Array(1600));
    expect((socket().sent[0] as ArrayBuffer).byteLength).toBe(3200);
    socket().message({ type: "Results", is_final: false, channel: { alternatives: [{ transcript: "Tell me" }] } });
    socket().message({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: "Tell me about yourself." }] } });
    socket().message({ type: "Metadata" });
    expect(interims).toEqual(["Tell me"]);
    expect(finals).toEqual(["Tell me about yourself."]);
  });

  it("reports a connection that never opened (wrong key)", async () => {
    const { h, closes } = handlers();
    await openCaptionSession("deepgram", config, {}, h);
    socket().drop();
    expect(closes).toEqual([{ opened: false, reason: undefined }]);
  });

  it("closes politely without reporting a drop", async () => {
    const { h, closes } = handlers();
    const session = await openCaptionSession("deepgram", config, {}, h);
    socket().open();
    session.close();
    expect(socket().sent).toContain(JSON.stringify({ type: "CloseStream" }));
    socket().drop();
    expect(closes).toEqual([]);
  });
});

describe("AssemblyAI", () => {
  const turn = (order: number, transcript: string, extra: Record<string, unknown> = {}) =>
    ({ type: "Turn", turn_order: order, transcript, end_of_turn: false, turn_is_formatted: false, ...extra });

  async function openAssembly() {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ token: "temp-token" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = handlers();
    const session = await openCaptionSession("assemblyai", config, { "x-assemblyai-key": "aai-key-123456" }, result.h);
    socket().open();
    return { ...result, session, fetchMock };
  }

  it("gets a temporary token from the app's server and connects with it", async () => {
    const { fetchMock } = await openAssembly();
    expect(fetchMock).toHaveBeenCalledWith("/api/captions/token", expect.objectContaining({ method: "POST", headers: { "x-assemblyai-key": "aai-key-123456" } }));
    expect(socket().url).toContain("token=temp-token");
    expect(socket().url).toContain("encoding=pcm_s16le");
  });

  it("emits a formatted end of turn once", async () => {
    const { finals, interims } = await openAssembly();
    socket().message(turn(0, "tell me about"));
    socket().message(turn(0, "Tell me about yourself.", { end_of_turn: true, turn_is_formatted: true }));
    socket().message(turn(0, "Tell me about yourself.", { end_of_turn: true, turn_is_formatted: true }));
    expect(interims).toEqual(["tell me about"]);
    expect(finals).toEqual(["Tell me about yourself."]);
  });

  it("prefers the formatted text when it follows an unformatted end of turn", async () => {
    const { finals } = await openAssembly();
    socket().message(turn(0, "what is your name", { end_of_turn: true, turn_is_formatted: false }));
    socket().message(turn(0, "What is your name?", { end_of_turn: true, turn_is_formatted: true }));
    vi.advanceTimersByTime(2000);
    expect(finals).toEqual(["What is your name?"]);
  });

  it("still emits an ended turn when no formatted version arrives", async () => {
    const { finals } = await openAssembly();
    socket().message(turn(0, "what is your name", { end_of_turn: true, turn_is_formatted: false }));
    expect(finals).toEqual([]);
    vi.advanceTimersByTime(1500);
    expect(finals).toEqual(["What is your name"]);
  });

  it("emits whole sentences during long speech, never a sentence cut in two", async () => {
    const { finals, interims } = await openAssembly();
    // Two finished sentences, then one still being spoken; all but the last two words settled.
    const text = "So we proceeded with the data driven change. It raised quality by twenty percent. Then we rolled it out to".split(" ");
    const words = text.map((w, i) => ({ text: w, word_is_final: i < text.length - 2 }));
    socket().message(turn(0, text.join(" "), { words }));
    expect(finals).toEqual(["So we proceeded with the data driven change. It raised quality by twenty percent."]);
    // The unfinished sentence streams as live (interim) text.
    expect(interims[interims.length - 1]).toBe("Then we rolled it out to");
    socket().message(turn(0, [...text, "everyone."].join(" "), { end_of_turn: true, turn_is_formatted: true }));
    expect(finals[1]).toBe("Then we rolled it out to everyone.");
  });

  it("cuts a long run-on without any sentence end, at a comma", async () => {
    const { finals } = await openAssembly();
    const text = Array.from({ length: 45 }, (_, i) => (i === 29 ? `w${i},` : `w${i}`));
    const words = text.map((w, i) => ({ text: w, word_is_final: i < 44 }));
    socket().message(turn(0, text.join(" "), { words }));
    expect(finals).toEqual([["W0", ...text.slice(1, 30)].join(" ")]);
  });

  it("settles the previous turn when a new one starts", async () => {
    const { finals } = await openAssembly();
    socket().message(turn(0, "first question", { end_of_turn: true, turn_is_formatted: false }));
    socket().message(turn(1, "second"));
    expect(finals).toEqual(["First question"]);
  });

  it("ends the session (and its billing) on close", async () => {
    const { session } = await openAssembly();
    session.close();
    expect(socket().sent).toContain(JSON.stringify({ type: "Terminate" }));
  });

  it("fails with the server's message when the token is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "AssemblyAI rejected the API key." }), { status: 401 })));
    await expect(openCaptionSession("assemblyai", config, {}, handlers().h)).rejects.toThrow("AssemblyAI rejected the API key.");
  });
});

describe("Sherpa-ONNX", () => {
  it("sends float32 audio and finalizes a segment when the next one starts", async () => {
    const { h, finals, interims } = handlers();
    const session = await openCaptionSession("sherpa", config, {}, h);
    expect(socket().url).toBe("ws://localhost:6006");
    socket().open();
    session.send(new Float32Array(1600));
    expect((socket().sent[0] as ArrayBuffer).byteLength).toBe(6400);
    socket().message({ text: "TELL ME ABOUT", segment: 0 });
    socket().message({ text: "TELL ME ABOUT YOURSELF", segment: 0 });
    socket().message({ text: "I", segment: 1 });
    expect(interims[0]).toBe("Tell me about");
    // Sentence case, and a question mark so question detection can see the question.
    expect(finals).toEqual(["Tell me about yourself?"]);
  });

  it("uses is_final from the C++ server and adds a full stop to statements", async () => {
    const { h, finals } = handlers();
    await openCaptionSession("sherpa", config, {}, h);
    socket().open();
    socket().message({ text: "I'M READY WHEN YOU ARE", segment: 0, is_final: true });
    socket().message("Done!");
    expect(finals).toEqual(["I'm ready when you are."]);
  });

  it("finalizes the last segment when the server closes", async () => {
    const { h, finals } = handlers();
    await openCaptionSession("sherpa", config, {}, h);
    socket().open();
    socket().message({ text: "THANK YOU", segment: 3 });
    socket().drop();
    expect(finals).toEqual(["Thank you."]);
  });

  it("sends Done when closing", async () => {
    const { h } = handlers();
    const session = await openCaptionSession("sherpa", config, {}, h);
    socket().open();
    session.close();
    expect(socket().sent).toContain("Done");
  });

  it("tests whether a server answers", async () => {
    const reachable = testSherpaServer("ws://localhost:6006");
    socket().open();
    await expect(reachable).resolves.toBe(true);
    const unreachable = testSherpaServer("ws://localhost:6007");
    socket().onerror?.();
    await expect(unreachable).resolves.toBe(false);
  });
});

describe("splitCaption", () => {
  it("keeps up to 3 sentences together and splits longer captions", () => {
    expect(splitCaption("One here. Two here. Three here.")).toEqual(["One here. Two here. Three here."]);
    expect(splitCaption("A one. B two? C three! D four. E five.")).toEqual(["A one. B two? C three!", "D four. E five."]);
  });
  it("does not split on abbreviations followed by lowercase", () => {
    expect(splitCaption("Use tools e.g. hammers. Then rest. Then go. Then stop.")).toHaveLength(2);
  });
  it("also breaks a run of sentences by word count", () => {
    const sentence = (n: number) => `Sentence ${"word ".repeat(19)}${n}.`; // 21 words
    expect(splitCaption(`${sentence(1)} ${sentence(2)} ${sentence(3)}`)).toEqual([sentence(1), sentence(2), sentence(3)]);
  });
  it("cuts a very long single sentence at a comma", () => {
    const text = `${Array.from({ length: 30 }, (_, i) => `a${i}`).join(" ")}, ${Array.from({ length: 30 }, (_, i) => `b${i}`).join(" ")}.`;
    const parts = splitCaption(text);
    expect(parts).toHaveLength(2);
    expect(parts[0].endsWith("a29,")).toBe(true);
  });
});

describe("long live captions", () => {
  it("shows finished pieces of an interim caption as their own captions, without repeats", async () => {
    const { h, finals, interims } = handlers();
    await openCaptionSession("deepgram", config, {}, h);
    socket().open();
    const s = (n: number) => `Sentence number ${n} has some words in it right now.`; // 10 words
    const long = [1, 2, 3, 4, 5, 6, 7, 8].map(s).join(" ");
    socket().message({ type: "Results", is_final: false, channel: { alternatives: [{ transcript: long }] } });
    expect(finals.length).toBeGreaterThan(0);
    expect(interims[interims.length - 1]).toBeTruthy();
    socket().message({ type: "Results", is_final: true, channel: { alternatives: [{ transcript: long }] } });
    expect(finals.join(" ")).toBe(long);
    expect(finals.every(f => f.split(" ").length <= 40)).toBe(true);
  });
});
