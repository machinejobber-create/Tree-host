import { mkdtempSync } from "fs";
import os from "os";
import path from "path";

// Every test file gets its own empty data folder, so tests never touch the app's real
// data folder (sessions, keys, documents) and never see each other's files.
process.env.DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "interview-assistant-test-"));
