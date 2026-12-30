import { ANSWER, caption, expect, MORE, OPENER, test, withKeys } from "./fixtures";

test.describe("Interview", () => {
  test.beforeEach(async ({ page }) => {
    await withKeys(page);
    await page.goto("/");
    await expect(page.getByText("Ready · Deepgram")).toBeVisible();
  });

  test("floating answer mirrors only the latest answer and remembers opacity", async ({ page, mocks }) => {
    const toolbar = page.getByRole("button", { name: "Floating answer", exact: true });
    const opened = page.waitForEvent("popup");
    await toolbar.click();
    const popup = await opened;
    const panel = popup.getByRole("dialog", { name: "Floating answer" });
    await expect(panel).toContainText("Waiting for the current answer");
    for (const name of ["Keep focus", "On top", "Stealth"]) {
      await expect(panel.getByRole("button", { name, exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await panel.getByRole("slider").fill("35");
    await expect(panel).toHaveCSS("background-color", "rgba(25, 27, 31, 0.35)");
    await page.getByRole("button", { name: /Text View/ }).click();
    await page.locator("#transcription").fill("How do you clean a dataset?");
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(panel).toContainText(ANSWER);
    await page.getByRole("button", { name: "Summarizer", exact: true }).click();
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(panel).toContainText("The interviewer asked about projects.");
    await expect(panel).not.toContainText(ANSWER);
    expect(mocks.completions).toHaveLength(2);
    await panel.getByRole("button", { name: "Close floating answer" }).click();
    await expect(toolbar).toHaveAttribute("aria-pressed", "false");
    const reopened = page.waitForEvent("popup");
    await toolbar.click();
    await expect((await reopened).getByRole("slider")).toHaveValue("35");
  });

  test("copy and clear controls target the answer and transcript independently", async ({ page, mocks }) => {
    let copied = "";
    let denyCopy = true;
    await page.exposeFunction("captureCopy", (text: string) => {
      if (denyCopy) throw new Error("Clipboard permission denied");
      copied = text;
    });
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: Reflect.get(window, "captureCopy") },
    }));
    const question = "How would you approach a data migration?";
    await page.getByRole("button", { name: "Connect" }).click();
    caption(await mocks.deepgram(), question, true);
    const captions = page.getByTestId("live-captions");
    await expect(captions).toContainText(question);
    const copyAll = page.getByRole("button", { name: "Copy all" });
    await expect(page.getByRole("button", { name: "Clear Chat", exact: true })).toHaveCount(0);
    await expect(copyAll.locator("xpath=following-sibling::button[1]")).toHaveAccessibleName("Clear");
    await copyAll.click();
    await expect(page.getByRole("button", { name: "Copy failed" })).toBeVisible();
    denyCopy = false;
    await copyAll.click();
    await expect.poll(() => copied).toContain(question);
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(page.getByTestId("answer")).toContainText(ANSWER);
    const copy = page.getByRole("button", { name: "Copy", exact: true });
    await expect(copy.locator("xpath=following-sibling::button[1]")).toHaveAccessibleName("Clear answers");
    await copy.click();
    await expect.poll(() => copied).toContain(ANSWER);
    await page.getByRole("button", { name: "Clear answers" }).click();
    await expect(page.getByTestId("answer")).not.toContainText(ANSWER);
    await expect(captions).toContainText(question);
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(captions).not.toContainText(question);
  });

  test("live captions: words appear while spoken, then as a caption", async ({ page, mocks }) => {
    await page.getByRole("button", { name: "Connect" }).click();
    const deepgram = await mocks.deepgram();
    expect(deepgram.url()).toContain("encoding=linear16");
    await expect(page.getByText("Interviewer Connected")).toBeVisible();

    const captions = page.getByTestId("live-captions");
    caption(deepgram, "Tell me about", false);
    await expect(captions.getByText("speaking…")).toBeVisible();
    await expect(captions.getByText("Tell me about", { exact: true })).toBeVisible();

    caption(deepgram, "Tell me about a project you built recently.", true);
    await expect(captions.getByText("Tell me about a project you built recently.")).toBeVisible();
    await expect(captions.getByText("speaking…")).toHaveCount(0);
    await expect(captions.getByText("(1 messages)")).toBeVisible();

    await page.getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByText("Ready · Deepgram")).toBeVisible();
    // Captions stay after disconnecting.
    await expect(captions.getByText("Tell me about a project you built recently.")).toBeVisible();
  });

  test("translation: a translation appears under each caption and answer", async ({ page, mocks }) => {
    // The LLM translation service, answering "[ES] <text>".
    await page.route("**/api/translate", async route => {
      const body = route.request().postDataJSON();
      await route.fulfill({ json: { translations: body.texts.map((text: string) => `[${body.target.toUpperCase()}] ${text}`) } });
    });
    await page.reload();
    await expect(page.getByText("Ready · Deepgram")).toBeVisible();

    const captions = page.getByTestId("live-captions");
    await captions.getByLabel("Translate captions into").selectOption("es");
    await page.getByRole("button", { name: "Connect" }).click();
    const deepgram = await mocks.deepgram();
    caption(deepgram, "Tell me about a project you built recently.", true);
    await expect(captions.getByTestId("caption-translation")).toHaveText("[ES] Tell me about a project you built recently.");

    // Answers use only the English live captions, never the translation.
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(page.getByTestId("answer")).toContainText(ANSWER);
    const sent = JSON.stringify(mocks.completions[mocks.completions.length - 1].body);
    expect(sent).toContain("Tell me about a project you built recently.");
    expect(sent).not.toContain("[ES]");
    // Each sentence of the answer has its own translation right under it.
    await expect(page.getByTestId("answer-translation")).toHaveText([`[ES] ${OPENER}`, `[ES] ${ANSWER}`]);
    await expect(page.getByTestId("answer").getByText(OPENER, { exact: true })
      .locator("xpath=following-sibling::*[1]")).toHaveText(`[ES] ${OPENER}`);

    const opened = page.waitForEvent("popup");
    await page.getByRole("button", { name: "Floating answer", exact: true }).click();
    const floating = (await opened).getByRole("dialog", { name: "Floating answer" });
    await expect(floating).toContainText(OPENER);
    await expect(floating).toContainText(ANSWER);
    await expect(floating).not.toContainText("[ES]");
    await expect(floating.getByTestId("answer-translation")).toHaveCount(0);
    await floating.getByRole("button", { name: "Close floating answer" }).click();

    // Remembered after a reload; switching it off removes the translations.
    await page.reload();
    await expect(page.getByTestId("live-captions").getByLabel("Translate captions into")).toHaveValue("es");
    await page.getByTestId("live-captions").getByLabel("Translate captions into").selectOption("");
    await expect(page.getByTestId("caption-translation")).toHaveCount(0);
    await expect(page.getByTestId("answer-translation")).toHaveCount(0);
  });

  test("translation uses the LLM with the Groq key, even when the browser has its own translator", async ({ page, mocks }) => {
    // A built-in translator that has the language: never used.
    await page.addInitScript(() => {
      Object.defineProperty(window, "Translator", {
        configurable: true,
        value: { availability: async () => "available", create: async () => ({ translate: async (text: string) => `[BUILT-IN] ${text}` }) },
      });
    });
    const sent: { target: string; texts: string[]; key?: string }[] = [];
    await page.route("**/api/translate", async route => {
      const body = route.request().postDataJSON();
      sent.push({ ...body, key: route.request().headers()["x-groq-key"] });
      await route.fulfill({ json: { translations: body.texts.map((text: string) => `[JA] ${text}`) } });
    });
    await page.reload();
    await expect(page.getByText("Ready · Deepgram")).toBeVisible();

    const captions = page.getByTestId("live-captions");
    await captions.getByLabel("Translate captions into").selectOption("ja");
    await expect(captions.getByText("via LLM")).toBeVisible();
    await page.getByRole("button", { name: "Connect" }).click();
    const deepgram = await mocks.deepgram();
    caption(deepgram, "Tell me about a project you built recently.", true);
    await expect(captions.getByTestId("caption-translation")).toHaveText("[JA] Tell me about a project you built recently.");

    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(page.getByTestId("answer-translation")).toHaveText([`[JA] ${OPENER}`, `[JA] ${ANSWER}`]);
    expect(sent[0]).toMatchObject({ target: "ja", key: "gsk_e2e_test_key" });
  });

  test("renders the opening words while the rest of the sentence is still in flight", async ({ page }) => {
    await page.evaluate(() => {
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (String(input) !== "/api/completion" || !JSON.parse(String(init?.body)).stream) return original(input, init);
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode("I would start"));
            window.addEventListener("release-test-answer", () => {
              controller.enqueue(encoder.encode(" by checking the query plan. Then I would compare the estimates."));
              controller.close();
            }, { once: true });
          },
        })));
      };
    });
    await page.getByRole("button", { name: /Text View/ }).click();
    await page.locator("#transcription").fill("How would you troubleshoot a slow query?");
    await page.getByRole("button", { name: /^Process/ }).click();
    const answer = page.getByTestId("answer");
    await expect(answer).toHaveText("I would start");
    await expect.poll(() => page.evaluate(() => performance.getEntriesByName("interview.first-word").length)).toBe(1);
    expect(await page.evaluate(() => performance.getEntriesByName("interview.first-sentence").length)).toBe(0);
    await page.evaluate(() => window.dispatchEvent(new Event("release-test-answer")));
    await expect(answer).toHaveText("I would start by checking the query plan. Then I would compare the estimates.");
    await expect.poll(() => page.evaluate(() => performance.getEntriesByName("interview.first-sentence").length)).toBe(1);
  });

  test("answer scrollback follows the bottom and holds the reader's place", async ({ page }) => {
    let response = 0;
    await page.route("**/api/completion", route => route.fulfill({
      contentType: "text/plain",
      body: Array.from({ length: 45 }, (_, i) => `Paragraph ${i + 1} of answer ${response + 1}.`).join("\n\n"),
    }).then(() => { response++; }));
    await page.getByRole("button", { name: "Text View" }).click();
    await page.locator("#transcription").fill("Explain the design.");
    const process = page.getByRole("button", { name: /^Process/ });
    const current = page.getByTestId("answer");
    const pane = page.getByRole("region", { name: "Answer history" });
    await process.click();
    await expect(current).toContainText("Paragraph 45 of answer 1");
    await expect.poll(() => pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
    await pane.evaluate(el => { el.scrollTop = 100; });
    await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBe(100);
    await process.click();
    await expect(current).toContainText("Paragraph 45 of answer 2");
    await expect(pane.getByRole("article")).toContainText("Paragraph 45 of answer 1");
    await expect.poll(() => pane.evaluate(el => el.scrollTop)).toBe(100);
  });

  test("auto answer replies when the interviewer asks a question", async ({ page, mocks }) => {
    await page.getByLabel("Auto answer").click();
    await page.getByRole("button", { name: "Connect" }).click();
    const deepgram = await mocks.deepgram();
    caption(deepgram, "Thanks for joining today.", true);
    await page.waitForTimeout(1200);
    caption(deepgram, "Can you walk me through a project you are proud of?", true);

    await expect(page.getByTestId("answer")).toContainText(ANSWER);
    expect(mocks.completions).toHaveLength(1);
    const call = mocks.completions[0];
    expect(call.body.question).toContain("walk me through a project");
    expect(call.body.recent).toContain("Thanks for joining today.");
    // Keys and the session's document space travel with the request.
    expect(call.headers["x-groq-key"]).toBe("gsk_e2e_test_key");
    expect(call.headers["x-session-namespace"]).toMatch(/^session-/);
  });

  test("Process, Go ahead, star, and the prompt", async ({ page, mocks }) => {
    await page.locator("#candidate-notes").fill("Applying for a Junior Data Analyst role. Keep it short.");
    await page.getByRole("button", { name: "Apply prompt" }).click();
    await expect(page.getByText(/Applied/).first()).toBeVisible();

    await page.getByRole("button", { name: /Text View/ }).click();
    await page.locator("#transcription").fill("Interviewer: Why do you want this job?");
    await page.getByRole("button", { name: /^Process/ }).click();

    const answer = page.getByTestId("answer");
    await expect(answer).toContainText(OPENER);
    await expect(answer).toContainText(ANSWER);
    expect(mocks.completions[0].body.bg).toBe("Applying for a Junior Data Analyst role. Keep it short.");

    await page.getByRole("button", { name: /Go ahead/ }).click();
    await expect(answer).toContainText(MORE);
    await expect(answer).toContainText(ANSWER);
    expect(mocks.completions[1].body.previousAnswer).toContain(ANSWER);

    await page.getByRole("button", { name: "Star", exact: true }).click();
    await expect(page.getByRole("button", { name: "Starred", exact: true })).toBeVisible();
  });

  test("Go ahead keeps the original question and accumulated answer after reopening", async ({ page, mocks }) => {
    await page.getByRole("button", { name: /Text View/ }).click();
    const original = "Interviewer: How did you handle queue backpressure?";
    await page.locator("#transcription").fill(original);
    await page.getByRole("button", { name: /^Process/ }).click();
    const extend = page.getByRole("button", { name: /Go ahead/ });
    await extend.click();
    await expect(page.getByTestId("answer")).toContainText(MORE);
    await page.locator("#transcription").fill(original + " Interviewer: What about salary?");
    await expect.poll(() => Array.from(mocks.computer.sessions.values()).some(s =>
      s.transcript.includes("salary") && s.answers.some((a: { text: string }) => a.text.includes(MORE)))).toBe(true);
    await page.reload();
    await extend.click();
    await expect.poll(() => mocks.completions.length).toBe(3);
    const continuation = mocks.completions[2].body;
    expect(continuation.prompt).toBe(original);
    expect(continuation.previousAnswer).toContain(ANSWER);
    expect(continuation.previousAnswer).toContain(MORE);
    expect(continuation.earlierAnswers).toEqual([]);
  });

  test("Usage shows Developer Plan limits before Groq reports account limits", async ({ page }) => {
    await page.getByRole("button", { name: /^Usage/ }).click();
    for (const model of ["gpt-oss-120b", "gpt-oss-20b"]) {
      const card = page.getByRole("heading", { name: `Groq · ${model}` }).locator("../..");
      await expect(card).toContainText("0 tokens recorded today");
      await expect(card).toContainText("no separate daily token cap");
      await expect(card).toContainText("500,000 requests per day");
      await expect(card).toContainText("250,000 tokens per minute");
    }
  });

  test("the Usage page adds up what each answer used", async ({ page }) => {
    await page.getByRole("button", { name: /Text View/ }).click();
    await page.locator("#transcription").fill("Interviewer: Why do you want this job?");
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(page.getByTestId("answer")).toContainText(ANSWER);

    // The sidebar shows today's cost; the page has the details.
    // Developer Plan token costs for the two models, including the cached-input discount.
    const usage = page.getByRole("button", { name: /^Usage/ });
    await expect(usage).toContainText("$0.0031 today");
    await usage.click();
    await expect(page.getByRole("heading", { name: "Usage" })).toBeVisible();
    const groq = page.locator("section", { hasText: "Groq models" });
    await expect(groq.getByRole("row", { name: /gpt-oss-120b Answers 1 7,000 3,000 600/ })).toBeVisible();
    await expect(groq.getByRole("row", { name: /gpt-oss-20b First sentences 1 5,000 0 100/ })).toBeVisible();
    await expect(page.getByRole("row", { name: /Tavily web search 1 search / })).toBeVisible();
    // Free allowances: requests today from Groq; tokens today, searches and credits counted here.
    await expect(page.getByTestId("allowance-gpt-oss-120b-minute")).toContainText("of 8,000 tokens left");
    await expect(page.getByTestId("allowance-gpt-oss-120b-requests")).toContainText(/9[5-9]\d of 1,000 requests left/);
    await expect(page.getByTestId("allowance-gpt-oss-120b-tokens-day")).toContainText("192,400 of 200,000 tokens left");
    await expect(page.getByTestId("allowance-gpt-oss-20b-tokens-day")).toContainText("194,900 of 200,000 tokens left");
    await expect(page.getByTestId("allowance-tavily-searches")).toContainText("999 of 1,000 searches left");
    await expect(page.getByTestId("allowance-pinecone-embeddings")).toContainText("9,999,950 of 10,000,000 tokens left");
    await expect(page.getByTestId("allowance-assemblyai-credit")).toContainText("$50.00 of $50 left");
    await page.reload();
    await page.getByRole("button", { name: /^Usage/ }).click();
    await expect(page.getByRole("row", { name: /gpt-oss-120b Answers 1 7,000/ })).toBeVisible();
  });

  test("each answer is sent the session's earlier answers", async ({ page, mocks }) => {
    await page.getByRole("button", { name: /Text View/ }).click();
    await page.locator("#transcription").fill("Interviewer: Tell me about yourself?");
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect(page.getByTestId("answer")).toContainText(ANSWER);
    expect(mocks.completions[0].body.earlierAnswers).toEqual([]);

    // Go ahead extends that answer and does not send it twice.
    await page.getByRole("button", { name: /Go ahead/ }).click();
    await expect(page.getByTestId("answer")).toContainText(MORE);
    expect(mocks.completions[1].body.earlierAnswers).toEqual([]);

    // The next question gets the earlier (extended) answer.
    await page.locator("#transcription").fill("Interviewer: Tell me about yourself? And why do you want this role?");
    await page.getByRole("button", { name: /^Process/ }).click();
    await expect.poll(() => mocks.completions.length).toBe(3);
    const earlier = mocks.completions[2].body.earlierAnswers;
    expect(earlier).toHaveLength(1);
    expect(earlier[0].text).toContain(ANSWER);
    expect(earlier[0].text).toContain(MORE);
  });

  test("Ctrl+C and Ctrl+S leave the mode and native key handling alone", async ({ page, context }) => {
    const summary = page.getByRole("button", { name: "Summarizer", exact: true });
    const ai = page.getByRole("button", { name: "AI Mode", exact: true });
    for (const [mode, key] of [[summary, "c"], [ai, "s"]] as const) {
      await mode.click();
      const allowed = await page.evaluate(key => window.dispatchEvent(new KeyboardEvent("keydown", {
        key, ctrlKey: true, bubbles: true, cancelable: true,
      })), key);
      expect(allowed).toBe(true);
      await expect(mode).toHaveAttribute("aria-pressed", "true");
    }
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Text View" }).click();
    const field = page.locator("#transcription");
    await field.fill("Copy this selection");
    await field.evaluate(el => (el as HTMLTextAreaElement).select());
    await page.keyboard.press("Control+c");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("Copy this selection");
  });

  test("keyboard shortcuts work on the interview screen only", async ({ page, mocks }) => {
    await page.getByRole("button", { name: /Text View/ }).click();
    await page.locator("#transcription").fill("Interviewer: What are your strengths?");
    // Leave the text box without clicking whatever sits in the middle of the page.
    await page.locator("#transcription").blur();
    await page.keyboard.press("Control+Enter");
    await expect(page.getByTestId("answer")).toContainText(ANSWER);

    await page.locator("aside").getByRole("button", { name: /^Settings/ }).click();
    await page.keyboard.press("Control+Enter");
    await page.waitForTimeout(500);
    expect(mocks.completions).toHaveLength(1);
  });
});
