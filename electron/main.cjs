// The desktop app: starts the app's server on this computer only (127.0.0.1) and shows it
// in a window. Its screen-capture handler gives the page everything the computer plays
// (Windows loopback audio), so live captions hear every app, with no picker.
//
//   npm run desktop        development (next dev, data in the same folder as the installed app)
//   npm run dist           builds dist-desktop/v<version>/Interview-Assistant-<version>-win-x64.zip

const { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, safeStorage, session, shell } = require("electron");
const { fork } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { loadPrefs, normalizePrefs, savePrefs } = require("./windowPrefs.cjs");

app.setName("Interview Assistant");

const APP_DIR = path.join(__dirname, "..");
const DEV = !app.isPackaged;
// A fixed port keeps the window's address the same between starts, so what the page keeps
// in its own storage (current session, chosen language) is still there. Another free port
// is used when this one is taken.
const PREFERRED_PORT = 47321;
const START_TIMEOUT_MS = DEV ? 180_000 : 60_000;

// What happened, for when something goes wrong: %APPDATA%\Interview Assistant\logs\app.log
// (the previous run's log is kept as app.old.log).
const LOG_FILE = path.join(app.getPath("userData"), "logs", "app.log");
try {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  if (fs.existsSync(LOG_FILE)) fs.renameSync(LOG_FILE, LOG_FILE.replace(/\.log$/, ".old.log"));
} catch {
  // Logging is best effort.
}

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.map(p => (p instanceof Error ? p.stack || p.message : String(p))).join(" ")}\n`;
  try { fs.appendFileSync(LOG_FILE, line); } catch { /* best effort */ }
  if (DEV) process.stdout.write(line);
}

/** The last lines of the log, to show in an error message. */
function logTail(lines = 12) {
  try {
    return fs.readFileSync(LOG_FILE, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

process.on("uncaughtException", error => log("main process error:", error));
process.on("unhandledRejection", error => log("main process unhandled rejection:", error));

let server = null;
let mainWindow = null;
let answerWindow = null;
let appOrigin = null;
// The window or screen picked in the page for the next video-only capture.
let videoSourceId = null;
let windowPrefs = normalizePrefs(null);
let windowDataDir = null;

if (!app.requestSingleInstanceLock()) {
  // Already running: the running copy comes to the front instead (second-instance below).
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (windowPrefs.preserveFocus) mainWindow.showInactive();
    else mainWindow.focus();
  });
  app.whenReady().then(start).catch(fail);
}

function fail(error) {
  log("start-up failed:", error);
  const message = error instanceof Error ? error.message : String(error);
  dialog.showErrorBox("Interview Assistant could not start", `${message}\n\nDetails are in ${LOG_FILE}`);
  stopServer();
  app.exit(1);
}

/** The preferred port when free, else any free port. */
function freePort() {
  const tryPort = port => new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () => {
      const { port: chosen } = probe.address();
      probe.close(() => resolve(chosen));
    });
  });
  return tryPort(PREFERRED_PORT).catch(() => tryPort(0));
}

/**
 * Sessions, keys and documents live in the user's app-data folder. The first time, the
 * data folder the app used before (./data next to the project) is copied there.
 */
function prepareDataDir() {
  const target = process.env.DATA_DIR || path.join(app.getPath("userData"), "data");
  const legacy = path.join(APP_DIR, "data");
  if (!fs.existsSync(target) && fs.existsSync(legacy)) {
    fs.cpSync(legacy, target, { recursive: true });
  }
  fs.mkdirSync(target, { recursive: true });
  return target;
}

function startServer(port, dataDir) {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, "server.cjs"), [], {
      cwd: APP_DIR,
      // Electron's own Node runs the server, so the installed app needs no Node.js.
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        INTERVIEW_APP_DIR: APP_DIR,
        INTERVIEW_DESKTOP: "1",
        INTERVIEW_DEV: DEV ? "1" : "",
        PORT: String(port),
        DATA_DIR: dataDir,
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    server = child;
    // The server's output goes to the log (and to this terminal in development).
    const forward = prefix => chunk => {
      for (const line of chunk.toString().split(/\r?\n/)) if (line.trim()) log(prefix + line);
    };
    child.stdout.on("data", forward("server: "));
    child.stderr.on("data", forward("server error: "));
    const timer = setTimeout(() => reject(new Error("The app's server did not start in time.")), START_TIMEOUT_MS);
    child.on("message", message => {
      if (message?.type === "ready") {
        clearTimeout(timer);
        resolve();
      } else if (message?.type === "error") {
        clearTimeout(timer);
        reject(new Error(message.message));
      }
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      server = null;
      log(`server exited (code ${code}, signal ${signal})`);
      if (code && mainWindow && !quitting) {
        dialog.showErrorBox("Interview Assistant stopped", `The app's server stopped (code ${code}). Restart the app.\n\n${logTail()}\n\nFull log: ${LOG_FILE}`);
        app.quit();
      }
      reject(new Error(`The app's server stopped (code ${code}).`));
    });
  });
}

let quitting = false;

function stopServer() {
  quitting = true;
  if (server && !server.killed) server.kill();
  server = null;
}

const isAppUrl = url => {
  try {
    return !!appOrigin && new URL(url).origin === appOrigin;
  } catch {
    return false;
  }
};

function configureSession() {
  const ses = session.defaultSession;

  // Two kinds of capture request from the page, answered without a picker:
  // - with audio (live captions): all of the computer's sound (loopback). The screen comes
  //   with it because a capture needs video; the page drops it at once.
  // - video only (the optional preview): the window or screen picked in the page.
  ses.setDisplayMediaRequestHandler((request, callback) => {
    if (!isAppUrl(request.securityOrigin || request.frame?.url || "")) return callback({});
    const wanted = request.audioRequested ? null : videoSourceId;
    videoSourceId = null;
    if (!request.audioRequested && !wanted) return callback({});
    desktopCapturer.getSources({ types: wanted ? ["window", "screen"] : ["screen"] })
      .then(sources => {
        const source = wanted ? sources.find(s => s.id === wanted) : sources[0];
        if (!source) return callback({});
        callback(request.audioRequested ? { video: source, audio: "loopback" } : { video: source });
      })
      .catch(() => callback({}));
  });

  // Only the app's own page gets the microphone, clipboard and similar permissions.
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(isAppUrl(details.requestingUrl || contents.getURL()));
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin) => isAppUrl(requestingOrigin));
}

function configureKeyStorage(dataDir) {
  const file = path.join(dataDir, "keys.encrypted");
  const legacy = path.join(dataDir, "keys.json");
  function write(settings) {
    if (!safeStorage.isEncryptionAvailable() ||
        (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) {
      throw new Error("Unlock your operating system credential store to save API keys.");
    }
    const encrypted = safeStorage.encryptString(JSON.stringify(settings));
    fs.writeFileSync(file + ".tmp", encrypted, { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
    fs.rmSync(legacy, { force: true });
  }
  ipcMain.handle("settings:keys", (event, action, settings) => {
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== event.sender.mainFrame || !isAppUrl(event.senderFrame.url)) {
      throw new Error("Unauthorized settings request.");
    }
    if (action === "clear") {
      fs.rmSync(legacy, { force: true });
      fs.rmSync(file, { force: true });
      return;
    }
    if (action === "save") return write(settings);
    if (action !== "load") throw new Error("Unknown settings action.");
    if (fs.existsSync(file)) {
      const result = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
      fs.rmSync(legacy, { force: true });
      return result;
    }
    if (!fs.existsSync(legacy)) return null;
    const result = JSON.parse(fs.readFileSync(legacy, "utf8"));
    write(result);
    return result;
  });
}

function configureCapturePicker() {
  const fromApp = event => isAppUrl(event.senderFrame?.url || "");
  ipcMain.handle("capture:list", async event => {
    if (!fromApp(event)) return [];
    const own = mainWindow?.getMediaSourceId();
    const sources = await desktopCapturer.getSources({ types: ["window", "screen"], thumbnailSize: { width: 320, height: 180 } });
    return sources
      .filter(source => source.id !== own && source.id !== answerWindow?.getMediaSourceId())
      .map(source => ({
        id: source.id,
        name: source.name,
        kind: source.id.startsWith("screen:") ? "screen" : "window",
        thumbnail: source.thumbnail.isEmpty() ? "" : source.thumbnail.toDataURL(),
      }));
  });
  ipcMain.handle("capture:select", (event, id) => {
    if (!fromApp(event) || typeof id !== "string" || !/^(window|screen):[\w:-]+$/.test(id)) return false;
    videoSourceId = id;
    return true;
  });
}

/** Applies the saved settings to the window. Stealth hides it from capture and the taskbar. */
function applyWindowPrefs(previous, win = mainWindow) {
  if (!win || win.isDestroyed()) return;
  const focusable = !windowPrefs.preserveFocus;
  if (win.isFocusable() !== focusable) {
    // On Windows, setFocusable(false) deactivates a visible window even when
    // another app has focus. Change the style while hidden and show it inactive.
    const showInactive = !focusable && win.isVisible() && !win.isFocused() && !win.isMinimized();
    if (showInactive) win.hide();
    win.setFocusable(focusable);
    if (showInactive) win.showInactive();
  }
  // "screen-saver" keeps it above full-screen apps such as a call in full screen.
  if (previous?.alwaysOnTop !== windowPrefs.alwaysOnTop) {
    win.setAlwaysOnTop(windowPrefs.alwaysOnTop, "screen-saver");
  }
  if (previous?.stealth !== windowPrefs.stealth) win.setContentProtection(windowPrefs.stealth);
  // Electron changes the taskbar setting as a side effect of setFocusable.
  if (previous?.stealth !== windowPrefs.stealth || previous?.preserveFocus !== windowPrefs.preserveFocus) {
    win.setSkipTaskbar(windowPrefs.stealth);
  }
}

function windowState() {
  return { ...windowPrefs, hidden: !!mainWindow && !mainWindow.isVisible() };
}

function notifyWindowState() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("window:state", windowState());
}

function updateWindowPrefs(changes) {
  // Settings not mentioned in `changes` keep their value.
  const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
  const previous = windowPrefs;
  windowPrefs = normalizePrefs({ ...previous, ...given });
  try { savePrefs(windowDataDir, windowPrefs); } catch (error) { log("could not save window settings:", error); }
  applyWindowPrefs(previous);
  if (answerWindow) applyWindowPrefs(previous, answerWindow);
  notifyWindowState();
}

function toggleHidden() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // showInactive: the window comes back without taking the keyboard from the call.
  if (mainWindow.isVisible()) {
    answerWindow?.hide();
    mainWindow.hide();
  } else {
    mainWindow.showInactive();
    answerWindow?.showInactive();
  }
  notifyWindowState();
}

function configureWindowControls(dataDir) {
  windowDataDir = dataDir;
  windowPrefs = loadPrefs(dataDir);
  ipcMain.handle("window:get", event => {
    if (!isAppUrl(event.senderFrame?.url || "")) throw new Error("Unauthorized window request.");
    return windowState();
  });
  ipcMain.handle("window:set", (event, changes) => {
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== event.sender.mainFrame || !isAppUrl(event.senderFrame.url)) {
      throw new Error("Unauthorized window request.");
    }
    updateWindowPrefs({
      alwaysOnTop: changes?.alwaysOnTop,
      stealth: changes?.stealth,
      preserveFocus: changes?.preserveFocus,
    });
    return windowState();
  });
  const shortcuts = {
    "CommandOrControl+Shift+T": () => updateWindowPrefs({ alwaysOnTop: !windowPrefs.alwaysOnTop }),
    "CommandOrControl+Shift+H": toggleHidden,
    "Control+Shift+F": () => updateWindowPrefs({ preserveFocus: !windowPrefs.preserveFocus }),
    "Control+Shift+S": () => updateWindowPrefs({ stealth: !windowPrefs.stealth }),
  };
  for (const [accelerator, action] of Object.entries(shortcuts)) {
    if (!globalShortcut.register(accelerator, action)) log(`shortcut ${accelerator} is taken by another app`);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "Interview Assistant",
    autoHideMenuBar: true,
    show: false,
    focusable: !windowPrefs.preserveFocus,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // Apply the saved visibility settings before showing the window.
  applyWindowPrefs();
  mainWindow.once("ready-to-show", () => {
    if (windowPrefs.preserveFocus) mainWindow.showInactive();
    else mainWindow.show();
  });
  mainWindow.on("closed", () => { mainWindow = null; });

  // Problems in the page: logged, and a crashed page can be reloaded without restarting.
  const contents = mainWindow.webContents;
  contents.on("console-message", event => {
    if (event.level === "error" || event.level === "warning") log(`page ${event.level}: ${event.message} (${event.sourceId}:${event.lineNumber})`);
    // Who each caption was given to, and why (levels only, never the words).
    else if (event.message.startsWith("[captions]")) log(event.message);
  });
  contents.on("did-fail-load", (event, code, description, url) => log(`page failed to load: ${description} (${code}) ${url}`));
  contents.on("unresponsive", () => log("page unresponsive"));
  contents.on("responsive", () => log("page responsive again"));
  contents.on("render-process-gone", (event, details) => {
    log(`page crashed: ${details.reason} (exit code ${details.exitCode})`);
    if (quitting || details.reason === "clean-exit") return;
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: "error",
      title: "Interview Assistant",
      message: "The app's page stopped unexpectedly.",
      detail: `Reason: ${details.reason}. Your session is saved. Details are in ${LOG_FILE}`,
      buttons: ["Reload", "Quit"],
      defaultId: 0,
    });
    if (choice === 0 && appOrigin) void mainWindow.loadURL(appOrigin + "/");
    else app.quit();
  });

  // Links to other sites open in the default browser, never inside the app window.
  contents.on("did-create-window", (child, details) => {
    if (details.frameName !== "interview-floating-answer" || details.url !== "about:blank") return;
    answerWindow = child;
    // An owned, non-modal window stays above the interview even while the user types there.
    child.setParentWindow(mainWindow);
    child.setMenu(null);
    child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    child.webContents.on("will-navigate", event => event.preventDefault());
    child.once("closed", () => { if (answerWindow === child) answerWindow = null; });
    applyWindowPrefs(undefined, child);
    if (mainWindow?.isVisible()) child.showInactive();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === "about:blank" && frameName === "interview-floating-answer" && isAppUrl(contents.getURL())) {
      return { action: "allow", overrideBrowserWindowOptions: {
        show: false, width: 550, height: 245, minWidth: 300, minHeight: 155,
        frame: false, transparent: true, backgroundColor: "#00000000", resizable: true,
        focusable: !windowPrefs.preserveFocus, title: "Floating answer",
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      } };
    }
    if (isAppUrl(url)) return { action: "allow" };
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
  return mainWindow;
}

const LOADING_PAGE = "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;color:#374151">
<p>Starting Interview Assistant…</p></body></html>`);

/**
 * Development only: asks the server for the page once and waits until it is compiled
 * (`next dev` compiles on first use, up to half a minute). A window that opens the page
 * while it is still compiling can stay on "Loading…" with buttons that do nothing.
 */
function warmUp(url) {
  return new Promise(resolve => {
    const request = http.get(url, response => {
      response.resume();
      response.on("end", resolve);
    });
    request.on("error", () => resolve());
    request.setTimeout(START_TIMEOUT_MS, () => { request.destroy(); resolve(); });
  });
}

async function start() {
  log(`starting Interview Assistant ${app.getVersion()} (${DEV ? "development" : "installed"}), Electron ${process.versions.electron}`);
  const dataDir = prepareDataDir();
  const port = await freePort();
  appOrigin = `http://127.0.0.1:${port}`;
  configureSession();
  configureCapturePicker();
  configureKeyStorage(dataDir);
  configureWindowControls(dataDir);
  const window = createWindow();
  await window.loadURL(LOADING_PAGE);
  await startServer(port, dataDir);
  log(`server ready on ${appOrigin}, data in ${dataDir}`);
  if (DEV) {
    await warmUp(appOrigin + "/");
    log("page compiled");
  }
  await window.loadURL(appOrigin + "/");
}

app.on("window-all-closed", () => {
  stopServer();
  app.quit();
});
app.on("before-quit", stopServer);
app.on("will-quit", () => globalShortcut.unregisterAll());
app.on("child-process-gone", (event, details) => log(`${details.type} process gone: ${details.reason} (exit code ${details.exitCode})`));
