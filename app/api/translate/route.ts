import { recordAccountReport } from "@/lib/accountUsage";
import { groqClient } from "@/lib/groq";
import { InvalidRequestError, readKeys, redact } from "@/lib/requestKeys";
import { translationLanguage } from "@/lib/translationLanguages";
import { groqUsageOf } from "@/lib/usageReport";
import { limitsFor } from "@/lib/rateBudget";

export const runtime = "nodejs";

// Translates captions and answer sentences with the customer's Groq key, for browsers where
// Chrome's offline translator is not installed (see lib/translation.ts). The texts are
// translated and returned only: nothing is stored.

// The small model: fast (about 1,000 tokens per second) and cheap, and good at translation.
const TRANSLATE_MODEL = process.env.GROQ_TRANSLATE_MODEL || "openai/gpt-oss-20b";
const MAX_TEXTS = 40;
const MAX_TEXT_CHARS = 2000;
const MAX_TOTAL_CHARS = 20_000;

function badRequest(error: string) {
  return Response.json({ error }, { status: 400 });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const language = translationLanguage(typeof body?.target === "string" ? body.target : "");
  if (!language) return badRequest("Unknown translation language.");
  const texts: unknown = body?.texts;
  if (!Array.isArray(texts) || !texts.length || texts.length > MAX_TEXTS || !texts.every(text => typeof text === "string")) {
    return badRequest(`Send 1 to ${MAX_TEXTS} texts to translate.`);
  }
  const clean = (texts as string[]).map(text => text.slice(0, MAX_TEXT_CHARS));
  if (clean.reduce((total, text) => total + text.length, 0) > MAX_TOTAL_CHARS) return badRequest("Too much text at once.");

  let keys;
  try {
    keys = readKeys(req);
  } catch (error) {
    if (error instanceof InvalidRequestError) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
  if (!keys.groq) return Response.json({ error: "Add your Groq API key in Settings to translate." }, { status: 401 });

  const chars = clean.reduce((total, text) => total + text.length, 0);
  try {
    const completion = await groqClient(keys.groq).chat.completions.create({
      model: TRANSLATE_MODEL,
      messages: [
        {
          role: "system",
          content:
            `You translate English text from a job interview into ${language.name}. ` +
            `You receive a JSON array of texts. Reply with JSON {"translations": [...]}: exactly ${clean.length} strings, ` +
            "the i-th being the translation of the i-th text. Translate faithfully and naturally; keep names, numbers, " +
            "product names and code as they are; add nothing, explain nothing. An empty text stays empty.",
        },
        { role: "user", content: JSON.stringify(clean) },
      ],
      response_format: { type: "json_object" },
      temperature: 0.2,
      // Translations can be several times longer in tokens than English (for example Hindi),
      // plus a little reasoning.
      max_tokens: Math.min(16_000, 400 + chars * 3),
      ...(/gpt-oss/.test(TRANSLATE_MODEL) ? { reasoning_effort: "low" as "default" } : {}),
    });
    const used = groqUsageOf(TRANSLATE_MODEL, "translate", completion.usage);
    const usage = { groq: used ? [used] : [], limits: limitsFor(keys.groq, [TRANSLATE_MODEL]) };
    await recordAccountReport(req, { groq: keys.groq }, usage);
    const content = completion.choices[0]?.message?.content ?? "";
    const parsed = JSON.parse(content) as { translations?: unknown };
    const list = Array.isArray(parsed.translations) ? parsed.translations : [];
    const translations = clean.map((_, i) => (typeof list[i] === "string" ? (list[i] as string).trim() : ""));
    return Response.json({ translations, usage });
  } catch (error) {
    const raw = error instanceof Error ? redact(error.message, keys.groq) : "Unknown error";
    console.error("Translation failed:", raw);
    const status = (error as { status?: number })?.status;
    const message = status === 401
      ? "Groq rejected your API key. Check it in Settings."
      : status === 429
        ? "Groq's per-minute limit was reached; translations continue shortly."
        : "Translation failed. Try again.";
    return Response.json({ error: message }, { status: status === 401 || status === 429 ? status : 502 });
  }
}
