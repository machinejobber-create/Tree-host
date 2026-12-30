// Who said a caption: the candidate (Me) or the interviewer.
//
// Both audio sources can hear the candidate: the microphone, and on some computers the
// computer's sound as well (a headset or call app that plays your own voice back). So the
// source that produced a caption does not tell who spoke. The microphone's loudness does:
// while the candidate speaks, the microphone is loud, and louder than the computer's sound.
// While the interviewer speaks, the microphone is quiet (headphones) or hears them more
// softly than the computer plays them (speakers).

// Loudness (RMS) above which the microphone counts as hearing speech.
const MIC_SPEECH_LEVEL = 0.02;
// Share of the caption's time the microphone must hear speech for it to count as Me.
const MIN_SPEAKING_SHARE = 0.3;
// How much louder (or at least how loud) the microphone must be than the computer's sound.
const MIC_OVER_SYSTEM = 0.8;
// Speech rate used to estimate how long a caption took to say, and the providers' delay
// between the end of the speech and the final caption.
const WORDS_PER_SECOND = 2.5;
const CAPTION_DELAY_MS = 1200;
const KEEP_MS = 60_000;

interface Sample {
  at: number;
  level: number;
}

export interface SpeakerDecision {
  speaker: "me" | "interviewer";
  // For the log: how much of the caption's time the microphone heard speech, and the mean
  // loudness of each source then.
  micShare: number;
  micMean: number;
  systemMean: number;
}

export class SpeakerTracker {
  private mic: Sample[] = [];
  private system: Sample[] = [];

  micLevel(level: number, now = Date.now()) {
    this.add(this.mic, level, now);
  }

  systemLevel(level: number, now = Date.now()) {
    this.add(this.system, level, now);
  }

  /**
   * Who said `text`, a final caption that has just arrived from `source`. A microphone
   * caption is Me unless the computer was playing louder than the microphone heard (the
   * microphone picking up the speakers). A caption of the computer's sound is Me only when
   * the microphone heard speech, louder than the computer, while it was said.
   */
  decide(text: string, now = Date.now(), source: "computer" | "microphone" = "computer"): SpeakerDecision {
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    const end = now - CAPTION_DELAY_MS;
    const start = end - Math.min(30_000, Math.max(1_000, (words / WORDS_PER_SECOND) * 1000));
    const mic = this.mic.filter(s => s.at >= start && s.at <= now);
    const system = this.system.filter(s => s.at >= start && s.at <= now);
    const mean = (samples: Sample[]) => (samples.length ? samples.reduce((sum, s) => sum + s.level, 0) / samples.length : 0);
    const micShare = mic.length ? mic.filter(s => s.level >= MIC_SPEECH_LEVEL).length / mic.length : 0;
    const micMean = mean(mic);
    const systemMean = mean(system);
    const me = source === "microphone"
      ? !(systemMean >= MIC_SPEECH_LEVEL && systemMean > micMean)
      : micShare >= MIN_SPEAKING_SHARE && micMean >= systemMean * MIC_OVER_SYSTEM;
    return { speaker: me ? "me" : "interviewer", micShare, micMean, systemMean };
  }

  clear() {
    this.mic = [];
    this.system = [];
  }

  private add(samples: Sample[], level: number, now: number) {
    samples.push({ at: now, level });
    while (samples.length && now - samples[0].at > KEEP_MS) samples.shift();
  }
}
