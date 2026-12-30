// Desktop window preferences: defaults, checking, and saving in the
// data folder. Kept free of Electron so it can be tested on its own.

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_PREFS = Object.freeze({ alwaysOnTop: false, stealth: false, preserveFocus: false });

/** Only the known settings, only true/false; anything else falls back to the default. */
function normalizePrefs(value) {
  const input = value && typeof value === "object" ? value : {};
  return {
    alwaysOnTop: typeof input.alwaysOnTop === "boolean" ? input.alwaysOnTop : DEFAULT_PREFS.alwaysOnTop,
    preserveFocus: input.preserveFocus === true,
    stealth: typeof input.stealth === "boolean" ? input.stealth : DEFAULT_PREFS.stealth,
  };
}

function fileFor(dataDir) {
  return path.join(dataDir, "window-prefs.json");
}

function loadPrefs(dataDir) {
  try {
    return normalizePrefs(JSON.parse(fs.readFileSync(fileFor(dataDir), "utf8")));
  } catch {
    return normalizePrefs(null);
  }
}

function savePrefs(dataDir, prefs) {
  const clean = normalizePrefs(prefs);
  fs.writeFileSync(fileFor(dataDir), JSON.stringify(clean));
  return clean;
}

module.exports = { DEFAULT_PREFS, normalizePrefs, loadPrefs, savePrefs };
