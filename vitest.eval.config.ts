import { defineConfig } from "vitest/config";
import path from "path";

// Evaluations (tests/eval): measure answer quality on fixed material. Not part of `npm test`,
// because they report numbers to compare rather than pass/fail behaviour.
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, ".") },
  },
  test: {
    include: ["tests/eval/**/*.eval.ts"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    isolate: true,
  },
});
