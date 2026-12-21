"use client";

// Hardened speech recognition wrapper.
//
// Fixes Chrome / Android Web Speech API bugs:
//  1. Chrome silently STOPS recognition after ~60s or a pause — auto-restarts.
//  2. Duplicate / cumulative final chunks (especially on mobile Chrome) — tracks
//     processed result indices per session + normalizes/merges overlaps.
//  3. Stale session callbacks — detaches handlers on stop/pause so old sessions
//     can never fire duplicate events after a restart.
//  4. Echo prevention — pauses while TTS is speaking, resumes cleanly after.

export type RecognizerEvents = {
  /** Fired with each newly committed (final) chunk. */
  onFinal?: (finalText: string) => void;
  /** In-progress partial text for the current phrase. */
  onInterim?: (partial: string) => void;
  onStateChange?: (listening: boolean) => void;
  onError?: (message: string) => void;
};

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanupChunk(raw: string): string {
  let t = raw.trim().replace(/\s+/g, " ");
  if (!t) return "";
  t = t.charAt(0).toUpperCase() + t.slice(1);
  if (!/[.!?]$/.test(t)) t += ".";
  t = t.replace(/^(and|but|so|also)\s+/i, "");
  return t;
}

/** Merge a newly spoken phrase into an existing buffer without doubling/overlapping. */
export function mergeSpokenText(existing: string, incoming: string): string {
  const cur = existing.trim();
  const next = incoming.trim();
  if (!next) return cur;
  if (!cur) return next;

  const curNorm = normalize(cur);
  const nextNorm = normalize(next);
  if (!nextNorm) return cur;
  if (!curNorm) return next;

  // Exact duplicate or suffix already captured
  if (curNorm === nextNorm || curNorm.endsWith(nextNorm)) {
    return cur;
  }
  // Chrome/Android cumulative result: new phrase contains everything already in buffer
  if (nextNorm.startsWith(curNorm)) {
    return next;
  }

  // Word-level overlap merge (e.g. "i like building" + "building web apps")
  const curWords = cur.split(/\s+/);
  const nextWords = next.split(/\s+/);
  const curNormWords = curWords.map((w) => normalize(w));
  const nextNormWords = nextWords.map((w) => normalize(w));
  const maxOverlap = Math.min(curNormWords.length, nextNormWords.length, 10);
  for (let len = maxOverlap; len >= 1; len--) {
    const tail = curNormWords.slice(-len).join(" ");
    const head = nextNormWords.slice(0, len).join(" ");
    if (tail && tail === head) {
      return [...curWords, ...nextWords.slice(len)].join(" ").trim();
    }
  }

  return `${cur} ${next}`.trim();
}

export class SpeechRecognizer {
  private recognition: any = null;
  private listening = false;
  private wantListening = false;
  private restartTimer: any = null;
  private finalParts: string[] = [];
  private processedFinals = new Set<number>();
  private pausedForSpeech = false;
  private backoff = 300;
  private sessionId = 0;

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

  private detachAndStop(abort = false) {
    const r = this.recognition;
    if (!r) return;
    this.recognition = null;
    try {
      r.onstart = null;
      r.onresult = null;
      r.onerror = null;
      r.onend = null;
      if (abort && typeof r.abort === "function") r.abort();
      else r.stop();
    } catch {}
    if (this.listening) {
      this.listening = false;
      if (!this.pausedForSpeech) this.events.onStateChange?.(false);
    }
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

    const mySession = ++this.sessionId;
    this.processedFinals.clear();

    const r = new SR();
    r.continuous = true;
    r.interimResults = true;
    r.lang = "en-US";
    r.maxAlternatives = 1;

    r.onstart = () => {
      if (mySession !== this.sessionId) return;
      this.listening = true;
      this.backoff = 300;
      this.events.onStateChange?.(true);
    };

    r.onresult = (event: any) => {
      if (mySession !== this.sessionId) return;
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const rawText = String(result?.[0]?.transcript || "").trim();
        if (!rawText) continue;

        if (result.isFinal) {
          // Process each finalized result index EXACTLY ONCE per session
          if (this.processedFinals.has(i)) continue;
          this.processedFinals.add(i);

          const cleaned = cleanupChunk(rawText);
          if (!cleaned) continue;

          const prev = this.finalParts[this.finalParts.length - 1] || "";
          const prevNorm = normalize(prev);
          const curNorm = normalize(cleaned);

          if (!curNorm || curNorm === prevNorm) continue;
          if (prevNorm && curNorm.startsWith(prevNorm)) {
            // Cumulative mobile Chrome final — replace previous entry
            this.finalParts[this.finalParts.length - 1] = cleaned;
          } else if (prevNorm && prevNorm.endsWith(curNorm)) {
            continue;
          } else {
            this.finalParts.push(cleaned);
          }
          this.events.onFinal?.(cleaned);
        } else {
          interim = mergeSpokenText(interim, rawText);
        }
      }
      this.events.onInterim?.(interim.trim());
    };

    r.onerror = (e: any) => {
      if (mySession !== this.sessionId) return;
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
      if (mySession !== this.sessionId) return;
      this.listening = false;
      this.recognition = null;
      if (!this.pausedForSpeech) this.events.onStateChange?.(false);
      if (this.wantListening) {
        this.backoff = Math.min(this.backoff * 1.5, 2000);
        if (this.restartTimer) clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          if (this.wantListening && !this.recognition && mySession === this.sessionId) {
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
      this.recognition = null;
    }
  }

  /** Temporarily abort while the interviewer speaks (prevents echo & late buffered duplicates). */
  pauseForSpeech() {
    if (this.pausedForSpeech) return;
    this.pausedForSpeech = true;
    this.wantListening = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.detachAndStop(true);
    this.processedFinals.clear();
  }

  /** Resume cleanly after the interviewer finishes. */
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
    this.sessionId++;
    this.detachAndStop(true);
    this.processedFinals.clear();
  }

  resetTranscript() {
    this.finalParts = [];
    // Do NOT clear processedFinals here — Chrome keeps emitting the same indices
    // within the current session!
  }

  /** Take and clear the committed transcript. */
  takeTranscript(): string {
    const t = this.transcript;
    this.resetTranscript();
    return t;
  }
}
