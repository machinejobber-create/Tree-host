"use client";
import { createPortal } from "react-dom";
import { AlertTriangle, Mic, Volume2 } from "lucide-react";

import { useCallback, useEffect, useRef, useState } from "react";
import { MicOffIcon } from "lucide-react";
import { MicIcon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { WindowPreview } from "@/components/WindowPreview";
import { cn } from "@/lib/utils";
import { transcriptionManager } from "@/lib/transcriptionManager";
import { captionConfig, useKeys } from "@/lib/settings";
import { flushCaptionUsage } from "@/lib/usage";
import { CaptionChannel, type ChannelStatus } from "@/lib/captionChannel";
import { MIC_SETTING } from "@/lib/settings";
import { EchoFilter, NOT_DESKTOP_MESSAGE, captureMicrophone, captureSystemAudio, isDesktopApp } from "@/lib/desktop";
import { SpeakerTracker } from "@/lib/speakerAttribution";
import { missingCaptionSetting, providerName } from "@/lib/captions";

// The computer's sound counts as silent below this loudness (RMS)...
const SILENCE_LEVEL = 0.004;
// ...and after this long without sound while connected, a hint is shown.
const SILENCE_WARNING_MS = 20_000;


type Status = "idle" | ChannelStatus;

interface RecorderTranscriberProps {
  controlsHost: HTMLDivElement | null;
  addTextinTranscription: (text: string, speaker?: "user" | "system" | "external") => void;
  onOpenSettings?: () => void;
  // Words still being recognized for a speaker ("" when none); streamed live in the captions.
  onInterim: (text: string, speaker: "interviewer" | "me") => void;
}

/** A small loudness bar (0..1 RMS shown on a speech-friendly scale). */
function LevelMeter({ label, level, active }: { label: string; level: number; active: boolean }) {
  const percent = active ? Math.min(100, Math.round(Math.sqrt(level / 0.3) * 100)) : 0;
  return (
    <div className="flex items-center gap-2 text-[11px] text-gray-600" title={`${label} loudness`}>
      <span className="w-20 shrink-0">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded bg-gray-200" role="meter" aria-label={`${label} level`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div className="h-full bg-green-500 transition-[width] duration-100" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

export default function RecorderTranscriber({ controlsHost, addTextinTranscription, onOpenSettings, onInterim }: RecorderTranscriberProps) {
  const keys = useKeys();
  const provider = keys.captionProvider;
  const missing = missingCaptionSetting(provider, captionConfig(keys));

  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [micEnabled, setMicEnabled] = useState(false);
  const [micStatus, setMicStatus] = useState<Status>("idle");
  const [micError, setMicError] = useState<string | null>(null);
  const [levels, setLevels] = useState({ system: 0, mic: 0 });
  const [silent, setSilent] = useState(false);

  // Live objects outside React state: callbacks from audio and sockets read the latest ones.
  const addTextRef = useRef(addTextinTranscription);
  addTextRef.current = addTextinTranscription;
  const onInterimRef = useRef(onInterim);
  onInterimRef.current = onInterim;
  const setInterim = useCallback((text: string, speaker: "interviewer" | "me" = "interviewer") => onInterimRef.current(text, speaker), []);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const channels = useRef<CaptionChannel[]>([]);
  const streams = useRef<MediaStream[]>([]);
  const echo = useRef(new EchoFilter());
  const speakers = useRef(new SpeakerTracker());
  const micOnRef = useRef(false);
  const lastSoundAt = useRef(0);
  const connectedRef = useRef(false);

  const stop = useCallback(() => {
    connectedRef.current = false;
    channels.current.forEach(channel => channel.stop());
    channels.current = [];
    streams.current.forEach(stream => stream.getTracks().forEach(track => track.stop()));
    streams.current = [];
    echo.current.clear();
    speakers.current.clear();
    micOnRef.current = false;
    setConnected(false);
    setStatus("idle");
    setMicStatus("idle");
    setMicError(null);
    setSilent(false);
    setLevels({ system: 0, mic: 0 });
    setInterim("", "interviewer");
    setInterim("", "me");
    // Captions stay in the session; only duplicate tracking starts over.
    transcriptionManager.clearDuplicateTracking();
    flushCaptionUsage();
  }, [setInterim]);

  /**
   * A final caption from either source. Both can hear the same words (the microphone hears
   * the speakers; some headsets and call apps play your own voice back into the computer's
   * sound), so the second copy is dropped, and who spoke is decided by the microphone's
   * loudness at the time (lib/speakerAttribution.ts), not by the source.
   */
  const addFinal = useCallback((text: string, source: "computer" | "microphone") => {
    if (echo.current.isEcho(text)) {
      console.info(`[captions] ${source}: dropped, repeats a caption from the last seconds`);
      return;
    }
    const decision = micOnRef.current ? speakers.current.decide(text, Date.now(), source) : null;
    const me = decision ? decision.speaker === "me" : false;
    if (decision) {
      console.info(`[captions] ${source}: ${me ? "Me" : "Interviewer"} (mic speaking ${Math.round(decision.micShare * 100)}%, mic ${decision.micMean.toFixed(3)}, computer ${decision.systemMean.toFixed(3)})`);
    }
    echo.current.heard(text);
    const speaker = me ? "user" : "external";
    if (transcriptionManager.shouldAddTranscript(text, true, speaker)) addTextRef.current(text, speaker);
  }, []);

  /**
   * Windows ends a capture when the audio device changes (a headset plugged in, a call
   * switching devices). Captions then continue with a new capture of the same source on the
   * same connection, instead of disconnecting. Gives up after a few tries.
   */
  const keepCapturing = useCallback((stream: MediaStream, channel: CaptionChannel, label: string, recapture: () => Promise<MediaStream>, onLost: () => void) => {
    stream.getAudioTracks()[0]?.addEventListener("ended", async () => {
      if (!connectedRef.current) return;
      console.info(`[captions] ${label}: Windows ended the audio capture; capturing again`);
      for (let attempt = 1; attempt <= 3 && connectedRef.current; attempt++) {
        try {
          const next = await recapture();
          if (!connectedRef.current) {
            next.getTracks().forEach(track => track.stop());
            return;
          }
          streams.current.push(next);
          await channel.replaceStream(next);
          keepCapturing(next, channel, label, recapture, onLost);
          console.info(`[captions] ${label}: capturing again`);
          return;
        } catch {
          await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
        }
      }
      if (connectedRef.current) {
        console.info(`[captions] ${label}: could not capture again`);
        onLost();
      }
    });
  }, []);

  const startMicrophone = useCallback(async () => {
    let stream: MediaStream;
    try {
      stream = await captureMicrophone();
    } catch {
      setMicError("The microphone could not be opened. Check that one is connected and allowed in Windows privacy settings.");
      return;
    }
    if (!connectedRef.current) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    streams.current.push(stream);
    const channel = new CaptionChannel({
      stream,
      label: "microphone",
      keys: () => keysRef.current,
      onStatus: (next, message) => { setMicStatus(next); if (message !== undefined) setMicError(message); },
      onLevel: level => {
        speakers.current.micLevel(level);
        setLevels(previous => ({ ...previous, mic: level }));
      },
      onTranscript: (text, isFinal) => {
        if (!isFinal) {
          setInterim(text, "me");
          return;
        }
        setInterim("", "me");
        addFinal(text, "microphone");
      },
    });
    channels.current.push(channel);
    try {
      await channel.start();
      micOnRef.current = true;
      keepCapturing(stream, channel, "microphone", captureMicrophone, () => {
        channel.stop();
        micOnRef.current = false;
        setMicStatus("idle");
        setMicError("The microphone stopped (unplugged?). Captions of this computer's sound continue; Disconnect and Connect to use the microphone again.");
      });
    } catch {
      setMicError("The microphone audio could not be read.");
    }
  }, [addFinal, keepCapturing, setInterim]);

  const start = useCallback(async () => {
    if (missing) {
      setError(`Live captions with ${providerName(provider)} need your ${missing}. Add it in Settings.`);
      return;
    }
    if (!isDesktopApp()) {
      setError(NOT_DESKTOP_MESSAGE);
      return;
    }
    setError(null);
    let stream: MediaStream;
    try {
      stream = await captureSystemAudio();
    } catch (failure) {
      const name = failure instanceof Error ? failure.name || failure.message : "";
      setError(name === "NoSystemAudio"
        ? "This computer's sound could not be captured. Check that an output device (speakers or headphones) is enabled in Windows."
        : `This computer's sound could not be captured${name ? ` (${name})` : ""}. Click Connect to try again.`);
      return;
    }
    connectedRef.current = true;
    streams.current.push(stream);
    const includeMic = localStorage.getItem(MIC_SETTING) === "true";
    setMicEnabled(includeMic);
    setConnected(true);
    lastSoundAt.current = Date.now();
    const channel = new CaptionChannel({
      stream,
      label: "computer",
      keys: () => keysRef.current,
      onStatus: (next, message) => { setStatus(next); if (message !== undefined) setError(message); },
      onLevel: level => {
        if (level >= SILENCE_LEVEL) lastSoundAt.current = Date.now();
        speakers.current.systemLevel(level);
        setLevels(previous => ({ ...previous, system: level }));
      },
      onTranscript: (text, isFinal) => {
        if (!isFinal) {
          setInterim(text);
          return;
        }
        setInterim("");
        addFinal(text, "computer");
      },
    });
    channels.current.push(channel);
    try {
      await channel.start();
    } catch {
      stop();
      setError("This computer's sound could not be read. Restart the app and try again.");
      return;
    }
    keepCapturing(stream, channel, "computer", captureSystemAudio, () => {
      stop();
      setError("This computer's sound stopped and could not be captured again. Check the output device in Windows Sound settings, then click Connect.");
    });
    if (includeMic) void startMicrophone();
  }, [missing, provider, stop, startMicrophone, setInterim, addFinal, keepCapturing]);

  // The hint when the computer has been silent for a while (the call muted, or not started).
  useEffect(() => {
    if (!connected) return;
    const timer = setInterval(() => setSilent(Date.now() - lastSoundAt.current > SILENCE_WARNING_MS), 1000);
    return () => clearInterval(timer);
  }, [connected]);

  useEffect(() => stop, [stop]);

  const liveName = providerName(provider);

  return (
    <div className="w-full relative">
      <div className="grid grid-cols-1 mt-2 align-middle items-center gap-2">
        {controlsHost && createPortal(
          <Button type="button" size="sm" onClick={() => (connected ? stop() : start())}
            className="gap-2 bg-green-600 text-white hover:bg-green-700">
            {connected ? <MicOffIcon aria-hidden className="h-4 w-4" /> : <MicIcon className="h-4 w-4" />}
            {connected ? "Disconnect" : "Connect"}
          </Button>, controlsHost)}

        {missing && !connected && (
          <div role="alert" className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900">
            {liveName} captions need your {missing}.{" "}
            {onOpenSettings && <button type="button" onClick={onOpenSettings} className="font-medium underline hover:text-amber-700">Open Settings</button>}
          </div>
        )}
        {error && (
          <div role="alert" className="flex items-start gap-1.5 text-xs text-red-700 bg-red-50 border border-red-200 px-2 py-1">
            <AlertTriangle aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />{error}
          </div>
        )}
        {micError && (
          <div role="alert" className="text-xs text-amber-900 bg-amber-50 border border-amber-300 px-2 py-1">
            <Mic aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1" />{micError}
          </div>
        )}
        {connected && (
          <div className="mt-1 space-y-1">
            <div className="text-xs text-gray-600">
              <Volume2 aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mr-1" />{status === "live" ? `All sound on this computer captioned by ${liveName}` : `Connecting to ${liveName}…`}
              {micEnabled && micStatus === "live" && <> · <Mic aria-hidden className="inline h-[1.05em] w-[1.05em] shrink-0 align-[-0.15em] mx-0.5" />microphone as Me</>}
            </div>
            <LevelMeter label="This computer" level={levels.system} active={connected} />
            {micEnabled && <LevelMeter label="Microphone" level={levels.mic} active={micStatus !== "idle"} />}
            {micEnabled && (
              <p className="text-[11px] text-gray-500">Use headphones: with speakers the microphone also hears the interviewer.</p>
            )}
            {silent && (
              <div role="status" className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900">
                No sound from this computer for {SILENCE_WARNING_MS / 1000} s. Is the call&apos;s audio playing (and not muted)?
              </div>
            )}
          </div>
        )}

        <WindowPreview />
      </div>
      <div
        className="mt-3 inline-flex items-center gap-2 rounded-full border border-gray-700 bg-gray-800 px-3 py-1.5 text-white shadow-sm"
      >
        <span className={cn("text-sm font-medium", {
          "text-green-400": status === "live",
          "text-amber-300": status === "connecting" || status === "reconnecting",
          "text-gray-400": status === "idle",
        })}>
          {status === "live"
            ? "Interviewer Connected"
            : status === "connecting"
              ? `⏳ Connecting to ${liveName}…`
              : status === "reconnecting"
                ? `⏳ Reconnecting to ${liveName}…`
                : missing
                  ? "Captions need setup"
                  : `Ready · ${liveName}`}
        </span>
        <MicIcon
          className={cn("h-4 w-4 transition-all duration-300", {
            "fill-green-400 drop-shadow-glowBlue animate-pulse": status === "live",
            "fill-gray-400": status !== "live",
          })}
        />
      </div>
    </div>
  );
}
