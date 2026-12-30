import { existsSync, readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

// The data folder is a temporary one (tests/setup.ts), never the app's real folder.
const status = await import("@/app/api/store/status/route");
const sessions = await import("@/app/api/store/sessions/route");
const keys = await import("@/app/api/store/keys/route");
const { saveDocumentText, readDocumentTexts } = await import("@/lib/localStore");

const dataDir = process.env.DATA_DIR!;
const req = (host: string, url: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  new Request(`http://${host}${url}`, { ...init, headers: { host, ...init.headers } });

const session = (id: string, updatedAt: string, title = id) => ({
  id, title, updatedAt, createdAt: updatedAt, namespace: `session-${id}`,
  transcript: "", messages: [], answers: [], prompt: "notes", documents: [],
});

describe("the data folder on this computer", () => {
  it("is only available to this computer: not to other devices, online deployments, or other websites", async () => {
    expect((await status.GET(req("localhost:3000", "/api/store/status"))).status).toBe(200);
    expect((await status.GET(req("192.168.1.20:3000", "/api/store/status"))).status).toBe(404);
    expect((await sessions.GET(req("example.com", "/api/store/sessions"))).status).toBe(404);
    expect((await keys.GET(req("my-app.vercel.app", "/api/store/keys"))).status).toBe(404);
    const otherSite = { headers: { origin: "https://evil.example" } };
    expect((await keys.GET(req("localhost:3000", "/api/store/keys", otherSite))).status).toBe(404);
    expect((await keys.PUT(req("localhost:3000", "/api/store/keys", { method: "PUT", body: "{}", ...otherSite }))).status).toBe(404);
  });

  it("never serves other devices on the network, or other servers on this computer", async () => {
    const fromPhone = status.GET(req("192.168.1.20:3000", "/api/store/status", { headers: { origin: "http://192.168.1.20:3000" } }));
    expect((await fromPhone).status).toBe(404);
    expect((await status.GET(req("10.0.0.5:3000", "/api/store/status"))).status).toBe(404);
    const otherPort = { headers: { origin: "http://localhost:5173" } };
    expect((await keys.GET(req("localhost:3000", "/api/store/keys", otherPort))).status).toBe(404);
    const sameWindow = { headers: { origin: "http://127.0.0.1:3000" } };
    expect((await keys.GET(req("127.0.0.1:3000", "/api/store/keys", sameWindow))).status).toBe(200);
  });

  it("saves, lists newest first, loads, and deletes sessions (with their documents' text)", async () => {
    expect(await (await sessions.GET(req("localhost:3000", "/api/store/sessions"))).json()).toEqual({ sessions: [] });
    for (const s of [session("older", "2026-11-01T10:00:00.000Z"), session("newer", "2026-11-20T10:00:00.000Z")]) {
      const put = await sessions.PUT(req("localhost:3000", "/api/store/sessions", { method: "PUT", body: JSON.stringify(s) }));
      expect(put.status).toBe(200);
    }
    const listed = (await (await sessions.GET(req("127.0.0.1:3000", "/api/store/sessions"))).json()).sessions;
    expect(listed.map((s: { id: string }) => s.id)).toEqual(["newer", "older"]);
    expect((await (await sessions.GET(req("localhost:3000", "/api/store/sessions?id=older"))).json()).session.prompt).toBe("notes");
    expect(existsSync(path.join(dataDir, "sessions", "older.json"))).toBe(true);

    await saveDocumentText("session-older", { filename: "cv.txt", chunks: 1, text: "cv" });
    await sessions.DELETE(req("localhost:3000", "/api/store/sessions?id=older", { method: "DELETE" }));
    expect((await (await sessions.GET(req("localhost:3000", "/api/store/sessions?id=older"))).json()).session).toBeNull();
    expect(await readDocumentTexts("session-older")).toEqual([]);
  });

  it("keeps the newer copy when a browser profile copies in an older one", async () => {
    const current = session("shared", "2026-11-20T10:00:00.000Z", "Changed in profile A");
    await sessions.PUT(req("localhost:3000", "/api/store/sessions", { method: "PUT", body: JSON.stringify(current) }));
    const old = session("shared", "2026-11-01T10:00:00.000Z", "Old copy in profile B");
    const response = await sessions.PUT(req("localhost:3000", "/api/store/sessions?keepNewer=1", { method: "PUT", body: JSON.stringify(old) }));
    expect((await response.json()).session.title).toBe("Changed in profile A");
  });

  it("refuses data that is not a session, and unsafe ids", async () => {
    const put = (body: string) => sessions.PUT(req("localhost:3000", "/api/store/sessions", { method: "PUT", body }));
    expect((await put("not json")).status).toBe(400);
    expect((await put(JSON.stringify({ id: "../../x", updatedAt: "2026-11-01T10:00:00.000Z" }))).status).toBe(400);
    expect((await put(JSON.stringify({ ...session("x", "2026-11-01T10:00:00.000Z"), namespace: "../x" }))).status).toBe(400);
    expect((await sessions.GET(req("localhost:3000", "/api/store/sessions?id=..%2Fkeys"))).status).toBe(400);
  });

  it("saves the API keys for every profile, keeping only text fields", async () => {
    expect(await (await keys.GET(req("localhost:3000", "/api/store/keys"))).json()).toEqual({ keys: null });
    const body = JSON.stringify({ groq: " gsk_abc ", pinecone: "pc_def", nested: { x: 1 }, "bad-name": "x" });
    expect((await keys.PUT(req("localhost:3000", "/api/store/keys", { method: "PUT", body }))).status).toBe(200);
    expect(JSON.parse(readFileSync(path.join(dataDir, "keys.json"), "utf8"))).toEqual({ groq: "gsk_abc", pinecone: "pc_def" });
    expect(await (await keys.GET(req("127.0.0.1:3000", "/api/store/keys"))).json()).toEqual({ keys: { groq: "gsk_abc", pinecone: "pc_def" } });
    expect((await keys.PUT(req("localhost:3000", "/api/store/keys", { method: "PUT", body: "x".repeat(10_000) }))).status).toBe(413);
    await keys.DELETE(req("localhost:3000", "/api/store/keys", { method: "DELETE" }));
    expect(await (await keys.GET(req("localhost:3000", "/api/store/keys"))).json()).toEqual({ keys: null });
  });
});
