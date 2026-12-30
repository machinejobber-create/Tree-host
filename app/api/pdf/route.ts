import { recordAccountReport } from "@/lib/accountUsage";
import { NextRequest, NextResponse } from "next/server";
import { DocumentInputError, parseOcrPages } from '@/lib/documentText';
import { deleteAllDocuments, deleteDocument, listDocuments, uploadDocument, warmLibrary } from '@/lib/documentStore';
import { InvalidRequestError, readKeys, redact, type DocScope } from '@/lib/requestKeys';
import { deleteAllDocumentTexts, deleteDocumentText, isLocalRequest, saveDocumentText } from '@/lib/localStore';

export const runtime = 'nodejs';
// The document list must never be served from a build-time cache.
export const dynamic = 'force-dynamic';

// Documents belong to one session: the customer's Pinecone key, index, and the session's
// namespace all come from request headers (see lib/requestKeys.ts).
// When the app runs on this computer, each document's full text is also kept in its data
// folder (lib/localStore.ts), where the study step reads it.
async function scopeOf(request: NextRequest): Promise<DocScope | NextResponse> {
  try {
    const { docs } = readKeys(request);
    if (docs) return docs;
    return NextResponse.json({ error: 'Add your Pinecone API key in Settings to use documents.' }, { status: 401 });
  } catch (error) {
    if (error instanceof InvalidRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}

function failure(action: string, error: unknown, scope: DocScope) {
  if (error instanceof DocumentInputError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  const raw = error instanceof Error ? redact(error.message, scope.apiKey) : 'Unknown error';
  // A connection failure's own reason (for example ECONNRESET or ENOTFOUND) is in its cause.
  const cause = (error as { cause?: { cause?: { code?: string }; code?: string; message?: string } })?.cause;
  const reason = cause?.cause?.code ?? cause?.code ?? cause?.message;
  console.error(`Document ${action} error:`, raw, reason ? `(${redact(String(reason), scope.apiKey)})` : '');
  const status = (error as { name?: string })?.name;
  const message = status === 'PineconeAuthorizationError'
    ? 'Pinecone rejected your API key. Check it in Settings.'
    : status === 'PineconeNotFoundError'
      ? `Pinecone index "${scope.indexName}" was not found. Create it in Settings.`
      : raw.startsWith('Pinecone')
        ? raw
        : `Document ${action} failed. Check your Pinecone settings.`;
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const scope = await scopeOf(request);
  if (scope instanceof NextResponse) return scope;
  // The page lists documents on load: a good moment to load the search library in the background.
  warmLibrary(scope);
  try {
    return NextResponse.json({ documents: await listDocuments(scope) });
  } catch (error) {
    return failure('listing', error, scope);
  }
}

export async function POST(request: NextRequest) {
  const scope = await scopeOf(request);
  if (scope instanceof NextResponse) return scope;
  try {
    const form = await request.formData();
    const file = form.get("file");
    // Text of scanned pages, read by OCR in the page before upload (lib/ocr.ts).
    const ocr = parseOcrPages(form.get("ocr"));
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }
    // The text stays on the server (and this computer); the page only gets the summary.
    const { text, pageTexts, paged, ...result } = await uploadDocument(scope, file, embedTokens =>
      recordAccountReport(request, { pinecone: scope.apiKey }, { embedTokens }), ocr);
    if (isLocalRequest(request)) {
      await saveDocumentText(scope.namespace, { filename: result.filename, chunks: result.chunks, text, pages: pageTexts, paged })
        .catch(error => console.error('Saving the document text on this computer failed:', error instanceof Error ? error.message : error));
    }
    return NextResponse.json({ message: "Document uploaded successfully", ...result });
  } catch (error) {
    return failure('upload', error, scope);
  }
}

/** `?filename=` deletes one document; `?all=1` deletes all of the session's documents. */
export async function DELETE(request: NextRequest) {
  const scope = await scopeOf(request);
  if (scope instanceof NextResponse) return scope;
  const filename = request.nextUrl.searchParams.get("filename");
  const all = request.nextUrl.searchParams.get("all") === "1";
  if (!filename && !all) {
    return NextResponse.json({ error: "No filename provided" }, { status: 400 });
  }
  try {
    const removed = all ? await deleteAllDocuments(scope) : await deleteDocument(scope, filename!);
    if (isLocalRequest(request)) {
      await (all ? deleteAllDocumentTexts(scope.namespace) : deleteDocumentText(scope.namespace, filename!)).catch(() => {});
    }
    return NextResponse.json({ message: "Deleted", removed });
  } catch (error) {
    return failure('delete', error, scope);
  }
}
