/**
 * Utility functions for handling audio transcription and preventing duplicates
 */

import { audioSourceDetector } from './audioSourceDetector';

export interface ChatMessage {
  id: string;
  text: string;
  // When the bubble started, and when its last part arrived.
  timestamp: string;
  updatedAt?: string;
  speaker: 'user' | 'system' | 'external';
  isInterim?: boolean;
}

// About 8 hours of captions.
const MAX_MESSAGES = 5000;
// A caption from the same speaker within this time of the last one continues its bubble, so
// a sentence split by a pause reads as one. A question always ends its bubble.
export const CONTINUE_BUBBLE_MS = 4000;

/** Words each speaker is saying right now (not final yet); "" when none. */
export interface LiveWords {
  interviewer: string;
  me: string;
}

export const NO_LIVE_WORDS: LiveWords = { interviewer: "", me: "" };

/** True when the next caption from `speaker` continues `message` (the newest one). */
export function continuesBubble(message: ChatMessage | undefined, speaker: ChatMessage["speaker"], now = Date.now()) {
  if (!message || message.isInterim || message.speaker !== speaker) return false;
  if (/\?["')]?$/.test(message.text.trim())) return false;
  return now - Date.parse(message.updatedAt ?? message.timestamp) < CONTINUE_BUBBLE_MS;
}

export class TranscriptionManager {
  private finalTranscripts: Set<string> = new Set();
  private lastProcessedTime: number = 0;
  // A repeat of the previous caption within this time is a duplicate event, not new speech.
  private readonly DUPLICATE_WINDOW_MS = 3000;
  private lastText = '';
  private readonly MIN_TEXT_LENGTH = 3; // Minimum text length to process
  private messages: ChatMessage[] = [];

  /**
   * Processes a transcript and determines if it should be added
   * @param text The transcript text
   * @param isFinal Whether this is a final transcript from Deepgram
   * @param speaker The speaker type (system, external, user)
   * @returns Whether this text should be added to the transcription
   */
  shouldAddTranscript(text: string, isFinal: boolean = true, speaker: 'user' | 'system' | 'external' = 'external'): boolean {
    if (!text || text.trim().length < this.MIN_TEXT_LENGTH) {
      return false;
    }

    // Only process final transcripts to avoid duplicates
    if (!isFinal) {
      return false;
    }

    const normalizedText = this.normalizeText(text);
    const now = Date.now();

    // Providers can resend a final caption (e.g. after a reconnect); drop only such repeats.
    // Captions arriving close together are kept: they are separate parts of the speech.
    if (normalizedText === this.lastText && now - this.lastProcessedTime < this.DUPLICATE_WINDOW_MS) {
      return false;
    }

    this.finalTranscripts.add(normalizedText);
    this.lastText = normalizedText;
    this.lastProcessedTime = now;

    // Add to messages
    this.addMessage(text, speaker, isFinal);

    // Clean up old transcripts to prevent memory issues
    this.cleanupOldTranscripts();

    return true;
  }

  /**
   * Adds a message to the chat history
   */
  addMessage(text: string, speaker: 'user' | 'system' | 'external' = 'external', isFinal: boolean = true): void {
    const last = this.messages[this.messages.length - 1];
    if (isFinal && continuesBubble(last, speaker)) {
      const now = new Date().toISOString();
      this.messages[this.messages.length - 1] = { ...last, text: `${last.text} ${text.trim()}`, updatedAt: now };
      return;
    }
    const message: ChatMessage = {
      id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      text: text.trim(),
      timestamp: new Date().toISOString(),
      speaker,
      isInterim: !isFinal
    };

    this.messages.push(message);

    // Sessions keep every caption; this cap only guards against runaway growth.
    if (this.messages.length > MAX_MESSAGES) {
      this.messages = this.messages.slice(-MAX_MESSAGES);
    }
  }

  /**
   * Gets all chat messages
   */
  getMessages(): ChatMessage[] {
    return [...this.messages];
  }

  /**
   * Detects speaker based on audio characteristics and text content
   */
  detectSpeaker(audioSource: 'microphone' | 'system' | 'mixed', text?: string): 'user' | 'system' | 'external' {
    if (text) {
      return audioSourceDetector.detectSpeaker(text, audioSource);
    }
    
    // Fallback to simple audio source mapping
    switch (audioSource) {
      case 'microphone':
        return 'external'; // External person speaking into mic
      case 'system':
        return 'system';   // System/computer audio
      case 'mixed':
      default:
        return 'external'; // Default to external for mixed sources
    }
  }

  /**
   * Normalizes text for comparison (removes extra whitespace, converts to lowercase)
   */
  private normalizeText(text: string): string {
    return text.trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /**
   * Removes old transcripts from tracking (keep only last 100 entries)
   */
  private cleanupOldTranscripts(): void {
    if (this.finalTranscripts.size > 100) {
      const transcripts = Array.from(this.finalTranscripts);
      this.finalTranscripts.clear();
      // Keep only the last 50 entries
      transcripts.slice(-50).forEach(transcript => {
        this.finalTranscripts.add(transcript);
      });
    }
  }

  /** Replaces the captions with a saved session's captions. */
  load(messages: ChatMessage[]): void {
    this.reset();
    this.messages = messages.filter(m => !m.isInterim).slice(-MAX_MESSAGES);
  }

  /**
   * Forgets recently seen text (used when audio reconnects) but keeps the captions.
   */
  clearDuplicateTracking(): void {
    this.finalTranscripts.clear();
    this.lastText = '';
    this.lastProcessedTime = 0;
  }

  /**
   * Resets the transcription manager state
   */
  reset(): void {
    this.finalTranscripts.clear();
    this.lastText = '';
    this.lastProcessedTime = 0;
    this.messages = [];
  }

  /**
   * Formats text with timestamp
   */
  formatWithTimestamp(text: string): string {
    const timestamp = new Date().toLocaleTimeString();
    return ` [${timestamp}] ${text}`;
  }
}

export const transcriptionManager = new TranscriptionManager();
