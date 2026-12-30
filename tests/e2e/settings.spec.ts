import { ANSWER, expect, nav, setUpPage, test, withKeys } from "./fixtures";

test.describe("Settings", () => {
  test("a new customer is guided to Settings and can enter keys", async ({ page, mocks: _ }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

    await page.getByRole("textbox", { name: "Groq API key" }).fill("gsk_new_customer_key");
    // AssemblyAI is the default caption model.
    await expect(page.getByRole("radio", { name: /AssemblyAI/ })).toBeChecked();
    await page.getByRole("textbox", { name: "AssemblyAI API key" }).fill("aai_new_customer_key");
    await page.getByRole("button", { name: "Save and test" }).click();
    await expect(page.getByText("Working.", { exact: true })).toHaveCount(2);
    await expect(page.getByText("✓ Saved.")).toBeVisible();

    await nav(page, "Interview");
    await expect(page.getByText(/Set up in Settings/)).toHaveCount(0);
    await expect(page.getByText("Ready · AssemblyAI")).toBeVisible();

    // Keys survive a reload (saved on this computer and in this browser).
    await page.reload();
    await expect(page.getByText("Ready · AssemblyAI")).toBeVisible();
  });

  test("shows what is missing on the interview screen", async ({ page, mocks: _ }) => {
    await withKeys(page, { groq: "gsk_only_groq_key" });
    await page.goto("/");
    await nav(page, "Interview");
    await expect(page.getByText("Set up in Settings: AssemblyAI API key.")).toBeVisible();
    await expect(page.getByText("Captions need setup")).toBeVisible();
  });

  test("switches the live caption model", async ({ page, mocks: _ }) => {
    await withKeys(page);
    await page.goto("/");
    await nav(page, "Settings");

    await page.getByRole("radio", { name: /AssemblyAI/ }).check();
    await expect(page.getByRole("textbox", { name: "AssemblyAI API key" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Deepgram API key" })).toHaveCount(0);

    await page.getByRole("radio", { name: /Sherpa-ONNX/ }).check();
    await expect(page.getByLabel("Sherpa-ONNX server address")).toHaveValue("ws://localhost:6006");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    await nav(page, "Interview");
    await expect(page.getByLabel("Live caption model")).toHaveCount(0);
    await nav(page, "Settings");
    await expect(page.getByRole("radio", { name: /Sherpa-ONNX/ })).toBeChecked();
    const mic = page.getByRole("switch", { name: /Mark my microphone/ });
    await mic.click();
    await page.reload();
    await nav(page, "Settings");
    await expect(mic).toBeChecked();
  });

  test("chooses the answer model, which every answer then uses", async ({ page, mocks }) => {
    await withKeys(page);
    await page.goto("/");
    await nav(page, "Settings");
    const models = page.getByRole("radiogroup", { name: "Answer model" });
    await expect(models.getByRole("radio", { name: /gpt-oss-120b/ })).toBeChecked();
    await expect(models.getByText(/Most accurate/)).toBeVisible();
    await expect(models.getByText(/About twice as fast/)).toBeVisible();
    await models.getByRole("radio", { name: /gpt-oss-20b/ }).check();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    expect(mocks.computer.keys).toMatchObject({ groqModel: "openai/gpt-oss-20b" });

    await nav(page, "Interview");
    await page.getByRole("button", { name: /Text View/ }).click();
    await page.locator("#transcription").fill("Interviewer: Tell me about your experience?");
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(page.getByTestId("answer")).toContainText(ANSWER);
    expect(mocks.completions[0].headers["x-groq-model"]).toBe("openai/gpt-oss-20b");
  });

  test("removes all keys", async ({ page, mocks: _ }) => {
    await withKeys(page);
    await page.goto("/");
    await nav(page, "Settings");
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Remove all keys" }).click();
    await expect(page.getByRole("textbox", { name: "Groq API key" })).toHaveValue("");
    expect(await page.evaluate(() => localStorage.getItem("apiKeys"))).toBeNull();
  });

  test("another Chrome profile on this computer gets the keys and sessions automatically", async ({ page, mocks, browser }) => {
    // Profile A: enters keys and works on an interview.
    await withKeys(page);
    await page.goto("/");
    await expect(page.getByText("Ready · Deepgram")).toBeVisible();
    await page.getByLabel("Session name").fill("Northwind final round");
    await page.locator("#candidate-notes").fill("Applying at Northwind.");
    await page.getByRole("button", { name: "Apply prompt" }).click();
    await expect.poll(() => Array.from(mocks.computer.sessions.values()).map(s => s.title)).toContain("Northwind final round");
    expect(mocks.computer.keys).toMatchObject({ groq: "gsk_e2e_test_key" });

    // Profile B: a fresh browser profile on the same computer, nothing entered.
    const profileB = await browser.newContext();
    const pageB = await profileB.newPage();
    await setUpPage(pageB, mocks.computer);
    await pageB.goto("/");
    await expect(pageB.getByText("Ready · Deepgram")).toBeVisible();
    await nav(pageB, "Settings");
    await expect(pageB.getByRole("textbox", { name: "Groq API key" })).toHaveValue("gsk_e2e_test_key");
    await nav(pageB, "Dashboard");
    await pageB.locator("main").getByRole("button", { name: /Northwind final round/ }).click();
    await pageB.getByRole("button", { name: "Resume" }).click();
    await expect(pageB.locator("#candidate-notes")).toHaveValue("Applying at Northwind.");
    await profileB.close();
  });
});
