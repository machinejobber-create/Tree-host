import { NextResponse } from "next/server";
import {
  deleteAllDocumentTexts, deleteStoredSession, isLocalRequest, isSessionId, isStoredSession, listStoredSessions,
  readStoredSession, writeStoredSession,
} from "@/lib/localStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Sessions saved in the data folder on this computer (see lib/localStore.ts).
// GET lists all (or `?id=` one), PUT saves one (`?keepNewer=1` keeps a newer saved copy),
// DELETE `?id=` removes one together with the local copies of its documents.

// A session with many hours of captions is a few megabytes.
const MAX_BYTES = 25 * 1024 * 1024;
const notFound = () => NextResponse.json({ error: "Not available" }, { status: 404 });

export async function GET(request: Request) {
  if (!isLocalRequest(request)) return notFound();
  const id = new URL(request.url).searchParams.get("id");
  if (id === null) return NextResponse.json({ sessions: await listStoredSessions() });
  if (!isSessionId(id)) return NextResponse.json({ error: "Invalid session id" }, { status: 400 });
  return NextResponse.json({ session: await readStoredSession(id) });
}

export async function PUT(request: Request) {
  if (!isLocalRequest(request)) return notFound();
  const text = await request.text();
  if (text.length > MAX_BYTES) return NextResponse.json({ error: "Session too large" }, { status: 413 });
  let session: unknown;
  try {
    session = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid data" }, { status: 400 });
  }
  if (!isStoredSession(session)) return NextResponse.json({ error: "Invalid session" }, { status: 400 });
  const keepNewer = new URL(request.url).searchParams.get("keepNewer") === "1";
  const stored = await writeStoredSession(session, { keepNewer });
  return NextResponse.json({ session: stored });
}

export async function DELETE(request: Request) {
  if (!isLocalRequest(request)) return notFound();
  const id = new URL(request.url).searchParams.get("id");
  if (!isSessionId(id)) return NextResponse.json({ error: "Invalid session id" }, { status: 400 });
  const existing = await readStoredSession(id);
  await deleteStoredSession(id);
  if (existing) await deleteAllDocumentTexts(existing.namespace as string);
  return NextResponse.json({ ok: true });
}
