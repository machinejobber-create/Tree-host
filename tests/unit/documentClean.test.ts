import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanPdfPages, guessDocumentType, htmlToText, imagePages } from "@/lib/retrieval/documentClean";
import { sourceTitle } from "@/lib/retrieval/labels";

describe("Word documents", () => {
  it("keeps headings, bullets and tables", () => {
    const html = "<h1>Jane Doe</h1><p>Platform engineer.</p><h2>Experience</h2><h3>Acme Corp (2020 - 2024)</h3>"
      + "<ul><li>Built billing in Go &amp; Postgres.</li><li>Moved to Kubernetes.</li></ul>"
      + "<table><tr><td><p>Skill</p></td><td><p>Years</p></td></tr><tr><td>Go</td><td>5</td></tr></table>";
    expect(htmlToText(html)).toBe([
      "# Jane Doe", "", "Platform engineer.", "", "# Experience", "", "## Acme Corp (2020 - 2024)", "",
      "- Built billing in Go & Postgres.", "- Moved to Kubernetes.", "Skill | Years", "Go | 5",
    ].join("\n"));
  });
});

describe("PDF pages", () => {
  const page = (n: number, body: string) => `ACME CONFIDENTIAL\n${body}\nPage ${n} of 3`;

  it("removes running headers, footers and page numbers", () => {
    const pages = cleanPdfPages([page(1, "First page text."), page(2, "Second page text."), page(3, "Third page text.")]);
    expect(pages).toEqual(["First page text.", "Second page text.", "Third page text."]);
  });

  it("keeps a line that only appears once, and short documents as they are", () => {
    expect(cleanPdfPages(["Title\nBody", "Other\nBody 2"])).toEqual(["Title\nBody", "Other\nBody 2"]);
  });

  it("rejoins words split across lines", () => {
    expect(cleanPdfPages(["We improved the engin-\neering process.\nCo-\nFounder stays."])).toEqual(["We improved the engineering process.\nCo-\nFounder stays."]);
  });

  it("finds pages without text (scanned images)", () => {
    expect(imagePages(["Real text on this page, plenty of it.", "  \n ", "x"])).toEqual([2, 3]);
  });
});

describe("document type", () => {
  const fixtures = path.join(__dirname, "..", "eval", "rag", "fixtures");
  const read = (name: string) => fs.readFileSync(path.join(fixtures, name), "utf8");

  it("recognises resumes, job descriptions and notes from their words", () => {
    expect(guessDocumentType("daniel.txt", read("resume.txt"))).toBe("resume");
    expect(guessDocumentType("tailspin.txt", read("job-description.txt"))).toBe("job_description");
    expect(guessDocumentType("prep.txt", read("prep-notes.txt"))).toBe("notes");
  });

  it("trusts a clear file name", () => {
    expect(guessDocumentType("Jane_Doe_CV.pdf", "anything")).toBe("resume");
    expect(guessDocumentType("staff-engineer-job.pdf", "anything")).toBe("job_description");
  });
});

describe("source labels", () => {
  it("names the document type, section, pages and completeness", () => {
    expect(sourceTitle({ filename: "cv.pdf", docType: "resume", section: "Experience › Acme", pages: "Page 1", completeness: "excerpt" }))
      .toBe("cv.pdf [resume] › Experience › Acme, Page 1 (excerpt)");
    expect(sourceTitle({ filename: "jd.pdf", docType: "job_description", completeness: "complete" }))
      .toBe("jd.pdf [job description: what the role asks for, not the candidate's experience] (complete document)");
    expect(sourceTitle({ filename: "notes.txt" })).toBe("notes.txt");
  });
});

describe("OCR worker file", () => {
  it("is the same version as the installed pdf.js (copy node_modules/pdfjs-dist/build/pdf.worker.min.mjs to public/ after updating it)", () => {
    const root = path.join(__dirname, "..", "..");
    const served = fs.readFileSync(path.join(root, "public", "pdf.worker.min.mjs"));
    const installed = fs.readFileSync(path.join(root, "node_modules", "pdfjs-dist", "build", "pdf.worker.min.mjs"));
    expect(served.equals(installed)).toBe(true);
  });
});
