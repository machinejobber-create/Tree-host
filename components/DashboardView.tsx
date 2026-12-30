"use client";
import { FileText, Plus, Star } from "lucide-react";

import { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import { downloadInterviewText, downloadSessionFile, sessionToMarkdown, type Session } from "@/lib/sessions";
import { CopyButton } from "@/components/CopyButton";

interface DashboardViewProps {
  sessions: Session[];
  currentId: string;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onToggleStar: (sessionId: string, answerId: string) => void;
  onNewInterview: () => void;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function duration(session: Session) {
  const times = session.messages.map(m => new Date(m.timestamp).getTime()).filter(Number.isFinite);
  if (times.length < 2) return null;
  const minutes = Math.round((Math.max(...times) - Math.min(...times)) / 60_000);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function DashboardView({ sessions, currentId, onOpen, onDelete, onRename, onToggleStar, onNewInterview }: DashboardViewProps) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [starredOnly, setStarredOnly] = useState(false);

  const stats = useMemo(() => {
    const weekAgo = Date.now() - WEEK_MS;
    return {
      total: sessions.length,
      thisWeek: sessions.filter(s => new Date(s.createdAt).getTime() >= weekAgo).length,
      answers: sessions.reduce((sum, s) => sum + s.answers.length, 0),
      starred: sessions.reduce((sum, s) => sum + s.answers.filter(a => a.starred).length, 0),
    };
  }, [sessions]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(s =>
      [s.title, s.prompt, s.transcript, ...s.documents.map(d => d.filename), ...s.answers.map(a => a.text)]
        .some(text => text.toLowerCase().includes(q)));
  }, [sessions, query]);

  const selected = sessions.find(s => s.id === selectedId);

  if (selected) {
    const answers = starredOnly ? selected.answers.filter(a => a.starred) : selected.answers;
    return (
      <div className="space-y-4 p-4">
        <button type="button" onClick={() => setSelectedId(null)} className="text-sm text-blue-600 underline hover:text-blue-800">
          ← All sessions
        </button>
        <div className="flex flex-wrap items-center gap-3">
          <input
            aria-label="Session name"
            value={selected.title}
            onChange={e => onRename(selected.id, e.target.value.slice(0, 80))}
            className="min-w-0 flex-1 rounded border border-transparent px-1 text-xl font-bold text-gray-800 font-poppins hover:border-gray-200 focus:border-blue-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => onOpen(selected.id)}
            className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {selected.id === currentId ? "Back to interview" : "Resume"}
          </button>
          <button type="button" onClick={() => downloadSessionFile(selected.title, sessionToMarkdown(selected), "md")} className="rounded border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">
            Export (.md)
          </button>
          <button type="button" onClick={() => downloadInterviewText(selected)} className="rounded border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">Save as TXT</button>
          <button
            type="button"
            onClick={() => { onDelete(selected.id); setSelectedId(null); }}
            className="rounded border border-red-200 px-3 py-2 text-sm text-red-600 hover:bg-red-50"
          >
            Delete
          </button>
        </div>
        <p className="text-sm text-gray-600">
          {formatDate(selected.createdAt)}
          {duration(selected) && ` · ${duration(selected)}`}
          {selected.documents.length > 0 && ` · Documents: ${selected.documents.map(d => d.filename).join(", ")}`}
        </p>
        {selected.prompt && (
          <details className="rounded border border-gray-200 bg-gray-50 p-3 text-sm">
            <summary className="cursor-pointer font-medium text-gray-700">Prompt</summary>
            <p className="mt-2 whitespace-pre-wrap text-gray-700">{selected.prompt}</p>
          </details>
        )}

        <div className="grid gap-4 lg:grid-cols-5">
          <section className="lg:col-span-3 rounded-lg border border-gray-200 bg-white">
            <div className="flex items-center justify-between border-b bg-gray-50 px-4 py-2">
              <h3 className="font-semibold text-gray-800">Answers ({selected.answers.length})</h3>
              <label className="flex items-center gap-2 text-xs text-gray-600">
                <input type="checkbox" checked={starredOnly} onChange={e => setStarredOnly(e.target.checked)} />
                Starred only
              </label>
            </div>
            <div className="max-h-[70vh] space-y-3 overflow-y-auto p-4">
              {answers.length === 0 && <p className="text-sm text-gray-400">No answers{starredOnly ? " starred" : ""}.</p>}
              {answers.map(answer => (
                <article key={answer.id} className={`rounded border p-3 ${answer.starred ? "border-amber-300 bg-amber-50" : "border-gray-200"}`}>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
                    <span>
                      {new Date(answer.createdAt).toLocaleTimeString()}
                      {answer.mode === "summarizer" && " · Summary"}
                    </span>
                    <div className="flex items-center gap-3">
                      <CopyButton text={answer.text} />
                      <button
                        type="button"
                        aria-pressed={answer.starred}
                        onClick={() => onToggleStar(selected.id, answer.id)}
                        className={answer.starred ? "text-amber-600 hover:text-amber-700" : "hover:text-amber-600"}
                      >
                        <Star aria-hidden className="mr-1 inline h-3.5 w-3.5 align-[-2px]" fill={answer.starred ? "currentColor" : "none"} />{answer.starred ? "Starred" : "Star"}
                      </button>
                    </div>
                  </div>
                  {answer.question && (
                    <p className="mb-2 text-sm italic text-blue-900">&ldquo;{answer.question}&rdquo;</p>
                  )}
                  <div className="space-y-2 text-sm leading-relaxed text-gray-800 [&_p]:whitespace-pre-wrap">
                    <ReactMarkdown>{answer.text}</ReactMarkdown>
                  </div>
                </article>
              ))}
            </div>
          </section>

          <section className="lg:col-span-2 rounded-lg border border-gray-200 bg-white">
            <div className="border-b bg-gray-50 px-4 py-2">
              <h3 className="font-semibold text-gray-800">Captions ({selected.messages.length})</h3>
            </div>
            <div className="max-h-[70vh] space-y-2 overflow-y-auto p-4 text-sm">
              {selected.messages.length === 0 && (
                selected.transcript.trim()
                  ? <p className="whitespace-pre-wrap text-gray-700">{selected.transcript}</p>
                  : <p className="text-gray-400">No captions.</p>
              )}
              {selected.messages.map(message => (
                <p key={message.id} className="text-gray-800">
                  <span className="mr-2 text-xs text-gray-400">{new Date(message.timestamp).toLocaleTimeString()}</span>
                  {message.text}
                </p>
              ))}
            </div>
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-gray-800 font-poppins">Dashboard</h2>
        <button type="button" onClick={onNewInterview} className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
          <Plus aria-hidden className="mr-1 inline h-4 w-4 align-[-3px]" />New interview
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Sessions", stats.total],
          ["This week", stats.thisWeek],
          ["Answers", stats.answers],
          ["Starred answers", stats.starred],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-gray-200 bg-white p-4">
            <div className="text-2xl font-semibold text-gray-900">{value}</div>
            <div className="text-xs text-gray-500">{label}</div>
          </div>
        ))}
      </div>

      <input
        type="search"
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder="Search sessions (name, captions, answers, documents)"
        aria-label="Search sessions"
        className="w-full rounded border border-gray-300 px-3 py-2 text-sm focus:border-blue-400 focus:outline-none"
      />

      {filtered.length === 0 ? (
        <p className="py-10 text-center text-sm text-gray-500">
          {sessions.length ? "No session matches your search." : "No saved sessions yet. Sessions are saved automatically once they have captions, answers, a prompt, or documents."}
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map(session => (
            <button
              key={session.id}
              type="button"
              onClick={() => setSelectedId(session.id)}
              className={`rounded-lg border bg-white p-4 text-left shadow-sm transition hover:border-blue-300 hover:shadow ${session.id === currentId ? "border-blue-400" : "border-gray-200"}`}
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="font-semibold text-gray-800 line-clamp-2">{session.title}</h3>
                {session.id === currentId && <span className="shrink-0 rounded bg-blue-100 px-2 py-0.5 text-[11px] text-blue-700">Open now</span>}
              </div>
              <p className="mt-1 text-xs text-gray-500">
                {formatDate(session.createdAt)}
                {duration(session) && ` · ${duration(session)}`}
              </p>
              <p className="mt-2 text-xs text-gray-600">
                {session.answers.length} answer{session.answers.length === 1 ? "" : "s"}
                {session.answers.some(a => a.starred) && ` · ${session.answers.filter(a => a.starred).length} ★`}
                {` · ${session.messages.length} caption${session.messages.length === 1 ? "" : "s"}`}
              </p>
              {session.documents.length > 0 && (
                <p className="mt-1 truncate text-xs text-gray-500"><FileText aria-hidden className="mr-1 inline h-3 w-3 align-[-2px]" />{session.documents.map(d => d.filename).join(", ")}</p>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
