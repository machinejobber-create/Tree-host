import { NextRequest, NextResponse } from "next/server";
import { recordAccountReport } from "@/lib/accountUsage";
import { DocumentInputError } from "@/lib/documentText";
import { isCurrentFormat, listDocuments, reindexDocument } from "@/lib/documentStore";
import { isLocalRequest, readDocumentTexts, saveDocumentText } from "@/lib/localStore";
import { InvalidRequestError, readKeys, redact } from "@/lib/requestKeys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Brings the session's documents up to the current search format (sections, context headers,
 * document types) without uploading them again. Documents already in the current format are
 * left as they are, so this costs nothing for them. Text comes from the copy kept on this
 * computer when there is one, else from the search index itself.
 *
 *   { updated: [{ filename, chunks }], current: [filename], failed: [{ filename, error }] }
 */
export async function POST(request: NextRequest) {
  let docs;
  try {
    docs = readKeys(request).docs;
  } catch (error) {
    if (error instanceof InvalidRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  if (!docs) return NextResponse.json({ error: "Add your Pinecone API key in Settings to use documents." }, { status: 401 });
  const scope = docs;
  const local = isLocalRequest(request);

  try {
    const listed = await listDocuments(scope);
    const saved = local ? await readDocumentTexts(scope.namespace).catch(() => []) : [];
    const updated: { filename: string; chunks: number }[] = [];
    const current: string[] = [];
    const failed: { filename: string; error: string }[] = [];
    for (const { filename, chunks } of listed) {
      if (await isCurrentFormat(scope, filename)) {
        current.push(filename);
        continue;
      }
      // A saved copy is used only when it belongs to the version that is indexed.
      const copy = saved.find(d => d.filename === filename && d.chunks === chunks && d.text.trim()) ?? null;
      try {
        const result = await reindexDocument(scope, filename, copy, embedTokens =>
          recordAccountReport(request, { pinecone: scope.apiKey }, { embedTokens }));
        updated.push({ filename, chunks: result.chunks });
        if (local) {
          await saveDocumentText(scope.namespace, { filename, chunks: result.chunks, text: result.text, pages: result.pages, paged: result.paged })
            .catch(() => {});
        }
      } catch (error) {
        const message = error instanceof DocumentInputError ? error.message : "Could not update this document. Upload it again.";
        if (!(error instanceof DocumentInputError)) console.error(`Re-index of ${filename} failed:`, error instanceof Error ? redact(error.message, scope.apiKey) : error);
        failed.push({ filename, error: message });
      }
    }
    return NextResponse.json({ updated, current, failed });
  } catch (error) {
    console.error("Re-index failed:", error instanceof Error ? redact(error.message, scope.apiKey) : error);
    return NextResponse.json({ error: "Could not update the documents. Check your Pinecone settings." }, { status: 500 });
  }
}
