// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  copyBrowserSessionsToComputer, createSession, deleteSessionRecord, getSession, hasContent, listSessions, migrateLegacyData,
  resetStorageCheck, saveSession, sessionToMarkdown, usesComputerStorage, type Session,
} from "@/lib/sessions";

beforeEach(async () => {
  localStorage.clear();
  for (const session of await listSessions()) await deleteSessionRecord(session.id);
});

describe("sessions", () => {
  it("creates empty sessions with their own document namespace", () => {
    const a = createSession();
    const b = createSession();
    expect(a.id).not.toBe(b.id);
    expect(a.namespace).toBe(`session-${a.id}`);
    expect(hasContent(a)).toBe(false);
  });

  it("counts a session as worth saving once it has any content", () => {
    const base = createSession();
    expect(hasContent({ ...base, prompt: "notes" })).toBe(true);
    expect(hasContent({ ...base, transcript: " hi " })).toBe(true);
    expect(hasContent({ ...base, documents: [{ filename: "cv.pdf", chunks: 2 }] })).toBe(true);
    expect(hasContent({ ...base, prompt: "   " })).toBe(false);
  });

  it("saves, lists newest first, loads, and deletes sessions", async () => {
    const older = { ...createSession(), title: "Older", updatedAt: "2026-01-01T00:00:00.000Z" };
    const newer = { ...createSession(), title: "Newer", updatedAt: "2026-02-01T00:00:00.000Z" };
    await saveSession(older);
    await saveSession(newer);
    expect((await listSessions()).map(s => s.title)).toEqual(["Newer", "Older"]);
    expect((await getSession(older.id))?.title).toBe("Older");
    await deleteSessionRecord(older.id);
    expect(await getSession(older.id)).toBeUndefined();
  });

  it("moves the old prompt and saved answers into an 'Earlier session' once", async () => {
    localStorage.setItem("bg", "My old prompt");
    localStorage.setItem("savedData", JSON.stringify([{ createdAt: "2026-01-01T00:00:00.000Z", data: "Old answer", tag: "AI Mode" }]));
    const migrated = await migrateLegacyData();
    expect(migrated).toMatchObject({ title: "Earlier session", namespace: "", prompt: "My old prompt" });
    expect(migrated?.answers[0]).toMatchObject({ text: "Old answer", starred: true, mode: "copilot" });
    expect(localStorage.getItem("bg")).toBeNull();
    expect(await migrateLegacyData()).toBeNull();
  });

  it("does not create an empty 'Earlier session' for new users", async () => {
    expect(await migrateLegacyData()).toBeNull();
    expect(await listSessions()).toEqual([]);
  });

  it("exports captions and answers as Markdown", () => {
    const session = {
      ...createSession(),
      title: "Acme round 1",
      prompt: "Junior role",
      messages: [{ id: "m1", text: "Tell me about yourself?", timestamp: "2026-01-01T10:00:00.000Z", speaker: "external" as const }],
      answers: [{ id: "a1", createdAt: "2026-01-01T10:00:05.000Z", question: "Tell me about yourself?", text: "I am a developer.", mode: "copilot" as const, starred: true }],
    };
    const markdown = sessionToMarkdown(session);
    expect(markdown).toContain("# Acme round 1");
    expect(markdown).toContain("## Prompt\n\nJunior role");
    expect(markdown).toContain("Tell me about yourself?");
    expect(markdown).toContain("### ⭐");
    expect(markdown).toContain("I am a developer.");
  });
});

describe("sessions saved on this computer (shared by every Chrome profile)", () => {
  // A fake of the app's /api/store routes, holding sessions like the data folder does.
  function fakeComputer() {
    const saved = new Map<string, Session>();
    const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
      const { pathname, searchParams } = new URL(url, "http://localhost");
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      if (pathname === "/api/store/status") return json({ local: true });
      const id = searchParams.get("id");
      if (init.method === "PUT") {
        const session = JSON.parse(init.body as string) as Session;
        const existing = saved.get(session.id);
        if (!(searchParams.get("keepNewer") && existing && existing.updatedAt >= session.updatedAt)) saved.set(session.id, session);
        return json({ session: saved.get(session.id) });
      }
      if (init.method === "DELETE") {
        saved.delete(id!);
        return json({ ok: true });
      }
      return id ? json({ session: saved.get(id) ?? null }) : json({ sessions: Array.from(saved.values()) });
    });
    vi.stubGlobal("fetch", fetchMock);
    resetStorageCheck();
    return { saved, fetchMock };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    resetStorageCheck();
  });

  it("uses the browser's own storage when the app is not running on this computer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    resetStorageCheck();
    expect(await usesComputerStorage()).toBe(false);
    await saveSession({ ...createSession(), title: "Browser only" });
    expect((await listSessions()).map(s => s.title)).toEqual(["Browser only"]);
  });

  it("saves, lists, loads, and deletes through the computer's data folder", async () => {
    const { saved } = fakeComputer();
    const session = { ...createSession(), title: "On the computer", prompt: "notes" };
    await saveSession(session);
    expect(saved.get(session.id)?.title).toBe("On the computer");
    expect((await listSessions()).map(s => s.title)).toEqual(["On the computer"]);
    expect((await getSession(session.id))?.prompt).toBe("notes");
    await deleteSessionRecord(session.id);
    expect(saved.size).toBe(0);
  });

  it("copies this profile's browser sessions to the computer once, keeping newer copies there", async () => {
    // Saved in this profile's browser storage before sessions moved to the computer.
    const mine = { ...createSession(), title: "Saved in this profile", updatedAt: "2026-01-01T00:00:00.000Z" };
    const shared = { ...createSession(), title: "Old copy", updatedAt: "2026-01-01T00:00:00.000Z" };
    await saveSession(mine);
    await saveSession(shared);

    const { saved } = fakeComputer();
    saved.set(shared.id, { ...shared, title: "Changed later in another profile", updatedAt: "2026-02-01T00:00:00.000Z" });
    expect(await copyBrowserSessionsToComputer()).toBe(2);
    expect(saved.get(mine.id)?.title).toBe("Saved in this profile");
    expect(saved.get(shared.id)?.title).toBe("Changed later in another profile");

    saved.delete(mine.id);
    expect(await copyBrowserSessionsToComputer()).toBe(0);
    expect(saved.has(mine.id)).toBe(false);
  });
});
