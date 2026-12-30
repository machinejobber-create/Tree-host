// Runs in the app window before the page. Tells the page it is inside the desktop app
// (lib/desktop.ts) and lets it list and pick a window to show; nothing else of the
// computer is reachable from the page.

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("interviewDesktop", {
  isDesktop: true,
  keys: (action, settings) => ipcRenderer.invoke("settings:keys", action, settings),
  platform: process.platform,
  /** Open windows and screens, with a small picture of each. */
  listCaptureSources: () => ipcRenderer.invoke("capture:list"),
  /** The window or screen the next video-only capture shows. */
  selectVideoSource: id => ipcRenderer.invoke("capture:select", id),
  /** Current desktop window preferences and visibility. */
  getWindowState: () => ipcRenderer.invoke("window:get"),
  /** Update the desktop window preferences and return the resulting state. */
  setWindowState: changes => ipcRenderer.invoke("window:set", changes),
  /** Called whenever the state changes (also by the keyboard shortcuts). Returns a function that stops it. */
  onWindowState: callback => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on("window:state", listener);
    return () => ipcRenderer.removeListener("window:state", listener);
  },
});
