import { describe, expect, it } from "vitest";
import { EchoFilter } from "@/lib/desktop";
import { rms } from "@/lib/captionChannel";
import { findLastQuestion, speakerLabelFor } from "@/lib/questionDetection";

describe("EchoFilter", () => {
  it("drops microphone captions that repeat what the computer just played", () => {
    const echo = new EchoFilter();
    echo.heard("Tell me about a project you built recently.", 1_000);
    expect(echo.isEcho("tell me about a project you built", 2_000)).toBe(true);
    expect(echo.isEcho("I built a payments service in Go last year", 2_000)).toBe(false);
  });

  it("forgets after a few seconds, and never drops short replies", () => {
    const echo = new EchoFilter();
    echo.heard("Did you use Kafka for the event pipeline?", 0);
    expect(echo.isEcho("Yes I did", 1_000)).toBe(false);
    expect(echo.isEcho("did you use Kafka for the event pipeline", 20_000)).toBe(false);
  });
});

describe("speakerLabelFor", () => {
  it("adds no labels while only the computer's sound is captioned", () => {
    expect(speakerLabelFor("", "interviewer")).toBe("");
    expect(speakerLabelFor(" [10:00:00 AM] Hello.", "interviewer")).toBe("");
  });

  it("marks microphone captions as ME and the next interviewer caption again", () => {
    let transcript = " [10:00:00 AM] Tell me about yourself?";
    transcript += speakerLabelFor(transcript, "me") + " [10:00:05 AM] What would you like to know?";
    expect(transcript).toContain("--- ME ---");
    expect(speakerLabelFor(transcript, "me")).toBe("");
    // The candidate's own question never triggers an answer.
    expect(findLastQuestion(transcript)).toBeNull();
    transcript += speakerLabelFor(transcript, "interviewer") + " [10:00:09 AM] How do you handle conflict?";
    expect(findLastQuestion(transcript)).toBe("How do you handle conflict?");
  });
});

describe("rms", () => {
  it("measures loudness", () => {
    expect(rms(new Float32Array(1600))).toBe(0);
    expect(rms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(rms(new Float32Array(0))).toBe(0);
  });
});
