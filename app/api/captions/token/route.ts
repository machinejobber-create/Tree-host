import { NextResponse } from "next/server";
import { assemblyAIToken } from "@/lib/assemblyai";
import { captionUsageTicket } from "@/lib/accountUsage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A short-lived AssemblyAI streaming token, made from the key in Settings, so the page can
// open AssemblyAI's WebSocket directly.
const KEY_PATTERN = /^[\x21-\x7e]{8,300}$/;
export async function POST(request: Request) {
  const apiKey = request.headers.get("x-assemblyai-key")?.trim() ?? "";
  if (!KEY_PATTERN.test(apiKey)) {
    return NextResponse.json({ error: "Add your AssemblyAI API key in Settings for live captions." }, { status: 401 });
  }
  const result = await assemblyAIToken(apiKey);
  return result.token
    ? NextResponse.json({ token: result.token, usageTicket: captionUsageTicket(request, "assemblyai", apiKey) }, { headers: { "Cache-Control": "no-store" } })
    : NextResponse.json({ error: result.error }, { status: result.status });
}
