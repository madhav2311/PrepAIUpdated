"use client";

// Improved speech recognition wrapper.
//
// Fixes the common problems with the raw webkitSpeechRecognition API:
//  1. Chrome silently STOPS recognition after ~60s or a pause — we auto-restart
//     with a small backoff so "continuous" actually stays continuous.
//  2. interimResults gives instant live text feedback so the user knows the
//     mic heard them (previously only final chunks were shown).
//  3. Microphone audio is paused while the interviewer is speaking, so the
//     TTS voice doesn't get transcribed back as the user's answer (echo).
//  4. Transcript cleanup: capitalization after sentence ends and basic
//     filler-trim, plus de-duplication of repeated final chunks.

export type RecognizerEvents = {
  /** Fired with each newly committed (final) chunk. */
  onFinal?: (finalText: string) => void;
  /** In-progress partial text for the current phrase. */
  onInterim?: (partial: string) => void;
  onStateChange?: (listening: boolean) => void;
  onError?: (message: string) => void;
};

function cleanupChunk(raw: string): string {
  let t = raw.trim();
  if (!t) return "";
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (!/[.!?,,]$/.test(t)) t += ".";
  t = t.replace(/^(and|but|so|also)\s+/i, "");
  return t;
}

export class SpeechRecognizer {
  private recognition: any = null;
  private listening = false;
  private wantListening = false;
  private restartTimer: any = null;
  private finalParts: string[] = [];
  private pausedForSpeech = false;
  private backoff = 300;

  constructor(private events: RecognizerEvents = {}) {}

  static isSupported(): boolean {
    if (typeof window === "undefined") return false;
    return !!(
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition
    );
  }

  get isListening() {
    return this.listening;
  }

  /** Full transcript accumulated so far. */
  get transcript() {
    return this.finalParts.join(" ").trim();
  }

  setEvents(events: RecognizerEvents) {
    this.events = { ...this.events, ...events };
  }

  /** Start (or resume). Idempotent. */
  start() {
    if (typeof window === "undefined") return;
    const SR =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!SR) {
      this.events.onError?.(
        "Speech recognition is not supported in this browser. Please use Google Chrome.",
      );
      return;
    }
    this.wantListening = true;
    if (this.recognition) return;

    const r = new SR();
    r.continuous = true;
    r.interimResults = true; // live partial text
    r.lang = "en-US";
    r.maxAlternatives = 1;

    r.onstart = () => {
      this.listening = true;
      this.backoff = 300;
      this.events.onStateChange?.(true);
    };

    r.onresult = (event: any) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0].transcript;
        if (result.isFinal) {
          const cleaned = cleanupChunk(text);
          // De-dupe: Chrome sometimes re-emits the same final chunk
          const prev = this.finalParts[this.finalParts.length - 1];
          if (cleaned && cleaned.toLowerCase() !== prev?.toLowerCase()) {
            this.finalParts.push(cleaned);
            this.events.onFinal?.(cleaned);
          }
        } else {
          interim += text;
        }
      }
      this.events.onInterim?.(interim.trim());
    };

    r.onerror = (e: any) => {
      // "no-speech" and "aborted" are normal during restarts — ignore.
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        this.stop();
        this.events.onError?.(
          "Microphone access was blocked. Allow mic permission and try again.",
        );
      } else if (e.error === "network") {
        this.events.onError?.("Speech recognition network error — retrying…");
      }
    };

    r.onend = () => {
      this.listening = false;
      this.recognition = null;
      if (!this.pausedForSpeech) this.events.onStateChange?.(false);
      // Chrome ends the session after silence / ~60s. If the user still has
      // the mic toggled on, restart automatically (with a short backoff).
      if (this.wantListening) {
        this.backoff = Math.min(this.backoff * 1.5, 2000);
        this.restartTimer = setTimeout(() => {
          if (this.wantListening && !this.recognition) {
            try {
              this.start();
            } catch {}
          }
        }, this.backoff);
      }
    };

    this.recognition = r;
    try {
      r.start();
    } catch {
      // start() throws if already started — safe to ignore
    }
  }

  /** Temporarily stop while the interviewer speaks (echo prevention). */
  pauseForSpeech() {
    if (this.pausedForSpeech || !this.listening) return;
    this.pausedForSpeech = true;
    this.wantListening = false;
    try {
      this.recognition?.stop();
    } catch {}
  }

  /** Resume after the interviewer finishes. */
  resumeAfterSpeech() {
    if (!this.pausedForSpeech) return;
    this.pausedForSpeech = false;
    this.start();
  }

  /** User turned the mic off. Fully stop. */
  stop() {
    this.wantListening = false;
    this.pausedForSpeech = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    try {
      this.recognition?.stop();
    } catch {}
    this.recognition = null;
    if (this.listening) {
      this.listening = false;
      this.events.onStateChange?.(false);
    }
  }

  resetTranscript() {
    this.finalParts = [];
  }

  /** Take and clear the committed transcript. */
  takeTranscript(): string {
    const t = this.transcript;
    this.resetTranscript();
    return t;
  }
}
