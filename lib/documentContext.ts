import type { Citation, RAGResponse } from "./agents/ragOrchestrator";
import { joinChunks, type DocumentChunk } from "./documentStore";
import type { PromptMessages } from "./prompts";
import { fitsTokens, fitTokens, tokenCount as tokens } from "./tokenBudget";
import { answerBudget } from "./answerBudget";
import { sourceTitle } from "./retrieval/labels";

/** Keep source labels and citations aligned when cached or web-only results need trimming. */
export function limitSourceContext(rag: RAGResponse, limit = answerBudget.documents): RAGResponse {
  if (fitsTokens(rag.context, limit)) return rag;
  const blocks = rag.context.split(/\n\n(?=\[Source \d+\])/);
  const selected: string[] = [];
  let remaining = limit;
  for (const block of blocks) {
    const cost = tokens(block) + 2;
    if (cost <= remaining) {
      selected.push(block);
      remaining -= cost;
      continue;
    }
    if (remaining > 32) selected.push(fitTokens(block.replace("(complete document)", "(excerpt)"), remaining - 2));
    break;
  }
  return { ...rag, context: selected.join("\n\n"), citations: rag.citations.slice(0, selected.length) };
}

function sourceOrder(chunk: DocumentChunk) {
  return chunk.chunkIndex ?? Number(/(?:#|-chunk-)(\d+)$/.exec(chunk.id)?.[1] ?? 0);
}

/** Use retrieved hits first when space is tight, while keeping adjacent source text in reading order. */
export function includeOriginalDocuments(
  rag: RAGResponse, chunks: DocumentChunk[], emptyDocumentPrompt: PromptMessages,
  reservedOutput: number, contextWindow = 131_072,
): RAGResponse {
  if (!chunks.length) return rag;
  const web = rag.sourceKind === "web";
  const base = web ? rag.context : "";
  // Leave space for the chat template and boundaries between messages.
  const baseCost = tokens(base);
  const budget = Math.min(answerBudget.documents, contextWindow - reservedOutput - 512
    - tokens(emptyDocumentPrompt.system) - tokens(emptyDocumentPrompt.user)) - baseCost;
  const withoutSources = { ...rag, context: "", citations: [], sourceKind: "none" as const };
  if (budget <= 0) return withoutSources;
  const priority = new Map(rag.rankedChunkIds?.map((id, i) => [id, i]));
  // Check complete documents first: adjacent chunks share text, so budgeting each chunk
  // separately would sometimes discard material that actually fits after removing overlap.
  if (chunks.reduce((sum, chunk) => sum + chunk.content.length, 0) <= budget * 8) {
    const all = new Map<string, DocumentChunk[]>();
    for (const chunk of chunks) {
      const file = all.get(chunk.filename);
      if (file) file.push(chunk);
      else all.set(chunk.filename, [chunk]);
    }
    const complete = renderSources(rag, all, priority);
    if (tokens(complete.context) <= budget + baseCost) return complete;
  }
  const ranked = [...chunks].sort((a, b) =>
    (priority.get(a.id) ?? Infinity) - (priority.get(b.id) ?? Infinity)
    || a.filename.localeCompare(b.filename) || sourceOrder(a) - sourceOrder(b));
  const selected = new Map<string, DocumentChunk[]>();
  let remaining = budget;
  for (const chunk of ranked) {
    if (remaining < 32) break;
    if (!chunk.content.trim()) continue;
    // Bound each chunk separately, including a source label even if it will join a previous chunk.
    const cost = tokens(chunk.content) + tokens(chunk.filename) + 32;
    if (cost > remaining) continue;
    remaining -= cost;
    const file = selected.get(chunk.filename);
    if (file) file.push(chunk);
    else selected.set(chunk.filename, [chunk]);
  }
  if (!selected.size) return tokens(rag.context) <= budget + baseCost ? rag : withoutSources;

  return renderSources(rag, selected, priority);
}

function renderSources(rag: RAGResponse, selected: Map<string, DocumentChunk[]>, priority: Map<string, number>): RAGResponse {
  const web = rag.sourceKind === "web";
  const blocks = web ? [rag.context] : [];
  const citations: Citation[] = web ? [...rag.citations] : [];
  for (const [filename, parts] of Array.from(selected)) {
    parts.sort((a, b) => sourceOrder(a) - sourceOrder(b));
    const groups: DocumentChunk[][] = [];
    for (const part of parts) {
      const last = groups[groups.length - 1];
      if (last && sourceOrder(part) === sourceOrder(last[last.length - 1]) + 1) last.push(part);
      else groups.push([part]);
    }
    for (const group of groups) {
      const first = group[0], last = group[group.length - 1];
      const full = first.chunkCount === group.length && first.chunkIndex === 0;
      const pages = first.paged && first.startPage
        ? first.startPage === last.endPage ? `Page ${first.startPage}` : `Pages ${first.startPage}-${last.endPage}`
        : undefined;
      const text = joinChunks(group);
      const match = group.reduce((best, part) =>
        (priority.get(part.id) ?? Infinity) < (priority.get(best.id) ?? Infinity) ? part : best, first);
      const snippet = match.content.slice(0, 220);
      const title = sourceTitle({ filename, docType: first.docType, section: full ? undefined : match.section, pages, completeness: full ? "complete" : "excerpt" });
      blocks.push(`[Source ${citations.length + 1}] ${title}\n${text}`);
      citations.push({ source: filename, filename, content: snippet, contextSnippet: snippet,
        score: rag.citations.find(c => c.filename === filename)?.score ?? 0,
        sourceType: /\.pdf$/i.test(filename) ? "pdf" : "document", page: match.startPage,
        startPage: first.startPage, endPage: last.endPage, pageRange: pages });
    }
  }
  return { ...rag, sourceKind: "documents", context: blocks.join("\n\n"), citations };
}
