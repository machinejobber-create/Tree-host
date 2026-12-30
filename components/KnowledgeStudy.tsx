"use client";
import { AlertTriangle, Brain, CheckCircle2, FileText, Loader2, PenLine, RotateCcw, ShieldCheck, X, XCircle } from "lucide-react";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { materialSignature, MAX_REMOVED_FACTS, type SessionKnowledge } from "@/lib/knowledge";
import { normalizeText, type FitStatus } from "@/lib/studyFacts";
import type { SessionDocument } from "@/lib/sessions";
import { recordUsage } from "@/lib/usage";

// Wait this long after the last change to the documents or prompt before studying, so
// several uploads in a row lead to one study.
const STUDY_DELAY_MS = 1500;

interface KnowledgeStudyProps {
  // The session's material: its documents (null while the list is still loading) and applied prompt.
  documents: SessionDocument[] | null;
  prompt: string;
  knowledge: SessionKnowledge | undefined;
  onKnowledgeChange: (knowledge: SessionKnowledge | undefined) => void;
  headers: Record<string, string>;
  canStudy: boolean;
}

const number = (value: number) => value.toLocaleString();
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const plural = (n: number, word: string) => `${number(n)} ${word}${n === 1 ? "" : "s"}`;

const FIT_STYLE: Record<FitStatus, { label: string; className: string }> = {
  strong: { label: "Strong", className: "bg-green-100 text-green-800" },
  partial: { label: "Partial", className: "bg-amber-100 text-amber-800" },
  gap: { label: "Gap", className: "bg-gray-100 text-gray-700" },
};

/**
 * Shows what the model studied from this session's documents and prompt: a log of the
 * steps that actually happened, and the knowledge profile it wrote. Studies again
 * automatically when the documents or the applied prompt change.
 */
export function KnowledgeStudy({ documents, prompt, knowledge, onKnowledgeChange, headers, canStudy }: KnowledgeStudyProps) {
  const [studying, setStudying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What the study is doing right now (long documents are read part by part).
  const [progress, setProgress] = useState<{ step: string; done: number; total: number; waiting?: number } | null>(null);
  // A study that failed is not retried automatically for the same material.
  const failedFor = useRef<string | null>(null);
  const onChange = useRef(onKnowledgeChange);
  onChange.current = onKnowledgeChange;

  // Facts the candidate removed: changes not yet studied, else those of the last study.
  const [pendingRemoved, setPendingRemoved] = useState<string[] | null>(null);
  const savedRemoved = knowledge?.removedFacts;
  const removed = useMemo(() => pendingRemoved ?? savedRemoved ?? [], [pendingRemoved, savedRemoved]);
  const removeFact = (text: string) => setPendingRemoved([...removed, normalizeText(text)].slice(-MAX_REMOVED_FACTS));
  const restoreFact = (key: string) => setPendingRemoved(removed.filter(r => r !== key));

  const hasMaterial = !!(documents?.length || prompt.trim());
  const signature = documents ? materialSignature(documents, prompt, removed) : null;
  const upToDate = !!knowledge && knowledge.signature === signature;

  const study = useCallback(async () => {
    if (!signature) return;
    setStudying(true);
    setError(null);
    setProgress(null);
    try {
      const response = await fetch("/api/knowledge/study", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ prompt, exclude: removed }),
      });
      if (!response.ok || !response.body) {
        const failure = await response.json().catch(() => ({}));
        throw new Error(failure.error || `Study failed (HTTP ${response.status}).`);
      }
      // A stream of JSON lines: progress, waits for the rate limit, then the result.
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let result: (Omit<SessionKnowledge, "signature"> & { type: string }) | null = null;
      const handle = (line: string) => {
        if (!line.trim()) return;
        const event = JSON.parse(line);
        if (event.type === "progress") setProgress({ step: event.step, done: event.done, total: event.total });
        else if (event.type === "waiting") setProgress(prev => (prev ? { ...prev, waiting: event.seconds } : prev));
        else if (event.type === "error") throw new Error(event.error);
        else if (event.type === "result") {
          result = event;
          recordUsage({ groq: event.usage, limits: event.limits });
        }
      };
      for (;;) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        lines.forEach(handle);
        if (done) break;
      }
      handle(buffer);
      if (!result) throw new Error("The study stopped before it finished. Try again.");
      const { type: _type, ...knowledgeResult } = result as Omit<SessionKnowledge, "signature"> & { type: string };
      failedFor.current = null;
      onChange.current({ ...knowledgeResult, signature });
      setPendingRemoved(null);
    } catch (failure) {
      failedFor.current = signature;
      setError(failure instanceof Error ? failure.message : "Study failed.");
    } finally {
      setStudying(false);
      setProgress(null);
    }
  }, [signature, prompt, removed, headers]);

  // Study (again) whenever the material changes; forget the study when nothing is left.
  useEffect(() => {
    if (!signature || studying) return;
    if (!hasMaterial) {
      if (knowledge) onChange.current(undefined);
      return;
    }
    if (upToDate || !canStudy || failedFor.current === signature) return;
    const timer = setTimeout(study, STUDY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [signature, hasMaterial, upToDate, canStudy, studying, knowledge, study]);

  if (!hasMaterial && !knowledge) {
    return (
      <p className="text-xs text-gray-500">
        <Brain aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-indigo-500" />Nothing to study yet. Upload a document or apply a prompt, and the model will study it here.
      </p>
    );
  }

  return (
    <div className="rounded border border-indigo-200 bg-white" data-testid="knowledge-study">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 bg-indigo-50 px-3 py-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900"><Brain aria-hidden className="h-3.5 w-3.5" />What the model learned (this session)</span>
        <button
          type="button"
          onClick={study}
          disabled={studying || !canStudy || !hasMaterial}
          className="text-[11px] font-medium text-indigo-700 underline hover:text-indigo-900 disabled:cursor-not-allowed disabled:text-gray-400 disabled:no-underline"
        >
          {studying ? "Studying…" : "Study again"}
        </button>
      </div>

      {/* Study log: only steps that actually happened. */}
      <ol className="space-y-1 px-3 py-2 text-[11px] text-gray-700" aria-label="Study log">
        {studying && (
          <li role="status" className="space-y-1">
            <div>
              <Loader2 aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 animate-spin" />{progress?.step ?? "Starting"}…
              {progress && progress.total > 1 && ` (${progress.done} of ${progress.total} steps done)`}
            </div>
            {progress && progress.total > 1 && (
              <div className="h-1.5 w-full overflow-hidden rounded bg-indigo-100" aria-hidden>
                <div className="h-full bg-indigo-500 transition-all" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
              </div>
            )}
            {progress?.waiting !== undefined && (
              <div className="text-amber-700">Groq&apos;s per-minute limit was reached; waiting {progress.waiting} s, then continuing.</div>
            )}
          </li>
        )}
        {!canStudy && !upToDate && <li className="text-amber-700"><AlertTriangle aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1" />Add your Groq API key in Settings so the model can study this material.</li>}
        {error && <li className="text-red-700"><XCircle aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1" />{error}</li>}
        {knowledge && (
          <>
            {knowledge.documents.map(doc => (
              <li key={doc.filename}>
                <FileText aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-gray-400" />{doc.filename}: read {doc.usedChars >= doc.chars
                  ? `all ${number(doc.chars)} characters`
                  : `the first ${number(doc.usedChars)} of ${number(doc.chars)} characters (${Math.round((doc.usedChars / doc.chars) * 100)}%)`}
                {doc.type && ` · ${doc.type.replace(/_/g, " ")}`}
                {(doc.parts ?? 1) > 1 && ` in ${doc.parts} parts, with facts from each`}
                {doc.source && ` · text from ${doc.source === "computer" ? "this computer" : "the search index"}`}
                {" "}· stored as {doc.chunks} searchable section{doc.chunks === 1 ? "" : "s"}
              </li>
            ))}
            {knowledge.factCheck && (
              <li data-testid="fact-check">
                <ShieldCheck aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-green-600" />
                {plural(knowledge.factCheck.kept, "fact")} checked against your documents
                {knowledge.stories?.length ? ` · ${number(knowledge.stories.length)} ready ${knowledge.stories.length === 1 ? "story" : "stories"}` : ""}
                {knowledge.factCheck.dropped ? ` · ${plural(knowledge.factCheck.dropped, "unsupported detail")} discarded` : ""}
                {knowledge.factCheck.removed ? ` · ${plural(knowledge.factCheck.removed, "fact")} removed by you` : ""}
                {knowledge.factCheck.unchecked ? ` · ${plural(knowledge.factCheck.unchecked, "document")} read without checks` : ""}
              </li>
            )}
            <li><PenLine aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-gray-400" />Your prompt: {knowledge.promptChars ? `${number(knowledge.promptChars)} characters read` : "none applied"}</li>
            <li>
              <Brain aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-indigo-400" />{knowledge.notesModel && <>Notes by <span className="font-mono">{knowledge.notesModel}</span>; </>}Studied by <span className="font-mono">{knowledge.model}</span> in {seconds(knowledge.studyMs)} (reading took {seconds(knowledge.readMs)}) · {new Date(knowledge.studiedAt).toLocaleString()}
            </li>
            {upToDate
              ? <li className="text-green-700"><CheckCircle2 aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1" />Sent with every answer in this session.</li>
              : !studying && <li className="text-amber-700"><AlertTriangle aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1" />The documents or prompt changed after this study{canStudy && !error ? "; studying again shortly." : "."}</li>}
          </>
        )}
      </ol>

      {knowledge && (
        <details open className="border-t border-indigo-100">
          <summary className="cursor-pointer px-3 py-1.5 text-[11px] font-medium text-indigo-800">Current knowledge</summary>
          <div className="max-h-80 overflow-y-auto px-3 pb-3 text-xs leading-relaxed text-gray-800 [&_h2]:mt-3 [&_h2]:text-xs [&_h2]:font-semibold [&_h2]:text-indigo-900 [&_ul]:list-disc [&_ul]:pl-4">
            <ReactMarkdown>{knowledge.profile}</ReactMarkdown>
          </div>
        </details>
      )}

      {!!knowledge?.fit?.length && (
        <details className="border-t border-indigo-100" data-testid="study-fit">
          <summary className="cursor-pointer px-3 py-1.5 text-[11px] font-medium text-indigo-800">Fit for the role ({knowledge.fit.filter(f => f.status === "strong").length} strong, {knowledge.fit.filter(f => f.status === "partial").length} partial, {knowledge.fit.filter(f => f.status === "gap").length} gaps)</summary>
          <ul className="space-y-1 px-3 pb-3 text-xs text-gray-800">
            {knowledge.fit.map((line, i) => (
              <li key={i}>
                <span className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${FIT_STYLE[line.status].className}`}>{FIT_STYLE[line.status].label}</span>
                {line.requirement}{line.evidence && <span className="text-gray-500"> — {line.evidence}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {!!knowledge?.stories?.length && (
        <details className="border-t border-indigo-100" data-testid="study-stories">
          <summary className="cursor-pointer px-3 py-1.5 text-[11px] font-medium text-indigo-800">Ready stories ({knowledge.stories.length})</summary>
          <div className="max-h-80 space-y-2 overflow-y-auto px-3 pb-3 text-xs text-gray-800">
            {knowledge.stories.map((story, i) => (
              <div key={i}>
                <div className="font-semibold text-indigo-900">{story.title}</div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-2">
                  {(["situation", "task", "action", "result"] as const).map(part => (
                    <div key={part} className="contents"><dt className="capitalize text-gray-500">{part}</dt><dd>{story[part]}</dd></div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </details>
      )}

      {!!(knowledge?.facts?.length || removed.length) && (
        <details className="border-t border-indigo-100" data-testid="study-facts">
          <summary className="cursor-pointer px-3 py-1.5 text-[11px] font-medium text-indigo-800">Checked facts ({knowledge?.facts?.length ?? 0}) — remove any that are wrong</summary>
          <div className="max-h-80 overflow-y-auto px-3 pb-3 text-xs text-gray-800">
            {Array.from(new Set((knowledge?.facts ?? []).map(f => f.file))).map(file => (
              <div key={file} className="mt-1">
                <div className="font-medium text-gray-600">{file}</div>
                <ul className="space-y-0.5">
                  {(knowledge?.facts ?? []).filter(f => f.file === file).map(fact => {
                    const pending = removed.includes(normalizeText(fact.text));
                    return (
                      <li key={fact.id} className={`flex items-start gap-1 ${pending ? "text-gray-400 line-through" : ""}`} title={`From the document: "${fact.quote}"`}>
                        <button type="button" onClick={() => removeFact(fact.text)} disabled={pending || studying} aria-label={`Remove: ${fact.text}`}
                          className="mt-0.5 shrink-0 text-gray-400 hover:text-red-600 disabled:opacity-40"><X className="h-3 w-3" aria-hidden /></button>
                        <span><span className="text-gray-500">{fact.kind}{fact.about ? ` · ${fact.about}` : ""}:</span> {fact.text}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {removed.length > 0 && (
              <div className="mt-2">
                <div className="font-medium text-gray-600">Removed by you (left out of every study)</div>
                <ul className="space-y-0.5">
                  {removed.map(key => (
                    <li key={key} className="flex items-start gap-1 text-gray-500">
                      <button type="button" onClick={() => restoreFact(key)} disabled={studying} aria-label={`Restore: ${key}`}
                        className="mt-0.5 shrink-0 hover:text-indigo-700 disabled:opacity-40"><RotateCcw className="h-3 w-3" aria-hidden /></button>
                      <span>{key}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      )}

      <p className="border-t border-indigo-100 px-3 py-1.5 text-[10px] text-gray-500">
        The model is not retrained. It reads all of this session&apos;s documents and its prompt (long documents
        part by part) as facts, keeps only facts whose words and numbers are really in your documents, and writes
        the profile, stories and fit above from them. The profile is sent with every answer, together with the most
        relevant document passages; the stories are searched like your documents.
      </p>
    </div>
  );
}
