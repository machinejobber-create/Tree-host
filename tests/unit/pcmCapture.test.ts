import { describe, expect, it } from "vitest";
import { toPcm16 } from "@/lib/pcmCapture";

describe("toPcm16", () => {
  it("converts float samples to clamped 16-bit little-endian PCM", () => {
    const view = new DataView(toPcm16(new Float32Array([0, 1, -1, 0.5, 2, -2])));
    expect(view.byteLength).toBe(12);
    expect([0, 1, 2, 3, 4, 5].map(i => view.getInt16(i * 2, true))).toEqual([0, 32767, -32768, 16383, 32767, -32768]);
  });
});
