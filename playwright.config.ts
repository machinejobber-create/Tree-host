import { defineConfig } from "@playwright/test";
import os from "node:os";
import path from "node:path";

// End-to-end tests: the real app in Chrome, with the desktop app's audio capture, the live
// caption connection, and every API response mocked (no keys or usage needed).
// Uses its own dev server on port 3100 (started if not running) with a new, empty data
// folder, so it never meets the desktop app or the sessions, keys and usage it keeps.
const dataDir = path.join(os.tmpdir(), `interview-assistant-e2e-${Date.now()}`);

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // One at a time: the dev server compiles pages on first use.
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:3100",
    // The Chrome already installed on this computer; no browser download needed.
    channel: "chrome",
    launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
    trace: "retain-on-failure",
  },
  webServer: {
    // Next's own entry point, not `npx next`: npx runs yarn's .cmd shim, which finds the
    // wrong folder on Windows when the project path has a space (C:\Workspace\New folder).
    command: "node node_modules/next/dist/bin/next dev -p 3100",
    url: "http://localhost:3100",
    // Settings already in the environment win over .env.
    // Its own build folder, so it never replaces the build the app on port 3000 runs from.
    env: { NEXT_DIST_DIR: ".next-e2e", DATA_DIR: process.env.E2E_DATA_DIR ||= dataDir },
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
