import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir, isLocalRequest, readStoredKeys } from "./localStore";
import type { UsageReport } from "./usageReport";
import { applyReport, dayKey, emptyDay, emptyStore, type DayUsage, type UsageStore } from "./usageTotals";

const providers = ["groq", "pinecone", "tavily", "assemblyai", "deepgram"] as const;
type Provider = typeof providers[number];
export type CloudCaptionProvider = "assemblyai" | "deepgram";
type Credentials = Partial<Record<Provider, string>>;
const shared = globalThis as typeof globalThis & {
  usageWrites?: Map<string, Promise<void>>;
  captionUsageSecret?: Buffer;
};
const writes = (shared.usageWrites ??= new Map());
const secret = (shared.captionUsageSecret ??= randomBytes(32));
const credentialId = (provider: Provider, key: string) => createHash("sha256").update(provider + "\0" + key).digest("hex");
const usageFile = (id: string) => path.join(dataDir(), "usage", id + ".json");

async function read(file: string): Promise<UsageStore> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw error;
  }
}

function update(id: string, apply: (store: UsageStore, today: DayUsage) => void) {
  const file = usageFile(id);
  const date = dayKey();
  const task = (writes.get(file) ?? Promise.resolve()).then(async () => {
    const store = await read(file);
    apply(store, (store.days[date] ??= emptyDay()));
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = file + "." + randomBytes(16).toString("hex") + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(store), { mode: 0o600 });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }).catch(() => console.error("Could not save account usage."));
  writes.set(file, task);
  return task.finally(() => { if (writes.get(file) === task) writes.delete(file); });
}

export async function recordAccountReport(request: Request, keys: Credentials, report: Partial<UsageReport>, answer = false) {
  if (!isLocalRequest(request)) return;
  const jobs = [];
  if (keys.groq && (answer || report.groq?.length || Object.keys(report.limits ?? {}).length)) {
    jobs.push(update(credentialId("groq", keys.groq), (store, today) => {
      applyReport(store, today, { groq: report.groq, limits: report.limits }, answer);
    }));
  }
  if (keys.pinecone && report.embedTokens) {
    const tokens = report.embedTokens;
    jobs.push(update(credentialId("pinecone", keys.pinecone), (_, today) => { today.embedTokens += tokens; }));
  }
  if (keys.tavily && report.webSearches) {
    const searches = report.webSearches;
    jobs.push(update(credentialId("tavily", keys.tavily), (_, today) => { today.webSearches += searches; }));
  }
  await Promise.all(jobs);
}

export async function loadAccountUsage(request?: Request) {
  const keys = process.env.INTERVIEW_DESKTOP === "1"
    ? Object.fromEntries(providers.map(provider => [provider, request?.headers.get(`x-${provider}-key`)]))
    : await readStoredKeys();
  const result = emptyStore();
  await Promise.all(providers.map(async provider => {
    const key = keys?.[provider];
    if (!key) return;
    const account = await read(usageFile(credentialId(provider, key)));
    if (provider === "groq") result.limits = account.limits;
    for (const [date, totals] of Object.entries(account.days)) {
      const day = (result.days[date] ??= emptyDay());
      if (provider === "groq") {
        day.groq = totals.groq;
        day.answers = totals.answers;
      } else if (provider === "pinecone") day.embedTokens = totals.embedTokens;
      else if (provider === "tavily") day.webSearches = totals.webSearches;
      else day.captionSeconds[provider] = totals.captionSeconds[provider] ?? 0;
    }
  }));
  return result;
}

function captionScope(provider: CloudCaptionProvider) {
  return Buffer.from(JSON.stringify([provider]));
}

// The browser can submit audio duration for the actual key used to open its stream.
export function captionUsageTicket(request: Request, provider: CloudCaptionProvider, key: string) {
  if (!isLocalRequest(request)) return undefined;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, nonce);
  cipher.setAAD(captionScope(provider));
  const id = Buffer.from(credentialId(provider, key), "hex");
  const encrypted = Buffer.concat([cipher.update(id), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64url");
}

export async function recordAccountCaptions(request: Request, provider: CloudCaptionProvider, seconds: number, ticket: unknown) {
  let id: string;
  if (typeof ticket === "string") {
    if (!/^[A-Za-z0-9_-]{80}$/.test(ticket)) return false;
    const data = Buffer.from(ticket, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", secret, data.subarray(0, 12));
    decipher.setAAD(captionScope(provider));
    decipher.setAuthTag(data.subarray(12, 28));
    try { id = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("hex"); }
    catch { return false; }
  } else if (provider === "deepgram") {
    // The page opens Deepgram directly with the key from Settings.
    const key = request.headers.get("x-deepgram-key");
    if (!key || !/^[\x21-\x7e]{8,300}$/.test(key)) return false;
    id = credentialId(provider, key);
  } else return false;
  await update(id, (_, today) => {
    today.captionSeconds[provider] = (today.captionSeconds[provider] ?? 0) + seconds;
  });
  return true;
}
