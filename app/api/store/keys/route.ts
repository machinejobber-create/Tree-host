import { NextResponse } from "next/server";
import { deleteStoredKeys, isLocalRequest, readStoredKeys, writeStoredKeys } from "@/lib/localStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The API keys from Settings, saved in the data folder on this computer so every Chrome
// profile on it uses the same keys. Only reachable from this computer (lib/localStore.ts).

const MAX_BYTES = 8_192;
const FIELD = /^[A-Za-z]{1,32}$/;
const notFound = () => NextResponse.json({ error: "Not available" }, { status: 404 });

function denied(request: Request) {
  if (process.env.INTERVIEW_DESKTOP === "1" || !isLocalRequest(request)) return notFound();
}

export async function GET(request: Request) {
  const rejection = denied(request);
  if (rejection) return rejection;
  return NextResponse.json({ keys: await readStoredKeys() }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
  const rejection = denied(request);
  if (rejection) return rejection;
  const text = await request.text();
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "Too large" }, { status: 413 });
  let keys: unknown;
  try {
    keys = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid data" }, { status: 400 });
  }
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return NextResponse.json({ error: "Invalid data" }, { status: 400 });
  const clean = Object.fromEntries(Object.entries(keys as Record<string, unknown>)
    .filter(([name, value]) => FIELD.test(name) && typeof value === "string")
    .map(([name, value]) => [name, (value as string).trim().slice(0, 512)]));
  await writeStoredKeys(clean);
  return NextResponse.json({ ok: true });
}

export async function DELETE(request: Request) {
  const rejection = denied(request);
  if (rejection) return rejection;
  await deleteStoredKeys();
  return NextResponse.json({ ok: true });
}
