import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DEFAULT_PREFS, loadPrefs, normalizePrefs, savePrefs } = require("../../electron/windowPrefs.cjs");

describe("window prefs", () => {
  it("starts with all window modes off", () => {
    expect(DEFAULT_PREFS).toEqual({ alwaysOnTop: false, stealth: false, preserveFocus: false });
    expect(normalizePrefs(null)).toEqual({ alwaysOnTop: false, stealth: false, preserveFocus: false });
  });

  it("keeps only true/false values for the known settings", () => {
    expect(normalizePrefs({ alwaysOnTop: true, stealth: "no", extra: 1 })).toEqual({ alwaysOnTop: true, stealth: false, preserveFocus: false });
    expect(normalizePrefs({ stealth: false })).toEqual({ alwaysOnTop: false, stealth: false, preserveFocus: false });
  });

  it("saves and loads, and falls back to defaults for a missing or broken file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prefs-"));
    expect(loadPrefs(dir)).toEqual(DEFAULT_PREFS);
    savePrefs(dir, { alwaysOnTop: true, stealth: true, preserveFocus: true });
    expect(loadPrefs(dir)).toEqual({ alwaysOnTop: true, stealth: true, preserveFocus: true });
    fs.writeFileSync(path.join(dir, "window-prefs.json"), "{broken");
    expect(loadPrefs(dir)).toEqual(DEFAULT_PREFS);
  });
});
