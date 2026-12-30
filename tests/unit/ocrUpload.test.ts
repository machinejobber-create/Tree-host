import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractDocumentText, parseOcrPages } from "@/lib/documentText";

const files = path.join(__dirname, "..", "e2e", "files");
const pdf = (name: string) => new File([fs.readFileSync(path.join(files, name))], name, { type: "application/pdf" });

describe("scanned pages read by OCR before upload", () => {
  it("explains that a PDF without any text is scanned", async () => {
    await expect(extractDocumentText(pdf("scanned-resume.pdf"))).rejects.toThrow(/scanned images/);
  });

  it("uses the OCR text for a page without text of its own", async () => {
    const doc = await extractDocumentText(pdf("scanned-resume.pdf"), { 1: "SCANNED RESUME\nKubernetes migration at Northwind" });
    expect(doc.pages[0]).toBe("SCANNED RESUME\nKubernetes migration at Northwind");
    expect(doc.ocrPages).toEqual([1]);
    expect(doc.imagePages).toEqual([]);
  });

  it("never replaces a page that has its own text", async () => {
    const doc = await extractDocumentText(pdf("text-resume.pdf"), { 1: "Something else entirely" });
    expect(doc.pages[0]).toContain("Jane Doe - Senior Engineer at Acme Corp");
    expect(doc.ocrPages).toEqual([]);
  });

  it("accepts only page numbers with text from the form", () => {
    expect(parseOcrPages(JSON.stringify({ 1: " text ", 2: "", x: "y", "-1": "z", 3: 5 }))).toEqual({ 1: "text" });
    expect(parseOcrPages("not json")).toEqual({});
    expect(parseOcrPages(null)).toEqual({});
  });
});
