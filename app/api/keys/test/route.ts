import Groq from "groq-sdk";
import { Pinecone } from "@pinecone-database/pinecone";
import { NextResponse } from "next/server";
import { EMBEDDING_DIMENSIONS } from "@/lib/embeddings";
import { DEFAULT_INDEX_NAME, redact } from "@/lib/requestKeys";
import { assemblyAIToken } from "@/lib/assemblyai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Service = "groq" | "deepgram" | "assemblyai" | "pinecone" | "tavily";

interface Result {
  ok: boolean;
  message: string;
  // Pinecone only: the key works but the index does not exist yet.
  missingIndex?: boolean;
}

const INDEX_PATTERN = /^[a-z0-9-]{1,45}$/;

function rejected(service: string): Result {
  return { ok: false, message: `${service} rejected this key.` };
}

async function testGroq(key: string): Promise<Result> {
  try {
    await new Groq({ apiKey: key, maxRetries: 0, timeout: 15_000 }).models.list();
    return { ok: true, message: "Working." };
  } catch (error) {
    const status = (error as { status?: number }).status;
    return status === 401 || status === 403 ? rejected("Groq") : { ok: false, message: "Could not reach Groq. Try again." };
  }
}

async function testDeepgram(key: string): Promise<Result> {
  try {
    const response = await fetch("https://api.deepgram.com/v1/projects", {
      headers: { Authorization: `Token ${key}` },
      cache: "no-store",
    });
    if (response.ok) return { ok: true, message: "Working." };
    return response.status === 401 || response.status === 403
      ? rejected("Deepgram")
      : { ok: false, message: `Deepgram answered with HTTP ${response.status}. Try again.` };
  } catch {
    return { ok: false, message: "Could not reach Deepgram. Try again." };
  }
}

async function testPinecone(key: string, indexName: string, create: boolean): Promise<Result> {
  const pinecone = new Pinecone({ apiKey: key });
  try {
    if (create) {
      await pinecone.createIndex({
        name: indexName,
        dimension: EMBEDDING_DIMENSIONS,
        metric: "cosine",
        spec: { serverless: { cloud: "aws", region: "us-east-1" } },
        waitUntilReady: true,
        suppressConflicts: true,
      });
    }
    const index = await pinecone.describeIndex(indexName);
    if (index.dimension !== EMBEDDING_DIMENSIONS) {
      return {
        ok: false,
        message: `Index "${indexName}" has dimension ${index.dimension}, but ${EMBEDDING_DIMENSIONS} is required. Use another index name.`,
      };
    }
    return { ok: true, message: create ? `Index "${indexName}" created. Working.` : "Working." };
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name === "PineconeAuthorizationError") return rejected("Pinecone");
    if (name === "PineconeNotFoundError") {
      return { ok: false, missingIndex: true, message: `The key works, but index "${indexName}" does not exist yet.` };
    }
    const message = error instanceof Error ? redact(error.message, key) : "Unknown error";
    return { ok: false, message: `Pinecone error: ${message}` };
  }
}

async function testAssemblyAI(key: string): Promise<Result> {
  const result = await assemblyAIToken(key);
  return result.token ? { ok: true, message: "Working." } : { ok: false, message: result.error ?? "AssemblyAI test failed." };
}

async function testTavily(key: string): Promise<Result> {
  try {
    const { tavily } = await import("@tavily/core");
    await tavily({ apiKey: key }).search("interview", { maxResults: 1 });
    return { ok: true, message: "Working." };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return /401|403|unauthori[sz]ed|invalid api key/i.test(message)
      ? rejected("Tavily")
      : { ok: false, message: "Could not reach Tavily. Try again." };
  }
}

/** Checks one API key from Settings. The key is used for this check only and never stored. */
export async function POST(request: Request) {
  const { service, key, indexName, createIndex } = await request.json().catch(() => ({}));
  if (typeof key !== "string" || !/^[\x21-\x7e]{8,300}$/.test(key.trim())) {
    return NextResponse.json({ ok: false, message: "This does not look like an API key." });
  }
  const apiKey = key.trim();
  const index = typeof indexName === "string" && indexName.trim() ? indexName.trim() : DEFAULT_INDEX_NAME;
  let result: Result;
  switch (service as Service) {
    case "groq": result = await testGroq(apiKey); break;
    case "deepgram": result = await testDeepgram(apiKey); break;
    case "assemblyai": result = await testAssemblyAI(apiKey); break;
    case "tavily": result = await testTavily(apiKey); break;
    case "pinecone":
      result = INDEX_PATTERN.test(index)
        ? await testPinecone(apiKey, index, createIndex === true)
        : { ok: false, message: "Index names use lowercase letters, numbers, and hyphens only." };
      break;
    default:
      return NextResponse.json({ ok: false, message: "Unknown service." }, { status: 400 });
  }
  return NextResponse.json(result);
}
