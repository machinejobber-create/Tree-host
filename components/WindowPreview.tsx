"use client";
import { AlertTriangle, Monitor } from "lucide-react";

import { useCallback, useEffect, useRef, useState } from "react";
import { captureWindowVideo, isDesktopApp, listCaptureSources, type CaptureSource } from "@/lib/desktop";

/**
 * Optional: shows any open window or screen (a call, a shared document, a browser tab's
 * window) next to the interview. Video only; captions hear all of the computer's sound
 * whether or not a window is shown.
 */
export function WindowPreview() {
  const [sources, setSources] = useState<CaptureSource[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [shownName, setShownName] = useState("");
  const [minimized, setMinimized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    setStream(null);
    setShownName("");
  }, []);

  useEffect(() => stop, [stop]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
  }, [stream, minimized]);

  const openPicker = async () => {
    setError(null);
    setLoading(true);
    try {
      setSources(await listCaptureSources());
    } catch {
      setError("The list of windows could not be read.");
    } finally {
      setLoading(false);
    }
  };

  const show = async (source: CaptureSource) => {
    setSources(null);
    setError(null);
    try {
      const video = await captureWindowVideo(source.id);
      stop();
      streamRef.current = video;
      // The window was closed (or Windows stopped the capture).
      video.getVideoTracks()[0]?.addEventListener("ended", stop);
      setStream(video);
      setShownName(source.name);
      setMinimized(false);
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : "This window could not be shown.");
    }
  };

  if (!isDesktopApp()) return null;

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={openPicker}
          disabled={loading}
          className="rounded border border-gray-300 bg-white px-2 py-1 hover:bg-gray-50 disabled:opacity-60"
          title="Optional: show a window or screen here. Captions hear all of the computer's sound either way."
        >
          {loading ? "Finding windows…" : stream ? "Show another window…" : "Show a window…"}
        </button>
        {stream && (
          <>
            <button type="button" onClick={() => setMinimized(m => !m)} className="rounded border border-gray-300 bg-white px-2 py-1 hover:bg-gray-50">
              {minimized ? "Show preview" : "Hide preview"}
            </button>
            <button type="button" onClick={stop} className="rounded border border-gray-300 bg-white px-2 py-1 hover:bg-gray-50">
              Stop showing
            </button>
          </>
        )}
      </div>

      {error && <div role="alert" className="mt-2 rounded border border-red-200 bg-red-50 px-2 py-1 text-xs text-red-700"><AlertTriangle aria-hidden className="mr-1 inline h-3.5 w-3.5 align-[-2px]" />{error}</div>}

      {sources && (
        <div role="dialog" aria-label="Choose a window to show" className="mt-2 rounded border border-gray-300 bg-white p-2 shadow-sm">
          <div className="mb-2 flex items-center justify-between text-xs text-gray-600">
            <span>Choose a window or screen. A browser tab shows as its browser window.</span>
            <button type="button" onClick={() => setSources(null)} className="underline">Cancel</button>
          </div>
          {sources.length === 0 ? (
            <p className="text-xs text-gray-500">No windows found.</p>
          ) : (
            <div className="grid max-h-80 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
              {sources.map(source => (
                <button
                  key={source.id}
                  type="button"
                  onClick={() => show(source)}
                  className="flex flex-col items-stretch gap-1 rounded border border-gray-200 p-1 text-left hover:border-blue-500 hover:bg-blue-50"
                  title={source.name}
                >
                  {source.thumbnail
                    // A small data: URL from Windows; nothing for next/image to optimize.
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={source.thumbnail} alt="" className="aspect-video w-full rounded bg-gray-100 object-contain" />
                    : <div className="flex aspect-video w-full items-center justify-center rounded bg-gray-100 text-[11px] text-gray-400">No preview</div>}
                  <span className="truncate text-[11px] text-gray-700">{source.kind === "screen" && <Monitor aria-hidden className="mr-1 inline h-3 w-3 align-[-2px]" />}{source.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {stream && (
        <div className="mt-2 border border-gray-300 bg-gray-50 p-2">
          <div className="mb-1 flex items-center gap-2 text-xs font-medium text-gray-700">
            <span className="h-2 w-2 animate-pulse rounded-full bg-green-500" />
            <span className="truncate">Showing: {shownName}</span>
          </div>
          {!minimized && (
            <video ref={videoRef} className="h-64 w-full bg-black object-contain" muted playsInline autoPlay controls={false} />
          )}
        </div>
      )}
    </div>
  );
}
