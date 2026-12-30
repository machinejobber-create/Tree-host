import { describe, expect, it } from "vitest";
import { materialSignature } from "@/lib/knowledge";
import { splitIntoParts } from "@/lib/knowledgeStudy";

describe("splitIntoParts", () => {
  it("keeps short text in one part", () => {
    expect(splitIntoParts("  Engineer at Northwind.  ", 100)).toEqual(["Engineer at Northwind."]);
    expect(splitIntoParts("   ", 100)).toEqual([]);
  });

  it("covers every character in nearly equal parts, cut at sentence or paragraph ends", () => {
    const sentences = Array.from({ length: 60 }, (_, i) => `Sentence number ${i} about a project.`);
    const text = sentences.join(" ");
    const parts = splitIntoParts(text, 500);
    // Cutting at sentence ends may add one short part at the end.
    expect(parts.length).toBeGreaterThanOrEqual(Math.ceil(text.length / 500));
    expect(parts.length).toBeLessThanOrEqual(Math.ceil(text.length / 500) + 1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(500);
      expect(part.endsWith(".")).toBe(true);
    }
    // Nothing is lost or repeated.
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(text);
  });

  it("splits text without any breaks at the size limit", () => {
    const parts = splitIntoParts("x".repeat(1050), 500);
    expect(parts.map(p => p.length).reduce((a, b) => a + b, 0)).toBe(1050);
    expect(Math.max(...parts.map(p => p.length))).toBeLessThanOrEqual(500);
  });
});

describe("materialSignature", () => {
  it("changes when documents or the prompt change, not when the order does", () => {
    const a = materialSignature([{ filename: "a.pdf", chunks: 2 }, { filename: "b.txt", chunks: 1 }], "prompt");
    expect(materialSignature([{ filename: "b.txt", chunks: 1 }, { filename: "a.pdf", chunks: 2 }], "prompt ")).toBe(a);
    expect(materialSignature([{ filename: "a.pdf", chunks: 3 }, { filename: "b.txt", chunks: 1 }], "prompt")).not.toBe(a);
    expect(materialSignature([{ filename: "a.pdf", chunks: 2 }], "prompt")).not.toBe(a);
    expect(materialSignature([{ filename: "a.pdf", chunks: 2 }, { filename: "b.txt", chunks: 1 }], "other")).not.toBe(a);
  });

  it("changes when the candidate removes or restores a fact, whatever the order", () => {
    const docs = [{ filename: "a.pdf", chunks: 2 }];
    const plain = materialSignature(docs, "p");
    expect(materialSignature(docs, "p", [])).toBe(plain);
    const removed = materialSignature(docs, "p", ["x", "y"]);
    expect(removed).not.toBe(plain);
    expect(materialSignature(docs, "p", ["y", "x"])).toBe(removed);
  });
});
