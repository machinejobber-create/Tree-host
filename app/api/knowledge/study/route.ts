import { recordAccountReport } from "@/lib/accountUsage";
import { NextResponse } from "next/server";
import { loadStudyDocuments, studyMaterial, StudyError } from "@/lib/knowledgeStudy";
import { limitsFor } from "@/lib/rateBudget";
import { isLocalRequest } from "@/lib/localStore";
import { InvalidRequestError, readKeys, redact } from "@/lib/requestKeys";
import { indexStudy } from "@/lib/documentStore";
import { studyPassages } from "@/lib/studyFacts";
import { MAX_REMOVED_FACTS } from "@/lib/knowledge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The study step: reads ALL of the session's documents and the prompt, and has the model
 * write the session's knowledge profile (see lib/knowledgeStudy.ts).
 *
 * The answer is a stream of JSON lines, because studying long documents takes a while:
 *   {"type":"progress","step":"Taking notes: cv.pdf, part 2 of 5","done":1,"total":6}
 *   {"type":"waiting","seconds":12}      (Groq's per-minute limit; the study continues)
 *   {"type":"result", ...profile, model, documents, timings}  or  {"type":"error","error":"..."}
 */
export async function POST(request: Request) {
  let keys;
  try {
    keys = readKeys(request);
  } catch (error) {
    if (error instanceof InvalidRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  if (!keys.groq) return NextResponse.json({ error: "Add your Groq API key in Settings so the model can study your material." }, { status: 401 });
  const { prompt: rawPrompt, exclude: rawExclude } = await request.json().catch(() => ({}));
  const prompt = typeof rawPrompt === "string" ? rawPrompt.trim() : "";
  // Facts the candidate removed from earlier studies.
  const exclude = Array.isArray(rawExclude)
    ? rawExclude.filter((fact): fact is string => typeof fact === "string" && fact.length <= 600).slice(0, MAX_REMOVED_FACTS)
    : [];
  const onComputer = isLocalRequest(request);
  const groqKey = keys.groq;
  const docs = keys.docs;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (line: object) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`));
        } catch {
          // The page went away; the study stops at its next step.
        }
      };
      const started = Date.now();
      try {
        send({ type: "progress", step: "Reading your documents", done: 0, total: 1 });
        let documents;
        try {
          documents = await loadStudyDocuments(docs, onComputer);
        } catch (error) {
          console.error("Study: reading documents failed:", error instanceof Error ? redact(error.message, docs?.apiKey ?? "") : "unknown error");
          throw new StudyError("Could not read this session's documents. Check your Pinecone key in Settings.", 502);
        }
        const result = await studyMaterial({
          groqKey,
          model: keys.model,
          prompt,
          exclude,
          documents,
          saveOnComputer: onComputer,
          onEvent: send,
          signal: request.signal,
          readMs: Date.now() - started,
        });
        // The ready stories and the fit with the role become searchable with the documents,
        // so a matching question finds them. Best effort: the study is useful without it.
        if (docs) {
          try {
            send({ type: "progress", step: "Making the stories searchable", done: 1, total: 1 });
            const embedTokens = await indexStudy(docs, studyPassages(result.stories, result.fit));
            if (embedTokens) await recordAccountReport(request, { pinecone: docs.apiKey }, { embedTokens });
          } catch (error) {
            console.warn("Study: the stories could not be made searchable:", error instanceof Error ? redact(error.message, docs.apiKey) : "unknown error");
          }
          send({ type: "progress", step: "Done", done: 1, total: 1 });
        }
        const chars = result.documents.reduce((sum, d) => sum + d.chars, 0);
        const parts = result.documents.reduce((sum, d) => sum + (d.parts ?? 1), 0);
        console.log(`[study] ${result.documents.length} documents, ${chars} chars in ${parts} parts, read in ${result.readMs} ms, ${result.model} studied in ${result.studyMs} ms`);
        const models = Array.from(new Set(result.usage.map(u => u.model)));
        const limits = limitsFor(groqKey, models);
        await recordAccountReport(request, { groq: groqKey }, { groq: result.usage, limits });
        send({ type: "result", ...result, removedFacts: exclude, limits, studiedAt: new Date().toISOString() });
      } catch (error) {
        const message = error instanceof StudyError
          ? error.message
          : "The model could not study the material right now. Try again.";
        if (!(error instanceof StudyError)) console.error("Study failed:", error instanceof Error ? redact(error.message, groqKey) : "unknown error");
        send({ type: "error", error: message, status: error instanceof StudyError ? error.status : 502 });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
