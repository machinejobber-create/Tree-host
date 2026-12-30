import { expect, it } from "vitest";
import { captionUsageTicket, recordAccountReport } from "@/lib/accountUsage";
import { GET, POST } from "@/app/api/store/usage/route";
import { writeStoredKeys } from "@/lib/localStore";
import { dayKey } from "@/lib/usageTotals";
import { createHash } from "node:crypto";

function request(host: string, body?: object, headers?: Record<string, string>) {
  return new Request("http://" + host + "/api/store/usage", {
    headers: { host, ...headers },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
}

it("counts usage per API key and switches only the changed provider's totals", async () => {
  const keys = { groq: "groq-test-key", pinecone: "pinecone-test-key", assemblyai: "assembly-test-key" };
  await writeStoredKeys(keys);
  const local = request("localhost");
  const ticket = captionUsageTicket(local, "assemblyai", keys.assemblyai);
  expect(ticket).toMatch(/^[A-Za-z0-9_-]{80}$/);
  const keyHash = createHash("sha256").update("assemblyai\0" + keys.assemblyai).digest("hex");
  expect(Buffer.from(ticket!, "base64url").toString("hex")).not.toContain(keyHash);
  // Other devices can neither record nor read usage.
  expect((await POST(request("192.168.1.10", { provider: "assemblyai", seconds: 10, ticket }))).status).toBe(404);
  expect((await POST(request("localhost", { provider: "assemblyai", seconds: 10, ticket: "x".repeat(80) }))).status).toBe(403);
  await Promise.all([
    recordAccountReport(local, keys, { embedTokens: 20 }, true),
    recordAccountReport(local, keys, { embedTokens: 30 }, true),
    POST(request("localhost", { provider: "assemblyai", seconds: 10, ticket })),
  ]);
  const usage = await (await GET(local)).json();
  expect(usage.days[dayKey()]).toMatchObject({ answers: 2, embedTokens: 50, captionSeconds: { assemblyai: 10 } });
  await writeStoredKeys({ ...keys, groq: "another-groq-test-key" });
  expect((await (await GET(local)).json()).days[dayKey()]).toMatchObject({ answers: 0, embedTokens: 50, captionSeconds: { assemblyai: 10 } });
  await writeStoredKeys(keys);
  expect((await (await GET(local)).json()).days[dayKey()].answers).toBe(2);
  expect((await GET(request("example.com"))).status).toBe(404);
});
