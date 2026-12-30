import { ANSWER, expect, nav, test, withKeys } from "./fixtures";

test.describe("What the model learned", () => {
  test.beforeEach(async ({ page }) => {
    await withKeys(page);
    await page.goto("/");
    await expect(page.getByText("Ready · Deepgram")).toBeVisible();
  });

  test("studies uploaded documents and the prompt, shows it, and uses it in answers", async ({ page, mocks }) => {
    await expect(page.getByText(/Nothing to study yet/)).toBeVisible();

    await page.locator("#pdf-upload").setInputFiles({ name: "resume.txt", mimeType: "text/plain", buffer: Buffer.from("Engineer at Northwind.") });
    const panel = page.getByTestId("knowledge-study");
    await expect(panel.getByText("Studied resume.txt.")).toBeVisible();
    await expect(panel.getByText(/resume\.txt: read all 1,000 characters/)).toBeVisible();
    await expect(panel.getByText(/Studied by openai\/gpt-oss-120b in 1\.2 s/)).toBeVisible();
    await expect(panel.getByText("Sent with every answer in this session.")).toBeVisible();
    expect(mocks.studies).toHaveLength(1);
    expect(mocks.studies[0].namespace).toMatch(/^session-/);

    // Applying a prompt makes the study out of date, so the model studies again.
    await page.locator("#candidate-notes").fill("Applying at Contoso. Keep it short.");
    await page.getByRole("button", { name: "Apply prompt" }).click();
    await expect(panel.getByText("Applying at Contoso. Keep it short.")).toBeVisible();
    expect(mocks.studies).toHaveLength(2);
    expect(mocks.studies[1].prompt).toBe("Applying at Contoso. Keep it short.");

    // The profile goes with every answer.
    await page.getByRole("button", { name: /Text View/ }).click();
    await page.locator("#transcription").fill("Interviewer: Tell me about your experience?");
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(page.getByTestId("answer")).toContainText(ANSWER);
    expect(mocks.completions[0].body.knowledge).toContain("Studied resume.txt.");
  });

  test("each session keeps its own knowledge", async ({ page, mocks }) => {
    await page.getByLabel("Session name").fill("Northwind");
    await page.locator("#pdf-upload").setInputFiles({ name: "northwind-cv.txt", mimeType: "text/plain", buffer: Buffer.from("cv") });
    await expect(page.getByText("Studied northwind-cv.txt.")).toBeVisible();

    await page.locator("aside").getByRole("button", { name: /New interview/ }).click();
    await expect(page.getByText(/Nothing to study yet/)).toBeVisible();
    await page.getByLabel("Session name").fill("Contoso");
    await page.locator("#pdf-upload").setInputFiles({ name: "contoso-notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
    await expect(page.getByText("Studied contoso-notes.txt.")).toBeVisible();
    await expect(page.getByText("Studied northwind-cv.txt.")).toHaveCount(0);

    // Back in the first session: its own knowledge, still up to date (no new study).
    const studiesBefore = mocks.studies.length;
    await nav(page, "Dashboard");
    await page.locator("main").getByRole("button", { name: /Northwind/ }).click();
    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByText("Studied northwind-cv.txt.")).toBeVisible();
    await expect(page.getByText("Sent with every answer in this session.")).toBeVisible();
    expect(mocks.studies.length).toBe(studiesBefore);
  });

  test("shows checked facts, stories and fit, and keeps a removed fact out of every study", async ({ page, mocks }) => {
    // The session's (empty) document list has loaded.
    await expect(page.getByText(/Nothing to study yet/)).toBeVisible();
    await page.locator("#pdf-upload").setInputFiles({ name: "cv.txt", mimeType: "text/plain", buffer: Buffer.from("Engineer at Northwind.") });
    const panel = page.getByTestId("knowledge-study");
    await expect(panel.getByTestId("fact-check")).toHaveText(/1 fact checked against your documents · 1 ready story · 1 unsupported detail discarded/);
    await expect(panel.getByText(/cv\.txt: read all 1,000 characters/)).toBeVisible();

    await panel.getByText(/^Fit for the role/).click();
    await expect(panel.getByTestId("study-fit")).toContainText("StrongExperience with data pipelines.");
    await panel.getByText(/^Ready stories/).click();
    await expect(panel.getByTestId("study-stories")).toContainText("Northwind pipeline");

    await panel.getByText(/^Checked facts/).click();
    await panel.getByRole("button", { name: "Remove: Engineer at Northwind (cv.txt)." }).click();
    // Removing a fact studies again without it.
    await expect.poll(() => mocks.studies.length).toBe(2);
    expect(mocks.studies[1].exclude).toEqual(["engineer at northwind cv txt"]);
    await expect(panel.getByTestId("fact-check")).toContainText("1 fact removed by you");
    await expect(panel.getByText("Removed by you (left out of every study)")).toBeVisible();

    // Restoring it studies again with it.
    await panel.getByRole("button", { name: "Restore: engineer at northwind cv txt" }).click();
    await expect.poll(() => mocks.studies.length).toBe(3);
    expect(mocks.studies[2].exclude).toEqual([]);
    await expect(panel.getByTestId("fact-check")).toHaveText(/^1 fact checked/);
  });

  test("deleting all material clears the knowledge", async ({ page, mocks: _ }) => {
    await page.locator("#pdf-upload").setInputFiles({ name: "old.txt", mimeType: "text/plain", buffer: Buffer.from("old") });
    await expect(page.getByText("Studied old.txt.")).toBeVisible();
    await page.getByRole("button", { name: /Delete/ }).click();
    await expect(page.getByText(/Nothing to study yet/)).toBeVisible();
  });
});
