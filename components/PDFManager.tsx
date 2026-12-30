"use client";
import { FileText, Library, Lightbulb, Loader2, PenLine, RefreshCw, Trash2, Upload } from "lucide-react";
import { StatusText } from "@/components/ui/status-text";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Label } from "@/components/ui/label";
import { apiHeaders, useKeys } from "@/lib/settings";
import type { SessionDocument } from "@/lib/sessions";
import { MAX_PROMPT_CHARS, type SessionKnowledge } from "@/lib/knowledge";
import { KnowledgeStudy } from "@/components/KnowledgeStudy";


interface PDFManagerProps {
  // Candidate's own instructions and notes, sent with every answer.
  notes: string;
  onNotesChange: (notes: string) => void;
  // This session's documents live in their own namespace of the customer's Pinecone index.
  namespace: string;
  documents: SessionDocument[];
  onDocumentsChange: (documents: SessionDocument[]) => void;
  onOpenSettings?: () => void;
  // What the model studied from this session's documents and prompt.
  knowledge: SessionKnowledge | undefined;
  onKnowledgeChange: (knowledge: SessionKnowledge | undefined) => void;
}

const sameDocuments = (a: SessionDocument[], b: SessionDocument[]) =>
  a.length === b.length && a.every((doc, i) => doc.filename === b[i].filename && doc.chunks === b[i].chunks);

export function PDFManager({ notes, onNotesChange, namespace, documents, onDocumentsChange, onOpenSettings, knowledge, onKnowledgeChange }: PDFManagerProps) {
  const keys = useKeys();
  const headers = useMemo(() => apiHeaders(keys, namespace), [keys, namespace]);
  const hasPinecone = !!keys.pinecone;
  const [uploading, setUploading] = useState(false);
  // Edits stay a draft until "Apply prompt"; answers only use the applied prompt.
  const [draft, setDraft] = useState(notes);
  const [justApplied, setJustApplied] = useState(false);
  // Show the saved prompt once it loads from the browser.
  useEffect(() => { setDraft(notes); }, [notes]);
  // Whitespace-only differences (e.g. a trailing newline) do not count as unapplied changes.
  const hasChanges = draft.trim() !== notes.trim();

  const applyNotes = () => {
    // Trim both copies so the status matches what was applied.
    const applied = draft.trim();
    setDraft(applied);
    onNotesChange(applied);
    setJustApplied(true);
    setTimeout(() => setJustApplied(false), 2500);
  };
  const [uploadStatus, setUploadStatus] = useState<string>("");
  // Shown from the session at once, then confirmed against the index.
  const [uploadedFiles, setUploadedFiles] = useState<SessionDocument[]>(documents);
  // True once the list is confirmed by the index (the study waits for it).
  const [listLoaded, setListLoaded] = useState(false);
  const onDocumentsChangeRef = useRef(onDocumentsChange);
  onDocumentsChangeRef.current = onDocumentsChange;
  const updateFiles = useCallback((update: (files: SessionDocument[]) => SessionDocument[]) => {
    setUploadedFiles(prev => {
      const next = update(prev).sort((a, b) => a.filename.localeCompare(b.filename));
      if (!sameDocuments(prev, next)) onDocumentsChangeRef.current(next);
      return next;
    });
  }, []);

  // The index is the source of truth; this also loads the session's search library early.
  const refreshFiles = useCallback(async () => {
    if (!hasPinecone) return;
    try {
      const response = await fetch("/api/pdf", { headers, cache: "no-store" });
      const result = await response.json();
      if (response.ok) {
        updateFiles(() => result.documents);
        setListLoaded(true);
      }
      else setUploadStatus(`❌ Could not load documents: ${result.error}`);
    } catch {
      setUploadStatus("❌ Could not load documents: Network error");
    }
  }, [headers, hasPinecone, updateFiles]);

  useEffect(() => { refreshFiles(); }, [refreshFiles]);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!/\.(pdf|txt|docx)$/i.test(file.name)) {
      setUploadStatus("❌ Please select a PDF, TXT, or DOCX file");
      return;
    }

    setUploading(true);
    setUploadStatus("📄 Uploading document...");

    try {
      const formData = new FormData();
      formData.append("file", file);

      // Scanned PDF pages (images) are read here first, on this computer (lib/ocr.ts).
      let ocrSkipped: number[] = [];
      if (/\.pdf$/i.test(file.name)) {
        try {
          const { readScannedPages, MAX_OCR_PAGES } = await import("@/lib/ocr");
          const ocr = await readScannedPages(file, progress => {
            if (progress.step === "loading") setUploadStatus("🔎 Scanned pages found: loading text recognition (about 10 MB the first time)...");
            if (progress.step === "reading") setUploadStatus(`🔎 Reading scanned page ${progress.page} (${progress.done + 1} of ${progress.total})...`);
          });
          if (Object.keys(ocr.pages).length) formData.append("ocr", JSON.stringify(ocr.pages));
          ocrSkipped = ocr.skipped;
          if (ocrSkipped.length) console.warn(`OCR read the first ${MAX_OCR_PAGES} scanned pages only.`);
          setUploadStatus("📄 Uploading document...");
        } catch (error) {
          // Without OCR the upload still works; scanned pages are reported as skipped.
          console.warn("Reading scanned pages failed:", error);
          setUploadStatus("📄 Uploading document (scanned pages could not be read here)...");
        }
      }

      const response = await fetch("/api/pdf", {
        method: "POST",
        headers,
        body: formData,
      });

      const result = await response.json();

      if (response.ok) {
        const ocrNote = result.ocrPages?.length ? ` — ${result.ocrPages.length} scanned page${result.ocrPages.length === 1 ? "" : "s"} read by text recognition` : "";
        const imageNote = result.imagePages?.length
          ? ` — page${result.imagePages.length === 1 ? "" : "s"} ${result.imagePages.join(", ")} ${result.imagePages.length === 1 ? "is an image" : "are images"} with no readable text, so ${result.imagePages.length === 1 ? "it was" : "they were"} skipped${ocrSkipped.length ? " (text recognition reads up to 40 pages)" : ""}`
          : "";
        setUploadStatus(`✅ ${result.filename} uploaded (${result.chunks} sections${result.pages ? `, ${result.pages} pages` : ""})${ocrNote}${imageNote}`);
        updateFiles(prev => [
          ...prev.filter(f => f.filename !== result.filename),
          { filename: result.filename, chunks: result.chunks },
        ]);
        
        // Clear status after 3 seconds
        setTimeout(() => setUploadStatus(""), 3000);
      } else {
        setUploadStatus(`❌ Upload failed: ${result.error}`);
      }
    } catch (error) {
      setUploadStatus("❌ Upload failed: Network error");
      console.error("Upload error:", error);
    } finally {
      setUploading(false);
      // Reset file input
      if (event.target) {
        event.target.value = "";
      }
    }
  };

  // Documents uploaded with an older version are indexed again in the current format.
  const [reindexing, setReindexing] = useState(false);
  const handleReindex = async () => {
    setReindexing(true);
    setUploadStatus("🔄 Updating documents to the latest search format...");
    try {
      const response = await fetch("/api/pdf/reindex", { method: "POST", headers });
      const result = await response.json();
      if (!response.ok) {
        setUploadStatus(`❌ Update failed: ${result.error}`);
        return;
      }
      const { updated, current, failed } = result as { updated: SessionDocument[]; current: string[]; failed: { filename: string; error: string }[] };
      if (updated.length) {
        updateFiles(prev => prev.map(file => updated.find(u => u.filename === file.filename) ?? file));
      }
      const parts = [
        updated.length ? `✅ Updated ${updated.length} document${updated.length === 1 ? "" : "s"}` : "",
        current.length ? `${current.length} already up to date` : "",
        ...failed.map(f => `❌ ${f.filename}: ${f.error}`),
      ].filter(Boolean);
      setUploadStatus(parts.join(" · ") || "No documents to update.");
      if (!failed.length) setTimeout(() => setUploadStatus(""), 5000);
    } catch {
      setUploadStatus("❌ Update failed: Network error");
    } finally {
      setReindexing(false);
    }
  };

  const handleDeleteFile = async (filename: string) => {
    try {
      const response = await fetch(`/api/pdf?filename=${encodeURIComponent(filename)}`, {
        method: "DELETE",
        headers,
      });

      const result = await response.json();

      if (response.ok) {
        updateFiles(prev => prev.filter(f => f.filename !== filename));
        setUploadStatus(`✅ ${filename} deleted successfully!`);
        setTimeout(() => setUploadStatus(""), 3000);
      } else {
        setUploadStatus(`❌ Delete failed: ${result.error}`);
      }
    } catch (error) {
      setUploadStatus("❌ Delete failed: Network error");
      console.error("Delete error:", error);
    }
  };

  return (
    <div className="border border-gray-300 rounded-lg p-4 bg-gray-50">
      <div className="flex flex-wrap items-center justify-between gap-1 mb-3">
        <Label className="flex items-center gap-1.5 text-green-800 font-medium"><Library aria-hidden className="h-4 w-4" />Knowledge base (this session)</Label>
        <span className="text-xs text-gray-500">PDF, TXT, DOCX (up to 10 MB)</span>
      </div>
      
      <div className="space-y-3">
        {/* Prompt: instructions and notes the model follows in every answer */}
        <div className="space-y-1">
          <Label htmlFor="candidate-notes" className="text-xs font-medium text-gray-700">
            <PenLine aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1" />Your prompt (instructions &amp; notes)
          </Label>
          <textarea
            id="candidate-notes"
            value={draft}
            onChange={e => setDraft(e.target.value.slice(0, MAX_PROMPT_CHARS))}
            onKeyDown={e => {
              // Ctrl+Enter applies (and must not trigger the page's Process shortcut).
              if (e.ctrlKey && e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                if (hasChanges) applyNotes();
              }
            }}
            maxLength={MAX_PROMPT_CHARS}
            rows={5}
            placeholder={[
              "Applied for Senior Full-Stack Engineer at Hotelier.",
              "Keep answers confident and practical; mention AI agent work when relevant.",
              "I've used Supabase in two side projects.",
            ].join("\n")}
            className="w-full resize-y rounded border border-gray-300 bg-white p-2 text-xs focus:border-blue-400 focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span role="status" className={`text-[11px] ${hasChanges ? "text-amber-700" : "text-green-700"}`}>
              {hasChanges
                ? "Not applied yet: answers still use the previous prompt."
                : justApplied
                  ? "✓ Applied. Used from the next answer."
                  : notes
                    ? "✓ Applied to every answer."
                    : "No prompt applied."}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-gray-500">{draft.length}/{MAX_PROMPT_CHARS}</span>
              {hasChanges && (
                <button
                  type="button"
                  onClick={() => setDraft(notes)}
                  className="text-[11px] text-gray-500 underline hover:text-gray-700"
                >
                  Discard
                </button>
              )}
              <button
                type="button"
                onClick={applyNotes}
                disabled={!hasChanges}
                title="Apply prompt (Ctrl+Enter in the box)"
                className="rounded bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-300"
              >
                Apply prompt
              </button>
            </div>
          </div>
          <p className="text-[11px] text-gray-500">Saved with this session. Facts here count as true about you.</p>
        </div>

        {!hasPinecone && (
          <div className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
            Documents need your Pinecone API key.{" "}
            {onOpenSettings && <button type="button" onClick={onOpenSettings} className="font-medium underline hover:text-amber-700">
              Open Settings
            </button>}
          </div>
        )}

        {/* Upload Section */}
        <div className={`flex items-center gap-2 ${hasPinecone ? "" : "hidden"}`}>
          <input
            type="file"
            accept=".pdf,.txt,.docx"
            onChange={handleFileUpload}
            disabled={uploading || !hasPinecone}
            className="hidden"
            id="pdf-upload"
          />
          <Label 
            htmlFor="pdf-upload" 
            className={`cursor-pointer inline-flex items-center px-3 py-2 text-xs border rounded 
              ${uploading 
                ? 'bg-gray-200 text-gray-500 cursor-not-allowed' 
                : 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
              }`}
          >
            {uploading ? <><Loader2 aria-hidden className="mr-1.5 h-3.5 w-3.5 animate-spin" />Uploading...</> : <><Upload aria-hidden className="mr-1.5 h-3.5 w-3.5" />Upload Document</>}
          </Label>
        </div>

        {/* Status Message */}
        {uploadStatus && (
          <div className="text-xs p-2 rounded bg-white border">
            <StatusText text={uploadStatus} />
          </div>
        )}

        {/* Uploaded Files List */}
        {uploadedFiles.length > 0 && (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-xs text-gray-600 font-medium">Uploaded Documents:</span>
              <button
                type="button"
                onClick={handleReindex}
                disabled={reindexing || uploading}
                title="Re-reads documents uploaded with an older version (sections, document types) so search finds them better. Documents already up to date are skipped."
                className="flex items-center gap-1 text-[11px] text-blue-700 underline hover:text-blue-900 disabled:cursor-not-allowed disabled:text-gray-400 disabled:no-underline"
              >
                <RefreshCw aria-hidden className={`h-3 w-3 ${reindexing ? "animate-spin" : ""}`} />{reindexing ? "Updating…" : "Update to latest search format"}
              </button>
            </div>
            {uploadedFiles.map(({ filename, chunks }) => (
              <div key={filename} className="flex flex-wrap items-center justify-between gap-1 bg-white p-2 rounded border text-xs">
                <span className="min-w-0 break-all text-gray-700"><FileText aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-gray-400" />{filename} <span className="text-gray-400">· {chunks} sections</span></span>
                <button
                  onClick={() => handleDeleteFile(filename)}
                  className="flex items-center gap-1 text-red-500 hover:text-red-700 px-2 py-1 rounded border border-red-200 hover:bg-red-50"
                >
                  <Trash2 aria-hidden className="h-3.5 w-3.5" />Delete
                </button>
              </div>
            ))}
          </div>
        )}

        {/* What the model studied from the documents and the prompt */}
        <KnowledgeStudy
          documents={hasPinecone ? (listLoaded ? uploadedFiles : null) : []}
          prompt={notes}
          knowledge={knowledge}
          onKnowledgeChange={onKnowledgeChange}
          headers={headers}
          canStudy={!!keys.groq}
        />

        {/* Info */}
        <div className="text-xs text-gray-500">
          <Lightbulb aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1 text-amber-500" />Answers in this session use only these documents. Uploading a file with the same name replaces the old version.
        </div>
      </div>
    </div>
  );
}
