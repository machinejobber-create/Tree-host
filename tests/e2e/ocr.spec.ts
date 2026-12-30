import path from "node:path";
import { expect, test, withKeys } from "./fixtures";

// Real pdf.js and tesseract.js in the browser on an image-only PDF (tests/e2e/files, made by
// scripts/make-ocr-fixture.mjs). The first run downloads the recognition model, so it is slow.
test.describe("Scanned PDFs", () => {
  test.setTimeout(240_000);

  test("reads scanned pages in the page and sends their text with the upload", async ({ page, mocks }) => {
    await withKeys(page);
    await page.goto("/");
    await expect(page.getByText(/Nothing to study yet/)).toBeVisible();

    await page.locator("#pdf-upload").setInputFiles(path.join(__dirname, "files", "scanned-resume.pdf"));
    await expect(page.getByText(/Reading scanned page 1/)).toBeVisible({ timeout: 120_000 });
    await expect.poll(() => mocks.uploads.length, { timeout: 180_000 }).toBe(1);

    const upload = mocks.uploads[0];
    expect(upload.filename).toBe("scanned-resume.pdf");
    const text = upload.ocr?.["1"] ?? "";
    expect(text).toMatch(/SCANNED RESUME/i);
    expect(text).toMatch(/Kubernetes migration/i);
  });

  test("sends no OCR text for a PDF that has its own text", async ({ page, mocks }) => {
    await withKeys(page);
    await page.goto("/");
    await expect(page.getByText(/Nothing to study yet/)).toBeVisible();
    // A text PDF: the page's characters are real text, so nothing is recognised.
    await page.locator("#pdf-upload").setInputFiles(path.join(__dirname, "files", "text-resume.pdf"));
    await expect.poll(() => mocks.uploads.length, { timeout: 60_000 }).toBe(1);
    expect(mocks.uploads[0].ocr).toBeNull();
  });
});
