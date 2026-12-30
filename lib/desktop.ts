"use client";

// The desktop app (electron/): its window exposes `window.interviewDesktop` (preload.cjs),
// and its main process answers every screen-capture request with the computer's whole
// sound output (Windows loopback), without a picker. So captions hear every app: Zoom,
// Teams, Meet in any browser, a softphone.

export interface CaptureSource {
  id: string;
  name: string;
  kind: "window" | "screen";
  /** A small picture of it (data: URL), "" when Windows gives none (a minimized window). */
  thumbnail: string;
}

export interface WindowState {
  alwaysOnTop: boolean;
  /** Hidden from screen sharing, recordings, screenshots and the taskbar. */
  stealth: boolean;
  /** Mouse interaction leaves the foreground application focused. */
  preserveFocus: boolean;
  /** The window is hidden (Ctrl+Shift+H shows it). Never saved. */
  hidden: boolean;
}

export interface DesktopBridge {
  isDesktop: true;
  keys: (action: "load" | "save" | "clear", settings?: import("./settings").ApiKeys) => Promise<import("./settings").ApiKeys | null | void>;
  platform: string;
  listCaptureSources: () => Promise<CaptureSource[]>;
  selectVideoSource: (id: string) => Promise<boolean>;
  getWindowState: () => Promise<WindowState>;
  setWindowState: (changes: Partial<Pick<WindowState, "alwaysOnTop" | "stealth" | "preserveFocus">>) => Promise<WindowState>;
  onWindowState: (callback: (state: WindowState) => void) => () => void;
}

declare global {
  interface Window {
    interviewDesktop?: DesktopBridge;
  }
}

export function isDesktopApp() {
  return typeof window !== "undefined" && window.interviewDesktop?.isDesktop === true;
}

export const NOT_DESKTOP_MESSAGE =
  "Live captions work in the Interview Assistant desktop app. Start it with npm run desktop (or the installed app).";

/** Everything this computer plays, as an audio-only stream. */
export async function captureSystemAudio(): Promise<MediaStream> {
  // The main process picks the source (screen + loopback audio); the video is not needed.
  // Microphone processing (on by default) would only distort the call's audio: off.
  const media = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  media.getVideoTracks().forEach(track => track.stop());
  const audio = media.getAudioTracks();
  if (!audio.length) throw new Error("NoSystemAudio");
  return new MediaStream(audio);
}

/** Open windows and screens to show (not this app's own window). */
export function listCaptureSources(): Promise<CaptureSource[]> {
  return window.interviewDesktop?.listCaptureSources() ?? Promise.resolve([]);
}

/**
 * The picked window or screen as a video-only stream, for the preview. Its sound is not
 * separate: captions already hear everything the computer plays.
 */
export async function captureWindowVideo(id: string): Promise<MediaStream> {
  if (!(await window.interviewDesktop?.selectVideoSource(id))) throw new Error("This window can no longer be shown.");
  return navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
}

/** The default microphone, with the browser's echo and noise reduction. */
export function captureMicrophone(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false,
  });
}

// ---- The same words heard by both sources -------------------------------------------------
// The microphone hears the speakers, and some headsets and call apps play your own voice back
// into the computer's sound. Either way both sources caption the same words: the copy that
// arrives second repeats a caption from the last seconds and is dropped.

const ECHO_WINDOW_MS = 8_000;
const ECHO_OVERLAP = 0.6;
const MIN_ECHO_WORDS = 4;

// Letters (Latin and beyond), digits and apostrophes.
const words = (text: string) => text.toLowerCase().match(/[a-z0-9'À-￿]+/g) ?? [];

export class EchoFilter {
  private recent: { at: number; words: Set<string> }[] = [];

  /** Records a caption that was added (from either source). */
  heard(text: string, now = Date.now()) {
    this.recent.push({ at: now, words: new Set(words(text)) });
    this.recent = this.recent.filter(entry => now - entry.at <= ECHO_WINDOW_MS);
  }

  /** True when a caption mostly repeats words captioned in the last seconds. */
  isEcho(text: string, now = Date.now()) {
    const spoken = words(text);
    // Short replies ("Yes, I did") share common words by chance: never treated as echo.
    if (spoken.length < MIN_ECHO_WORDS) return false;
    const played = new Set<string>();
    for (const entry of this.recent) if (now - entry.at <= ECHO_WINDOW_MS) entry.words.forEach(word => played.add(word));
    const repeated = spoken.filter(word => played.has(word)).length;
    return repeated / spoken.length >= ECHO_OVERLAP;
  }

  clear() {
    this.recent = [];
  }
}
