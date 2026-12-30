import { describe, expect, it } from "vitest";
import { SpeakerTracker } from "@/lib/speakerAttribution";

/** Feeds 100 ms loudness samples for both sources from `from` to `to` (ms). */
function feed(tracker: SpeakerTracker, from: number, to: number, mic: number, system: number) {
  for (let at = from; at < to; at += 100) {
    tracker.micLevel(mic, at);
    tracker.systemLevel(system, at);
  }
}

const ANSWER = "As for the disagreement, my manager wanted to prioritize a quick UI fix";

describe("SpeakerTracker", () => {
  it("gives the caption to Me when the microphone was loud, even if the computer's sound also played the voice back", () => {
    const tracker = new SpeakerTracker();
    // You speak for 5 s: loud in the microphone, and softer in the computer's sound
    // (a headset or call app playing your voice back).
    feed(tracker, 0, 5_000, 0.12, 0.04);
    feed(tracker, 5_000, 6_500, 0.001, 0.001);
    expect(tracker.decide(ANSWER, 6_500).speaker).toBe("me");
  });

  it("gives the caption to the interviewer when the microphone was quiet (headphones)", () => {
    const tracker = new SpeakerTracker();
    feed(tracker, 0, 5_000, 0.002, 0.15);
    feed(tracker, 5_000, 6_500, 0.001, 0.001);
    expect(tracker.decide("Tell me about a time you disagreed with your manager", 6_500).speaker).toBe("interviewer");
  });

  it("gives the caption to the interviewer when the microphone only hears the speakers, softer than they play", () => {
    const tracker = new SpeakerTracker();
    feed(tracker, 0, 5_000, 0.03, 0.2);
    feed(tracker, 5_000, 6_500, 0.001, 0.001);
    expect(tracker.decide("Tell me about a time you disagreed with your manager", 6_500).speaker).toBe("interviewer");
  });

  it("looks only at the time the caption was spoken", () => {
    const tracker = new SpeakerTracker();
    // You spoke a minute ago; the interviewer speaks now.
    feed(tracker, 0, 5_000, 0.12, 0.01);
    feed(tracker, 50_000, 54_000, 0.002, 0.15);
    feed(tracker, 54_000, 55_500, 0.001, 0.001);
    expect(tracker.decide("What would you do differently next time", 55_500).speaker).toBe("interviewer");
  });

  it("keeps a microphone caption as Me when the decision window misses the speech", () => {
    const tracker = new SpeakerTracker();
    // A short reply that ended before the window looked: the microphone seems quiet, and
    // the computer was silent too.
    feed(tracker, 0, 4_000, 0.003, 0.0);
    expect(tracker.decide("Sure", 4_000, "microphone").speaker).toBe("me");
  });

  it("gives a microphone caption to the interviewer when it only heard the speakers", () => {
    const tracker = new SpeakerTracker();
    feed(tracker, 0, 5_000, 0.03, 0.2);
    feed(tracker, 5_000, 6_500, 0.001, 0.001);
    expect(tracker.decide("Tell me about a time you disagreed with your manager", 6_500, "microphone").speaker).toBe("interviewer");
  });

  it("knows nothing without microphone samples", () => {
    const tracker = new SpeakerTracker();
    feed(tracker, 0, 3_000, 0, 0.1);
    tracker.clear();
    expect(tracker.decide("Hello there everyone", 3_000)).toMatchObject({ speaker: "interviewer", micShare: 0 });
  });
});
