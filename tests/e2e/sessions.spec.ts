import { readFileSync } from "fs";
import { ANSWER, caption, expect, MORE, nav, test, withKeys } from "./fixtures";

async function answerOnce(page: import("@playwright/test").Page, question: string) {
  // The toggle reads "Text View" only while the chat view is shown.
  const textView = page.getByRole("button", { name: /Text View/ });
  if (await textView.isVisible()) await textView.click();
  await page.locator("#transcription").fill(`Interviewer: ${question}`);
  await page.getByRole("button", { name: /^Process/ }).click();
  await expect(page.getByTestId("answer")).toContainText(ANSWER);
}

test.describe("Sessions and dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await withKeys(page);
    await page.goto("/");
    await expect(page.getByText("Ready · Deepgram")).toBeVisible();
  });

  test("a session keeps its captions, prompt, answers and documents", async ({ page, mocks }) => {
    await page.getByLabel("Session name").fill("Acme round 1");
    await page.locator("#candidate-notes").fill("Applying to Acme.");
    await page.getByRole("button", { name: "Apply prompt" }).click();
    await page.locator("#pdf-upload").setInputFiles({ name: "resume.txt", mimeType: "text/plain", buffer: Buffer.from("I build web apps.") });
    await expect(page.getByText("resume.txt", { exact: false }).first()).toBeVisible();
    await answerOnce(page, "Why Acme?");
    await page.getByRole("button", { name: "Star", exact: true }).click();

    // A new interview starts completely empty, including documents.
    await page.locator("aside").getByRole("button", { name: /New interview/ }).click();
    await expect(page.locator("#candidate-notes")).toHaveValue("");
    await expect(page.getByTestId("answer")).toContainText("Press Process");
    await expect(page.getByText(/^resume.txt ·/)).toHaveCount(0);

    // The dashboard lists the first session.
    await nav(page, "Dashboard");
    const card = page.locator("main").getByRole("button", { name: /Acme round 1/ });
    await expect(card).toContainText("1 answer");
    await expect(card).toContainText("1 ★");
    await card.click();
    await expect(page.getByText("Answers (1)")).toBeVisible();
    await expect(page.getByText(ANSWER)).toBeVisible();

    // Export downloads the session as Markdown.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export (.md)" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("Acme round 1.md");
    const markdown = readFileSync((await file.path())!, "utf8");
    expect(markdown).toContain("# Acme round 1");
    expect(markdown).toContain(ANSWER);

    const textDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save as TXT" }).click();
    const textFile = await textDownload;
    expect(textFile.suggestedFilename()).toBe("Acme round 1.txt");
    expect(readFileSync((await textFile.path())!, "utf8")).toContain(ANSWER);

    // Resume brings everything back.
    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.locator("#candidate-notes")).toHaveValue("Applying to Acme.");
    await expect(page.getByTestId("answer")).toContainText(ANSWER);
    await expect(page.getByText(/^resume.txt ·/)).toBeVisible();
    await expect(page.getByLabel("Session name")).toHaveValue("Acme round 1");
    expect(mocks.documents.size).toBe(1);
  });

  test("collapse keeps captions live and clearing scrollback preserves the text export", async ({ page, mocks }) => {
    await page.setViewportSize({ width: 900, height: 600 });
    await page.getByLabel("Session name").fill("Interview record");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    const socket = await mocks.deepgram();
    await page.getByRole("button", { name: "Hide tools" }).click();
    await expect(page.locator("#candidate-notes")).toBeHidden();
    await expect(page.getByRole("button", { name: "Disconnect" })).toBeVisible();
    caption(socket, "What would you build?", true);
    await expect(page.getByTestId("live-captions")).toContainText("What would you build?");
    await page.getByRole("button", { name: "Show tools" }).click();
    await expect(page.locator("#candidate-notes")).toBeVisible();
    await page.getByRole("button", { name: "Disconnect" }).click();

    await answerOnce(page, "First question?");
    await answerOnce(page, "Second question?");
    const history = page.getByRole("article").filter({ hasText: ANSWER });
    await expect(history).toHaveCount(1);
    await page.getByRole("button", { name: "Go ahead" }).click();
    await expect(page.getByTestId("answer")).toContainText(MORE);
    await expect(history).toHaveCount(1);
    await page.getByRole("button", { name: "Clear answers" }).click();
    await expect(history).toHaveCount(0);
    await expect(page.getByTestId("answer")).not.toContainText(ANSWER);
    await answerOnce(page, "Third question?");
    await expect(history).toHaveCount(0);

    const downloaded = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save as TXT" }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe("Interview record.txt");
    const text = readFileSync((await file.path())!, "utf8");
    expect(text).toContain("Third question?");
    expect(text.split(ANSWER)).toHaveLength(4);
    expect(text.split(MORE)).toHaveLength(2);
  });

  test("the open session survives a reload", async ({ page, mocks: _ }) => {
    await page.getByLabel("Session name").fill("Reload check");
    await answerOnce(page, "What motivates you?");
    await page.waitForTimeout(1500);
    await page.reload();
    await expect(page.getByLabel("Session name")).toHaveValue("Reload check");
    await expect(page.getByTestId("answer")).toContainText(ANSWER);
  });

  test("deleting a session removes it and its documents", async ({ page, mocks }) => {
    await page.getByLabel("Session name").fill("To delete");
    await page.locator("#pdf-upload").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
    await expect(page.getByText(/^notes.txt ·/)).toBeVisible();
    await answerOnce(page, "Tell me about yourself?");

    await nav(page, "Dashboard");
    await page.locator("main").getByRole("button", { name: /To delete/ }).click();
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("No saved sessions yet.", { exact: false })).toBeVisible();
    expect(mocks.documents.size).toBe(0);
  });

  test("search filters sessions", async ({ page, mocks: _ }) => {
    await page.getByLabel("Session name").fill("Contoso interview");
    await answerOnce(page, "Why Contoso?");
    await page.locator("aside").getByRole("button", { name: /New interview/ }).click();
    await page.getByLabel("Session name").fill("Fabrikam interview");
    await answerOnce(page, "Why Fabrikam?");

    await nav(page, "Dashboard");
    await expect(page.locator("main").getByText("Contoso interview")).toBeVisible();
    await page.getByLabel("Search sessions").fill("fabrikam");
    await expect(page.locator("main").getByRole("button", { name: /Fabrikam interview/ })).toBeVisible();
    await expect(page.locator("main").getByRole("button", { name: /Contoso interview/ })).toHaveCount(0);
  });
});
