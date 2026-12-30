"use client";

// Turns a shared tab/system audio track into 16 kHz mono Float32 chunks of 100 ms,
// the format every caption provider here accepts (Deepgram and AssemblyAI as 16-bit
// PCM, Sherpa-ONNX as float32).
//
// The audio graph runs at the track's own rate (usually 48 kHz) and is downsampled
// here. Asking the browser for a 16 kHz context instead makes it resample the live
// track internally, which can drop or repeat bits of audio under load and garble
// words ("pipelines" heard as "ipelineselines").

export const SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = SAMPLE_RATE / 10;

// Runs on the audio thread. Mixes to mono, then averages each 1/16000 s window of input
// samples into one output sample (a box filter, enough to avoid aliasing for speech),
// keeping the fractional position across render blocks so no sample is lost or doubled.
const WORKLET = `
class PcmChunker extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / ${SAMPLE_RATE};
    this.position = 0;   // input samples consumed into the current output sample
    this.sum = 0;
    this.count = 0;
    this.buffer = new Float32Array(${CHUNK_SAMPLES});
    this.length = 0;
  }
  push(value) {
    this.buffer[this.length++] = value;
    if (this.length === this.buffer.length) {
      this.port.postMessage(this.buffer, [this.buffer.buffer]);
      this.buffer = new Float32Array(${CHUNK_SAMPLES});
      this.length = 0;
    }
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const channels = input.length;
    const frames = input[0].length;
    for (let i = 0; i < frames; i++) {
      let mono = 0;
      for (let c = 0; c < channels; c++) mono += input[c][i];
      this.sum += mono / channels;
      this.count++;
      this.position += 1;
      if (this.position >= this.step) {
        this.push(this.sum / this.count);
        this.position -= this.step;
        this.sum = 0;
        this.count = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-chunker', PcmChunker);
`;

/** Starts capturing; returns a function that stops it. */
export async function startPcmCapture(stream: MediaStream, onChunk: (samples: Float32Array) => void): Promise<() => void> {
  // Same rate as the shared track, so the browser does not resample it.
  const trackRate = stream.getAudioTracks()[0]?.getSettings().sampleRate;
  const context = new AudioContext(trackRate ? { sampleRate: trackRate } : undefined);
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const source = context.createMediaStreamSource(stream);
  const chunker = new AudioWorkletNode(context, "pcm-chunker", { channelCountMode: "explicit", channelCount: 2 });
  chunker.port.onmessage = event => onChunk(event.data as Float32Array);
  // A silent path to the speakers keeps the graph running without playing the audio twice.
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(chunker).connect(mute).connect(context.destination);
  if (context.state === "suspended") await context.resume();
  return () => {
    chunker.port.onmessage = null;
    source.disconnect();
    chunker.disconnect();
    mute.disconnect();
    context.close().catch(() => {});
  };
}

/** Float32 samples (-1..1) as 16-bit little-endian PCM. */
export function toPcm16(samples: Float32Array): ArrayBuffer {
  const out = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out.buffer;
}
