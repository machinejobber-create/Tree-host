"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle, BarChart3, ChevronsLeft, ChevronsRight, EyeOff, LayoutDashboard, Mic, Plus, Settings, Sparkles, type LucideIcon,
} from "lucide-react";
import { isDesktopApp } from "@/lib/desktop";
import { Copilot } from "@/components/copilot";
import { DashboardView } from "@/components/DashboardView";
import { WindowStatusButtons } from "@/components/WindowControls";
import { SettingsView } from "@/components/SettingsView";
import { UsageView, formatCost } from "@/components/UsageView";
import { dayCost, dayKey, refreshAccountUsage, useUsage } from "@/lib/usage";
import {
  apiHeaders, clearKeys, EMPTY_KEYS, hasAnyKey, KeysContext, loadComputerKeys, loadKeys, missingRequiredKeys, saveKeys,
  saveKeysInBrowser, type ApiKeys,
} from "@/lib/settings";
import {
  copyBrowserSessionsToComputer, createSession, deleteSessionRecord, getCurrentSessionId, getSession, hasContent,
  listSessions, migrateLegacyData, saveSession, setCurrentSessionId, usesComputerStorage, type Session, type SessionAnswer,
} from "@/lib/sessions";

type View = "interview" | "dashboard" | "usage" | "settings";

// Changes are saved (on this computer, or in the browser when online) shortly after they happen.
const SAVE_DELAY_MS = 800;
const RECENT_IN_SIDEBAR = 5;

type SessionPatch = Partial<Pick<Session, "title" | "transcript" | "messages" | "prompt" | "documents" | "knowledge" | "answerViewStart">>;

function changes(session: Session, patch: SessionPatch) {
  return (Object.keys(patch) as (keyof SessionPatch)[]).some(key =>
    key === "messages" || key === "documents" || key === "knowledge"
      ? JSON.stringify(session[key]) !== JSON.stringify(patch[key])
      : session[key] !== patch[key]);
}

export default function MainPage() {
  const [keys, setKeys] = useState<ApiKeys>(EMPTY_KEYS);
  const [session, setSession] = useState<Session | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [view, setView] = useState<View>("interview");
  const [collapsed, setCollapsed] = useState(false);
  const [stealth, setStealth] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);

  // Latest session for saving outside render (timers, page close).
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  const persist = useCallback(async (target: Session) => {
    if (!hasContent(target)) return;
    try {
      await saveSession(target);
      setStorageError(null);
      setSessions(prev => [target, ...prev.filter(s => s.id !== target.id)]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    } catch {
      setStorageError((await usesComputerStorage())
        ? "The session could not be saved on this computer. Is the app still running?"
        : "This browser could not save the session (private window or storage full?).");
    }
  }, []);

  // Start-up: keys, earlier data, saved sessions, and the session that was open last.
  useEffect(() => {
    const browserKeys = loadKeys();
    setKeys(browserKeys);
    (async () => {
      // Keys saved on this computer (by any Chrome profile) win; a profile that has keys
      // the computer does not have yet shares them.
      let active = browserKeys;
      try {
        const computer = await loadComputerKeys();
        if (computer && (isDesktopApp() || hasAnyKey(computer))) {
          active = computer;
          saveKeysInBrowser(computer);
          setKeys(computer);
        } else if (hasAnyKey(browserKeys)) {
          await saveKeys(browserKeys);
        }
      } catch {
        setStorageError("Could not open protected API keys. Check your operating system credential store.");
      }
      if (missingRequiredKeys(active).length) setView("settings");

      let current: Session | undefined;
      try {
        await migrateLegacyData();
        await copyBrowserSessionsToComputer();
        const all = await listSessions();
        setSessions(all);
        const lastId = getCurrentSessionId();
        current = all.find(s => s.id === lastId) ?? (lastId ? await getSession(lastId) : undefined);
      } catch {
        setStorageError("This browser cannot store sessions (private window?). This interview will not be saved.");
      }
      const opened = current ?? createSession();
      setCurrentSessionId(opened.id);
      setSession(opened);
    })();
  }, []);

  // Sessions saved from another Chrome profile show up when this window is used again.
  useEffect(() => {
    const refresh = async () => {
      if (document.visibilityState !== "visible" || !(await usesComputerStorage())) return;
      try {
        setSessions(await listSessions());
      } catch {
        // Keep the list we have; saving reports problems.
      }
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  // Save the open session shortly after each change, and when the page is closed.
  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => persist(session), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [session, persist]);
  useEffect(() => {
    const flush = () => { if (sessionRef.current) persist(sessionRef.current); };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [persist]);

  const updateSession = useCallback((patch: SessionPatch) => {
    setSession(prev => (prev && changes(prev, patch)
      ? { ...prev, ...patch, updatedAt: new Date().toISOString() }
      : prev));
  }, []);

  const saveAnswer = useCallback((answer: Omit<SessionAnswer, "starred" | "createdAt">) => {
    setSession(prev => {
      if (!prev) return prev;
      const existing = prev.answers.find(a => a.id === answer.id);
      const answers = existing
        ? prev.answers.map(a => (a.id === answer.id ? { ...a, ...answer } : a))
        : [...prev.answers, { ...answer, createdAt: new Date().toISOString(), starred: false }];
      return { ...prev, answers, updatedAt: new Date().toISOString() };
    });
  }, []);

  /** Changes any session: the open one in memory, others directly in storage. */
  const modifySession = useCallback(async (id: string, change: (s: Session) => Session) => {
    if (sessionRef.current?.id === id) {
      setSession(prev => (prev ? change(prev) : prev));
      return;
    }
    const stored = sessions.find(s => s.id === id) ?? await getSession(id);
    if (stored) await persist(change(stored));
  }, [sessions, persist]);

  const toggleStar = useCallback((sessionId: string, answerId: string) => {
    modifySession(sessionId, s => ({
      ...s,
      answers: s.answers.map(a => (a.id === answerId ? { ...a, starred: !a.starred } : a)),
    }));
  }, [modifySession]);

  const rename = useCallback((id: string, title: string) => {
    modifySession(id, s => ({ ...s, title }));
  }, [modifySession]);

  const switchTo = useCallback(async (next: Session) => {
    if (sessionRef.current) await persist(sessionRef.current);
    setCurrentSessionId(next.id);
    setSession(next);
    setView("interview");
  }, [persist]);

  const newInterview = useCallback(() => {
    // An untouched session is reused rather than leaving empty sessions behind.
    if (sessionRef.current && !hasContent(sessionRef.current)) {
      setView("interview");
      return;
    }
    switchTo(createSession());
  }, [switchTo]);

  const openSession = useCallback(async (id: string) => {
    if (sessionRef.current?.id === id) {
      setView("interview");
      return;
    }
    const stored = await getSession(id);
    if (stored) switchTo(stored);
  }, [switchTo]);

  const deleteSession = useCallback(async (id: string) => {
    const target = sessionRef.current?.id === id ? sessionRef.current : sessions.find(s => s.id === id);
    if (!target) return;
    const docs = target.documents.length;
    const message = `Delete "${target.title}"?\n\nIts captions, answers, and prompt${docs ? `, and its ${docs} uploaded document${docs > 1 ? "s" : ""},` : ""} will be permanently deleted.`;
    if (!window.confirm(message)) return;
    if (docs) {
      if (!keys.pinecone) {
        window.alert("Add your Pinecone key in Settings first, so this session's documents can be deleted too.");
        return;
      }
      const response = await fetch("/api/pdf?all=1", { method: "DELETE", headers: apiHeaders(keys, target.namespace) }).catch(() => null);
      if (!response?.ok) {
        const reason = await response?.json().then(r => r.error).catch(() => null);
        window.alert(`The session was not deleted because its documents could not be removed${reason ? `: ${reason}` : "."}`);
        return;
      }
    }
    await deleteSessionRecord(id).catch(() => {});
    setSessions(prev => prev.filter(s => s.id !== id));
    if (sessionRef.current?.id === id) {
      const fresh = createSession();
      setCurrentSessionId(fresh.id);
      setSession(fresh);
    }
  }, [sessions, keys]);

  const saveSettings = useCallback(async (next: ApiKeys) => {
    await saveKeys(next);
    void refreshAccountUsage();
    setKeys(next);
  }, []);

  const clearSettings = useCallback(async () => {
    await clearKeys();
    void refreshAccountUsage();
    setKeys(EMPTY_KEYS);
  }, []);

  // The desktop process handles stealth globally. In a browser, hide the page content.
  useEffect(() => {
    if (isDesktopApp()) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyS") {
        e.preventDefault();
        if (!e.repeat) setStealth(prev => !prev);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The dashboard lists the open session too, with its newest unsaved changes.
  const listed = session && hasContent(session)
    ? [session, ...sessions.filter(s => s.id !== session.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    : sessions.filter(s => s.id !== session?.id);
  const recent = listed.slice(0, RECENT_IN_SIDEBAR);
  const missing = missingRequiredKeys(keys);
  const usage = useUsage(true);
  const todayUsage = usage.days[dayKey()];
  const todayCost = todayUsage ? formatCost(dayCost(todayUsage).total) : undefined;

  const navButton = (target: View, Icon: LucideIcon, label: string, badge?: string, note?: string) => (
    <button
      type="button"
      onClick={() => setView(target)}
      aria-current={view === target ? "page" : undefined}
      title={note ? `${label}: ${note}` : label}
      className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors ${view === target ? "bg-white/10 text-white" : "text-gray-400 hover:bg-white/5 hover:text-white"}`}
    >
      <Icon aria-hidden className="h-4 w-4 shrink-0" strokeWidth={2} />
      {!collapsed && <span className="flex-1 text-left">{label}</span>}
      {!collapsed && badge && <span className="rounded bg-amber-500 px-1.5 text-[10px] font-semibold text-gray-900">{badge}</span>}
      {!collapsed && note && <span className="text-[11px] tabular-nums text-gray-400">{note}</span>}
    </button>
  );

  return (
    <KeysContext.Provider value={keys}>
      {stealth && (
        <button
          type="button"
          onClick={() => setStealth(false)}
          title="Show the app (Ctrl+Shift+S)"
          aria-label="Show the app"
          className="fixed bottom-6 right-6 z-[9999] flex h-12 w-12 items-center justify-center rounded-full border-0 bg-gray-900 text-white shadow-lg hover:bg-gray-800"
        >
          <EyeOff aria-hidden className="h-5 w-5" />
        </button>
      )}
      <div data-account-usage className={`flex min-h-screen ${stealth ? "hidden" : ""}`}>
        <aside className={`sticky top-0 flex h-screen shrink-0 flex-col bg-gray-900 p-2 text-white transition-all ${collapsed ? "w-14" : "w-60"}`}>
          <div className="flex items-center gap-2.5 px-2 py-3">
            <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 shadow-sm">
              <Sparkles className="h-4 w-4 text-white" strokeWidth={2.25} />
            </span>
            {!collapsed && <span className="font-semibold font-poppins tracking-tight">Interview Assistant</span>}
          </div>

          <button
            type="button"
            onClick={newInterview}
            title="New interview"
            className="mb-3 flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium shadow-sm hover:bg-blue-700"
          >
            <Plus aria-hidden className="h-4 w-4" strokeWidth={2.5} />
            {!collapsed && "New interview"}
          </button>

          <nav className="space-y-1">
            {navButton("interview", Mic, "Interview")}
            {navButton("dashboard", LayoutDashboard, "Dashboard")}
            {navButton("usage", BarChart3, "Usage", undefined, todayCost && `${todayCost} today`)}
            {navButton("settings", Settings, "Settings", missing.length ? "!" : undefined)}
          </nav>

          {!collapsed && recent.length > 0 && (
            <div className="mt-6 min-h-0 flex-1 overflow-y-auto">
              <div className="px-3 pb-1 text-[11px] uppercase tracking-wide text-gray-500">Recent sessions</div>
              {recent.map(s => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => openSession(s.id)}
                  title={s.title}
                  className={`block w-full truncate rounded px-3 py-1.5 text-left text-xs ${s.id === session?.id ? "bg-gray-800 text-white" : "text-gray-400 hover:bg-gray-800 hover:text-white"}`}
                >
                  {s.id === session?.id ? "● " : ""}{s.title}
                </button>
              ))}
            </div>
          )}

          <div className="mt-auto space-y-2 pt-3">
            <WindowStatusButtons collapsed={collapsed} />
            {!collapsed && session && (
              <div className="px-3 text-[11px] text-gray-500">
                Open: <span className="text-gray-300">{session.title}</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setCollapsed(c => !c)}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs text-gray-400 hover:bg-white/5 hover:text-white"
            >
              {collapsed ? <ChevronsRight aria-hidden className="h-4 w-4" /> : <><ChevronsLeft aria-hidden className="h-4 w-4" />Collapse</>}
            </button>
          </div>
        </aside>

        <main className="min-w-0 flex-1 p-4">
          {storageError && (
            <div role="alert" className="mb-3 flex items-center gap-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <AlertTriangle aria-hidden className="h-4 w-4 shrink-0" />{storageError}
            </div>
          )}
          {/* The interview stays loaded on other views, so audio and answers keep running. */}
          <div className={view === "interview" ? "" : "hidden"}>
            {session ? (
              <Copilot
                session={session}
                active={view === "interview" && !stealth}
                onSessionChange={updateSession}
                onAnswer={saveAnswer}
                onToggleStar={answerId => toggleStar(session.id, answerId)}
                onOpenSettings={() => setView("settings")}
              />
            ) : (
              <p className="p-6 text-sm text-gray-500">Loading…</p>
            )}
          </div>
          {view === "dashboard" && session && (
            <DashboardView
              sessions={listed}
              currentId={session.id}
              onOpen={openSession}
              onDelete={deleteSession}
              onRename={rename}
              onToggleStar={toggleStar}
              onNewInterview={newInterview}
            />
          )}
          {view === "usage" && <UsageView store={usage} shared />}
          {view === "settings" && (
            <SettingsView keys={keys} onSave={saveSettings} onClear={clearSettings} />
          )}
        </main>
      </div>
    </KeysContext.Provider>
  );
}
