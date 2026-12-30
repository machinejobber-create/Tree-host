import { defineConfig } from "vitest/config";
import path from "path";

// Unit tests (tests/unit) check pure logic; system tests (tests/system) call the API
// routes directly with every outside service (Groq, Pinecone, Deepgram, AssemblyAI,
// Tavily) mocked. Browser tests live in tests/e2e and run with Playwright instead.
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, ".") },
  },
  test: {
    include: ["tests/unit/**/*.test.ts", "tests/system/**/*.test.ts"],
    environment: "node",
    // A temporary data folder per test file (see tests/setup.ts).
    setupFiles: ["tests/setup.ts"],
    restoreMocks: true,
    // Route modules keep state on globalThis; isolate each file.
    isolate: true,
  },
});
