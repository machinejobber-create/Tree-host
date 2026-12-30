import { afterEach, describe, expect, it, vi } from "vitest";
import { TranscriptionManager } from "@/lib/transcriptionManager";

afterEach(() => vi.useRealTimers());

describe("TranscriptionManager", () => {
  it("adds final captions and ignores interim or very short ones", () => {
    const manager = new TranscriptionManager();
    expect(manager.shouldAddTranscript("Tell me about yourself.", true)).toBe(true);
    expect(manager.shouldAddTranscript("partial words", false)).toBe(false);
    expect(manager.shouldAddTranscript("ok", true)).toBe(false);
    expect(manager.getMessages().map(m => m.text)).toEqual(["Tell me about yourself."]);
  });

  it("keeps captions that arrive in quick succession", () => {
    const manager = new TranscriptionManager();
    expect(manager.shouldAddTranscript("First part of the question.", true)).toBe(true);
    expect(manager.shouldAddTranscript("Second part of the question.", true)).toBe(true);
    // Both kept, in one bubble: they continue the same speaker.
    expect(manager.getMessages().map(m => m.text)).toEqual(["First part of the question. Second part of the question."]);
  });

  it("drops an immediate repeat of the previous caption, but not a later one", () => {
    vi.useFakeTimers();
    const manager = new TranscriptionManager();
    expect(manager.shouldAddTranscript("Can you hear me?", true)).toBe(true);
    expect(manager.shouldAddTranscript("can you  hear me?", true)).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(manager.shouldAddTranscript("Can you hear me?", true)).toBe(true);
  });

  it("loads a saved session's captions and resets", () => {
    const manager = new TranscriptionManager();
    manager.load([
      { id: "1", text: "Saved caption", timestamp: new Date().toISOString(), speaker: "external" },
      { id: "2", text: "interim", timestamp: new Date().toISOString(), speaker: "external", isInterim: true },
    ]);
    expect(manager.getMessages().map(m => m.text)).toEqual(["Saved caption"]);
    manager.reset();
    expect(manager.getMessages()).toEqual([]);
  });

  it("formats captions with a timestamp", () => {
    expect(new TranscriptionManager().formatWithTimestamp("Hi")).toMatch(/^ \[.+\] Hi$/);
  });
});

describe("bubbles that continue", () => {
  afterEach(() => vi.useRealTimers());

  it("joins a sentence split by a pause into one bubble of the same speaker", () => {
    vi.useFakeTimers({ now: new Date("2026-11-30T10:00:00Z") });
    const manager = new TranscriptionManager();
    manager.shouldAddTranscript("So we proceeded.", true, "user");
    vi.advanceTimersByTime(2_000);
    manager.shouldAddTranscript("Um, with the data-driven change.", true, "user");
    expect(manager.getMessages().map(m => m.text)).toEqual(["So we proceeded. Um, with the data-driven change."]);
  });

  it("starts a new bubble for another speaker, after a question, or after a long pause", () => {
    vi.useFakeTimers({ now: new Date("2026-11-30T10:00:00Z") });
    const manager = new TranscriptionManager();
    manager.shouldAddTranscript("Tell me about a recent project?", true, "external");
    vi.advanceTimersByTime(1_000);
    manager.shouldAddTranscript("And what was hard about it.", true, "external");
    vi.advanceTimersByTime(1_000);
    manager.shouldAddTranscript("Sure, I built a rental platform.", true, "user");
    vi.advanceTimersByTime(10_000);
    manager.shouldAddTranscript("It used LangGraph agents.", true, "user");
    expect(manager.getMessages().map(m => m.text)).toEqual([
      "Tell me about a recent project?",
      "And what was hard about it.",
      "Sure, I built a rental platform.",
      "It used LangGraph agents.",
    ]);
  });
});
