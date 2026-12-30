// The study's facts: what the model extracted from each document, checked against the
// document's own text before anything is built from it. Pure functions, no model calls.
//
// A fact is kept only when its quote really is in the document (ignoring case, spacing and
// punctuation) and every number in the fact appears in the document too. So a profile, story
// or fit line built from kept facts cannot carry an invented employer, metric or date.

export const DOCUMENT_TYPES = ["resume", "job_description", "project_notes", "company_info", "interview_prep", "other"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const FACT_KINDS = ["personal", "role", "project", "skill", "education", "certification", "achievement", "preference", "requirement", "company"] as const;
export type FactKind = (typeof FACT_KINDS)[number];
// Kinds about the job or the company, not about the candidate.
export const JOB_KINDS: readonly FactKind[] = ["requirement", "company"];

export interface StudyFact {
  id: string;
  file: string;
  kind: FactKind;
  // What the fact is about: an employer, project, skill area or the role ("Northwind Payments").
  about: string;
  text: string;
  // Words copied from the document, the evidence for the fact.
  quote: string;
}

export interface ExtractedFacts {
  types: Record<string, DocumentType>;
  facts: Omit<StudyFact, "id">[];
  // Facts the model returned whose quote or numbers are not in the document.
  dropped: number;
}

export interface StudyStory {
  title: string;
  situation: string;
  task: string;
  action: string;
  result: string;
  facts: string[];
}

export type FitStatus = "strong" | "partial" | "gap";

export interface FitLine {
  requirement: string;
  status: FitStatus;
  evidence: string;
  facts: string[];
}

/** Lowercase words and numbers only: "Go-to-market (2022)" -> "go to market 2022". */
export function normalizeText(text: string) {
  return text
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const numbersIn = (text: string) => normalizeText(text).split(" ").filter(token => /^\d+$/.test(token));

/** Parses the first JSON object in a model reply (models sometimes wrap it in prose or a code fence). */
export function parseJsonObject(reply: string): unknown {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
}

const str = (value: unknown, max = 600) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** True when the quote is in the source, word for word (case, spacing and punctuation aside). */
export function quoteInSource(quote: string, source: string) {
  const q = normalizeText(quote);
  return q.split(" ").length >= 3 && ` ${normalizeText(source)} `.includes(` ${q} `);
}

/** True when every number in the fact (a year, metric, count) also appears in the source. */
export function numbersInSource(text: string, source: string) {
  const available = new Set(numbersIn(source));
  return numbersIn(text).every(n => available.has(n));
}

/**
 * Reads the model's facts for a batch of document parts and keeps the supported ones.
 * `sources` maps each file name to the text the model was given for it.
 */
export function checkFacts(reply: string, sources: Map<string, string>): ExtractedFacts | null {
  const data = parseJsonObject(reply) as { documents?: unknown; facts?: unknown } | null;
  if (!data || !Array.isArray(data.facts)) return null;
  const types: Record<string, DocumentType> = {};
  for (const doc of Array.isArray(data.documents) ? data.documents : []) {
    const file = str((doc as { file?: unknown }).file);
    const type = str((doc as { type?: unknown }).type) as DocumentType;
    if (sources.has(file) && DOCUMENT_TYPES.includes(type)) types[file] = type;
  }
  const facts: Omit<StudyFact, "id">[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const raw of data.facts) {
    const fact = raw as Record<string, unknown>;
    // A reply for one document may leave out the file name.
    const file = str(fact.file) || (sources.size === 1 ? Array.from(sources.keys())[0] : "");
    const source = sources.get(file);
    const kind = str(fact.kind) as FactKind;
    const text = str(fact.text);
    const quote = str(fact.quote);
    if (!source || !FACT_KINDS.includes(kind) || !text) {
      dropped++;
      continue;
    }
    if (!quoteInSource(quote, source) || !numbersInSource(text, source)) {
      dropped++;
      continue;
    }
    const key = `${file}|${kind}|${normalizeText(text)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push({ file, kind, about: str(fact.about, 120), text, quote });
  }
  return { types, facts, dropped };
}

/** Numbers facts across all batches (F1, F2, ...) and removes duplicates between batches. */
export function numberFacts(batches: Omit<StudyFact, "id">[][]): StudyFact[] {
  const seen = new Set<string>();
  const facts: StudyFact[] = [];
  for (const fact of batches.flat()) {
    const key = `${fact.file}|${fact.kind}|${normalizeText(fact.text)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push({ ...fact, id: `F${facts.length + 1}` });
  }
  return facts;
}

const KIND_LABEL: Record<FactKind, string> = {
  personal: "About", role: "Role", project: "Project", skill: "Skill", education: "Education",
  certification: "Certification", achievement: "Achievement", preference: "Preference",
  requirement: "Job requirement", company: "Company",
};

/** The checked facts of one document as notes, grouped by what they are about. */
export function factNotes(facts: StudyFact[]) {
  const groups = new Map<string, StudyFact[]>();
  for (const fact of facts) {
    const key = `${KIND_LABEL[fact.kind]}${fact.about ? `: ${fact.about}` : ""}`;
    groups.set(key, [...(groups.get(key) ?? []), fact]);
  }
  return Array.from(groups, ([heading, list]) => `${heading}\n${list.map(f => `- ${f.text}`).join("\n")}`).join("\n\n");
}

/**
 * Reads the model's stories and fit lines and keeps the supported ones: a story must cite
 * known facts and may only use numbers from them; a fit line must name a known requirement,
 * and "strong"/"partial" must cite candidate facts (otherwise it is a gap).
 */
export function checkStoriesAndFit(reply: string, facts: StudyFact[]): { stories: StudyStory[]; fit: FitLine[]; dropped: number } {
  const data = parseJsonObject(reply) as { stories?: unknown; fit?: unknown } | null;
  const byId = new Map(facts.map(f => [f.id, f]));
  const candidate = (id: string) => byId.has(id) && !JOB_KINDS.includes(byId.get(id)!.kind);
  let dropped = 0;

  const stories: StudyStory[] = [];
  for (const raw of Array.isArray(data?.stories) ? data!.stories as Record<string, unknown>[] : []) {
    const cited = (Array.isArray(raw.facts) ? raw.facts : []).map(id => String(id)).filter(candidate);
    const story = { title: str(raw.title, 120), situation: str(raw.situation), task: str(raw.task), action: str(raw.action), result: str(raw.result), facts: cited };
    const evidence = cited.map(id => `${byId.get(id)!.text} ${byId.get(id)!.quote}`).join(" ");
    const told = `${story.title} ${story.situation} ${story.task} ${story.action} ${story.result}`;
    if (!story.title || !cited.length || !story.action || !numbersInSource(told, evidence)) {
      dropped++;
      continue;
    }
    stories.push(story);
  }

  const requirements = new Map(facts.filter(f => f.kind === "requirement").map(f => [f.id, f]));
  const fit: FitLine[] = [];
  for (const raw of Array.isArray(data?.fit) ? data!.fit as Record<string, unknown>[] : []) {
    const requirement = requirements.get(String(raw.requirement));
    if (!requirement) {
      dropped++;
      continue;
    }
    const cited = (Array.isArray(raw.facts) ? raw.facts : []).map(id => String(id)).filter(candidate);
    let status = (["strong", "partial", "gap"].includes(String(raw.status)) ? raw.status : "gap") as FitStatus;
    if (status !== "gap" && !cited.length) status = "gap";
    fit.push({ requirement: requirement.text, status, evidence: status === "gap" ? "" : str(raw.evidence, 300), facts: status === "gap" ? [] : cited });
  }
  return { stories, fit, dropped };
}

const FIT_MARK: Record<FitStatus, string> = { strong: "Strong", partial: "Partial", gap: "Gap" };

/** The stories and fit as searchable passages: one per story, one for the whole fit. */
export function studyPassages(stories: StudyStory[], fit: FitLine[]): { title: string; text: string }[] {
  const passages = stories.map(s => ({
    title: `Story: ${s.title}`,
    text: [`Situation: ${s.situation}`, `Task: ${s.task}`, `Action: ${s.action}`, `Result: ${s.result}`].join("\n"),
  }));
  if (fit.length) {
    passages.push({
      title: "How the candidate matches the role's requirements",
      text: fit.map(line => `- ${FIT_MARK[line.status]}: ${line.requirement}${line.evidence ? ` — ${line.evidence}` : ""}`).join("\n"),
    });
  }
  return passages;
}

/** Profile sections for the fit with the target role and the ready stories. */
export function fitAndStoriesSections(fit: FitLine[], stories: StudyStory[]) {
  const parts: string[] = [];
  if (fit.length) {
    parts.push(`## Fit for the target role\n${fit.map(line => `- ${FIT_MARK[line.status]}: ${line.requirement}${line.evidence ? ` — ${line.evidence}` : ""}`).join("\n")}`);
  }
  if (stories.length) {
    parts.push(`## Ready stories\n${stories.map(s => `- ${s.title}: ${s.result || s.action}`).join("\n")}`);
  }
  return parts.join("\n\n");
}
