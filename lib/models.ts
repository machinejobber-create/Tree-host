// The Groq models a customer can choose in Settings → Answer model. Used by the page
// (the choice and its description) and by the server (which model to call).

export const ANSWER_MODELS = [
  {
    id: "openai/gpt-oss-120b",
    name: "gpt-oss-120b",
    tag: "Best answers (recommended)",
    description:
      "The larger model (120 billion parameters). Most accurate: sticks closely to your documents and instructions and invents fewer details. Fast (about 500 tokens per second). Groq Developer Plan: $0.33 per million input tokens and $0.71 per million output tokens.",
  },
  {
    id: "openai/gpt-oss-20b",
    name: "gpt-oss-20b",
    tag: "Fastest and cheapest",
    description:
      "The smaller model (20 billion parameters). About twice as fast (about 1,000 tokens per second) and half the price ($0.17 / $0.36 per million tokens), but more likely to miss details or add things that are not in your material. Good for practice and lower-cost answers.",
  },
] as const;

export type AnswerModel = (typeof ANSWER_MODELS)[number]["id"];

export const DEFAULT_ANSWER_MODEL: AnswerModel = "openai/gpt-oss-120b";

export function isAnswerModel(value: unknown): value is AnswerModel {
  return ANSWER_MODELS.some(model => model.id === value);
}

/** The model used when the chosen one is over Groq's per-minute limit (each has its own limit). */
export function backupModel(model: string): string {
  return model === "openai/gpt-oss-20b" ? "openai/gpt-oss-120b" : "openai/gpt-oss-20b";
}

export function modelName(id: string) {
  return ANSWER_MODELS.find(model => model.id === id)?.name ?? id;
}
