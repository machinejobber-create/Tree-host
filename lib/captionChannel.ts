"use client";

import { captionConfig, type ApiKeys } from "./settings";
import { openCaptionSession, providerName, type CaptionSession } from "./captions";
import { SAMPLE_RATE, startPcmCapture } from "./pcmCapture";
import { countCaptionAudio } from "./usage";

// One live audio source (the computer's sound, or the microphone) captioned by the provider
// chosen in Settings: captures the audio, keeps a connection to the provider open, and
// reconnects when it drops. Audio captured while (re)connecting is sent once connected.

// Reconnect quickly after a dropped connection, slowly when it never opened (wrong key or URL).
const RECONNECT_DELAY_MS = 2_000;
const FAILED_RETRY_MS = 10_000;
// Audio kept while (re)connecting, so the start of a question is not lost: 10 s of 100 ms chunks.
const MAX_PENDING_CHUNKS = 100;

export type ChannelStatus = "connecting" | "live" | "reconnecting";

export interface CaptionChannelOptions {
  stream: MediaStream;
  /** For the log: which source this is ("computer" or "microphone"). */
  label?: string;
  /** The latest keys from Settings; read at each (re)connection. */
  keys: () => ApiKeys;
  onTranscript: (text: string, isFinal: boolean) => void;
  /** `error` undefined leaves the last message shown; null clears it. */
  onStatus: (status: ChannelStatus, error?: string | null) => void;
  /** Loudness of each 100 ms chunk (root mean square, 0..1). */
  onLevel?: (level: number) => void;
}

/** Root mean square of the samples: about 0.001 for silence, 0.05–0.3 for speech. */
export function rms(samples: Float32Array) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

export class CaptionChannel {
  private session: CaptionSession | null = null;
  private sessionKeys: ApiKeys | null = null;
  private open = false;
  private pending: Float32Array[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  // Incremented for every connection; events from older connections are ignored.
  private generation = 0;
  private running = false;
  private stopCapture: (() => void) | null = null;
  private wasLive = false;

  constructor(private readonly options: CaptionChannelOptions) {}

  /** Starts capturing and connecting. Throws when the audio cannot be read. */
  async start() {
    this.running = true;
    this.stopCapture = await startPcmCapture(this.options.stream, chunk => this.onChunk(chunk));
    if (!this.running) {
      this.stopCapture();
      this.stopCapture = null;
      return;
    }
    void this.connect();
  }

  /**
   * Continues with another stream of the same source (Windows ended the old one, for example
   * when the audio device changed), keeping the provider connection open.
   */
  async replaceStream(stream: MediaStream) {
    this.stopCapture?.();
    this.stopCapture = null;
    if (!this.running) return;
    const stopCapture = await startPcmCapture(stream, chunk => this.onChunk(chunk));
    if (this.running) this.stopCapture = stopCapture;
    else stopCapture();
  }

  stop() {
    this.running = false;
    this.generation++;
    clearTimeout(this.timer);
    this.session?.close();
    this.session = null;
    this.open = false;
    this.pending = [];
    this.stopCapture?.();
    this.stopCapture = null;
  }

  private onChunk(chunk: Float32Array) {
    this.options.onLevel?.(rms(chunk));
    if (this.open && this.session) {
      this.send(this.session, chunk);
    } else {
      this.pending.push(chunk);
      if (this.pending.length > MAX_PENDING_CHUNKS) this.pending.shift();
    }
  }

  private send(session: CaptionSession, chunk: Float32Array) {
    session.send(chunk);
    const keys = this.sessionKeys ?? this.options.keys();
    countCaptionAudio(keys.captionProvider, chunk.length / SAMPLE_RATE, session.usageTicket, keys.deepgram);
  }

  private async connect() {
    const gen = ++this.generation;
    const keys = this.options.keys();
    const name = providerName(keys.captionProvider);
    this.open = false;
    this.options.onStatus(this.wasLive ? "reconnecting" : "connecting");

    const retry = (opened: boolean, reason?: string) => {
      if (gen !== this.generation || !this.running) return;
      console.info(`[captions] ${this.options.label ?? "audio"}: ${name} ${opened ? "connection lost" : "could not connect"}${reason ? ` (${reason})` : ""}; retrying`);
      this.session = null;
      this.open = false;
      this.wasLive = true;
      this.options.onStatus("reconnecting", opened
        ? `${name} connection lost${reason ? ` (${reason})` : ""}. Reconnecting…`
        : `Could not connect to ${name}${reason ? `: ${reason}` : ""}. Check it in Settings. Retrying in ${FAILED_RETRY_MS / 1000} s…`);
      this.timer = setTimeout(() => void this.connect(), opened ? RECONNECT_DELAY_MS : FAILED_RETRY_MS);
    };

    try {
      const session = await openCaptionSession(
        keys.captionProvider,
        captionConfig(keys),
        keys.assemblyai ? { "x-assemblyai-key": keys.assemblyai } : {},
        {
          onOpen: () => {
            if (gen !== this.generation) return;
            this.open = true;
            if (this.wasLive) console.info(`[captions] ${this.options.label ?? "audio"}: ${name} reconnected`);
            this.wasLive = true;
            this.options.onStatus("live", null);
            // Send what was captured while connecting.
            for (const chunk of this.pending.splice(0)) {
              if (!this.session) break;
              this.send(this.session, chunk);
            }
          },
          onTranscript: (text, isFinal) => {
            if (gen === this.generation) this.options.onTranscript(text, isFinal);
          },
          onClose: ({ opened, reason }) => retry(opened, reason),
        },
      );
      if (gen !== this.generation) {
        session.close();
        return;
      }
      this.sessionKeys = keys;
      this.session = session;
      // Opened before openCaptionSession returned: send what was captured meanwhile.
      if (this.open) for (const chunk of this.pending.splice(0)) this.send(session, chunk);
    } catch (failure) {
      retry(false, failure instanceof Error ? failure.message : undefined);
    }
  }
}
