import { describe, expect, it, vi } from "vitest";
import { retryingFetch } from "@/lib/embeddings";

const ok = () => new Response("{}", { status: 200 });

describe("retryingFetch (Pinecone requests)", () => {
  it("retries a request whose connection failed, then returns the response", async () => {
    const base = vi.fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(ok());
    const response = await retryingFetch(base as unknown as typeof fetch, [1, 1])("https://example.test");
    expect(response.status).toBe(200);
    expect(base).toHaveBeenCalledTimes(3);
  });

  it("gives up after the last retry", async () => {
    const base = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(retryingFetch(base as unknown as typeof fetch, [1, 1])("https://example.test")).rejects.toThrow("fetch failed");
    expect(base).toHaveBeenCalledTimes(3);
  });

  it("returns error responses as they are and never retries a cancelled request", async () => {
    const unauthorized = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
    expect((await retryingFetch(unauthorized as unknown as typeof fetch, [1])("https://example.test")).status).toBe(401);
    expect(unauthorized).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    controller.abort();
    const cancelled = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(retryingFetch(cancelled as unknown as typeof fetch, [1])("https://example.test", { signal: controller.signal })).rejects.toThrow();
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});
