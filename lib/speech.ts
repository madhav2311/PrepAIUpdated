"use client";

// TTS engine: Kokoro-82M neural TTS running in-browser (kokoro-js / transformers.js),
// with automatic fallback to the browser's built-in speechSynthesis while the
// model loads or if it fails. The voice-hint lists below are only used for
// that fallback path.
const FEMALE_HINTS = [
  "female",
  "samantha",
  "victoria",
  "zira",
  "hazel",
  "karen",
  "moira",
  "tessa",
  "fiona",
  "susan",
  "aria",
  "jenny",
  "sonia",
  "libby",
  "michelle",
  "eva",
  "google uk english female",
];
const MALE_HINTS = [
  "male",
  "david",
  "mark",
  "alex",
  "daniel",
  "george",
  "rishi",
  "guy",
  "ryan",
  "eric",
  "brian",
  "james",
  "tom",
  "fred",
  "google uk english male",
];

let cachedVoices: SpeechSynthesisVoice[] = [];

// Warm the voice list as early as possible. Chrome populates getVoices()
// asynchronously — if we speak before it lands, the utterance can be dropped
// silently, which is the classic "TTS does nothing" bug.
if (typeof window !== "undefined" && "speechSynthesis" in window) {
  cachedVoices = window.speechSynthesis.getVoices();
  window.speechSynthesis.onvoiceschanged = () => {
    cachedVoices = window.speechSynthesis.getVoices();
  };
  // Audio warmup: Chrome won't emit sound until the page has had an
  // interaction *and* the speech engine is primed. A silent utterance at
  // load does both, so the first real question isn't swallowed.
  const warm = () => {
    try {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      window.speechSynthesis.speak(u);
    } catch {}
  };
  if (document.readyState === "complete") setTimeout(warm, 300);
  else window.addEventListener("load", () => setTimeout(warm, 300), { once: true });
}

/**
 * Call once from a user gesture (click/keypress) to unlock audio playback.
 * Chrome won't emit sound until the page has had user interaction; a silent
 * utterance counts.
 */
export function unlockSpeech() {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(" ");
  u.volume = 0;
  window.speechSynthesis.speak(u);
}

// ---------------- Kokoro-82M (in-browser neural TTS) ----------------

// Voice ids from the Kokoro-82M voice pack:
// af_* = American female, am_* = American male, bf_*/bm_* = British
const KOKORO_VOICE = {
  female: { american: "af_heart", british: "bf_emma" },
  male: { american: "am_michael", british: "bm_george" },
};

// Distinct voice per GD persona so panelists don't all sound alike
const KOKORO_PERSONA_VOICE: Record<string, string> = {
  Sara: "bf_emma",
  Nikhil: "am_michael",
  Ananya: "af_heart",
  Rohan: "am_michael",
  Meera: "af_bella",
  Moderator: "am_adam",
  Interviewer: "am_michael",
};

let kokoroWorker: Worker | null = null;
let kokoroFailed = false;
let kokoroModelReady = false;// Neural TTS is only used if a live speed probe has finished AND showed the
// machine can synthesize near-real-time. Until then (or if it's too slow),
// the instant browser voice is used for everything.
// ---------------- Local TTS server (best quality, tried first) ----------------
// If a local neural TTS server is running (e.g. remsky/Kokoro-FastAPI, which
// exposes the OpenAI-compatible POST /v1/audio/speech endpoint), we use it
// before the in-browser Kokoro worker — it's faster (GPU/CPU server) and needs
// no model download in the browser.

const TTS_SERVER_KEY = "tts_server_url";

export function getTtsServerUrl(): string {
  if (typeof window === "undefined") return "";
  const stored = localStorage.getItem(TTS_SERVER_KEY);
  if (stored !== null) return stored;
  if (process.env.NEXT_PUBLIC_TTS_SERVER_URL) {
    return process.env.NEXT_PUBLIC_TTS_SERVER_URL;
  }
  // Never probe localhost:5000 on a deployed HTTPS domain (causes mixed-content errors).
  return "";
}

/** Configure the local TTS server endpoint ("" disables it). */
export function setTtsServerUrl(url: string) {
  if (typeof window === "undefined") return;
  localStorage.setItem(TTS_SERVER_KEY, url);
  ttsServerFailed = false;
  ttsServerAvailable = false;
  if (url) probeTtsServer();
}

let ttsServerAvailable = false;
let ttsServerFailed = false;
let ttsServerProbeDone = false;
let ttsServerAbort: AbortController | null = null;

/** Probe the local server once; cheap GET on the OpenAI models endpoint.
 *  Retries for a while — the server's Python model load can take 20-70s,
 *  and it may have been started just before/after the page loaded. */
export async function probeTtsServer(): Promise<boolean> {
  const base = getTtsServerUrl();
  if (!base || typeof window === "undefined") {
    ttsServerProbeDone = true;
    return false;
  }
  const delays = [0, 4000, 10000, 18000, 30000];
  for (let i = 0; i < delays.length; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, delays[i] - delays[i - 1]));
    try {
      const res = await fetch(`${base}/v1/models`, {
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        ttsServerAvailable = true;
        ttsServerProbeDone = true;
        console.info(
          `Local TTS server detected at ${base} — using it for speech.`,
        );
        return true;
      }
    } catch {
      // connection refused / timeout — retry on the next pass
    }
  }
  ttsServerAvailable = false;
  ttsServerProbeDone = true;
  return false;
}

/** Synthesize one chunk on the local server; returns raw WAV bytes. */
async function ttsServerGenerate(
  text: string,
  voice: string,
  speed: number,
): Promise<ArrayBuffer> {
  const base = getTtsServerUrl();
  ttsServerAbort = new AbortController();
  const res = await fetch(`${base}/v1/audio/speech`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "kokoro",
      input: text,
      voice,
      speed,
      response_format: "wav",
    }),
    signal: ttsServerAbort.signal,
  });
  if (!res.ok) throw new Error(`TTS server ${res.status}`);
  return res.arrayBuffer();
}

function serverVoiceFor(persona?: string, gender?: string): string {
  if (persona && KOKORO_PERSONA_VOICE[persona]) return KOKORO_PERSONA_VOICE[persona];
  if (gender === "male") return KOKORO_VOICE.male.american;
  return KOKORO_VOICE.female.american;
}

/** Sequentially generate + play chunks on the local server (mirrors playNext). */
function speakViaServer(token: number, queue: QueueItem[], firstItem?: QueueItem) {
  const item = queue.shift();
  if (!item || token !== playbackToken) {
    if (token === playbackToken) {
      const cb = endCallback;
      endCallback = null;
      cb?.();
    }
    return;
  }
  ttsServerGenerate(item.text, item.voice, item.speed)
    .then((wav) => {
      if (token !== playbackToken) return;
      const blob = new Blob([wav], { type: "audio/wav" });
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      currentAudio = a;
      const done = () => {
        URL.revokeObjectURL(url);
        if (currentAudio === a) currentAudio = null;
        if (token === playbackToken) speakViaServer(token, queue, firstItem);
      };
      a.onended = done;
      a.onerror = done;
      if (item === firstItem) {
        a.addEventListener(
          "playing",
          () => {
            if (token === playbackToken) startCallback?.();
          },
          { once: true },
        );
      }
      a.play().catch(done);
    })
    .catch(() => {
      // Server failed mid-stream: mark unavailable and finish (browser voice
      // will be used from the next utterance onward). A 503/timeout right
      // after server startup can be transient — re-probe in the background.
      if (!ttsServerAbort || ttsServerAbort.signal.aborted) {
        // aborted deliberately (stopSpeaking) — not a server failure
        if (token === playbackToken) {
          const cb = endCallback;
          endCallback = null;
          cb?.();
        }
        return;
      }
      ttsServerAvailable = false;
      ttsServerProbeDone = false; // allow future re-probe (e.g. after restart)
      probeTtsServer();
      if (token === playbackToken) {
        const cb = endCallback;
        endCallback = null;
        cb?.();
      }
    });
}

let kokoroTooSlow = false;
let kokoroProbeDone = false;
const KOKORO_SPEED_PROBE_MS = 1500; // must be ~real-time or the voice can't keep up in conversation
// status subscribers (for UI "loading voice…" indicators)
type TtsStatus = "unavailable" | "loading" | "ready" | "failed";
let ttsStatus: TtsStatus = "unavailable";
const ttsStatusSubs = new Set<(s: TtsStatus) => void>();
function setTtsStatus(s: TtsStatus) {
  ttsStatus = s;
  ttsStatusSubs.forEach((cb) => {
    try {
      cb(s);
    } catch {}
  });
}

/** Current TTS engine status: unavailable | loading | ready | failed. */
export function getTtsStatus(): TtsStatus {
  return ttsStatus;
}

/** Subscribe to engine-status changes. Returns an unsubscribe function. */
export function onTtsStatusChange(cb: (s: TtsStatus) => void): () => void {
  ttsStatusSubs.add(cb);
  cb(ttsStatus);
  return () => ttsStatusSubs.delete(cb);
}
// pending generate() calls keyed by request id
const kokoroPending = new Map<
  number,
  { resolve: (wav: ArrayBuffer) => void; reject: () => void }
>();
let kokoroReqId = 0;

function probeSpeed(w: Worker) {
  const id = ++kokoroReqId;
  const started = Date.now();
  const p = new Promise<ArrayBuffer>((resolve, reject) =>
    kokoroPending.set(id, { resolve, reject }),
  );
  w.postMessage({
    type: "generate",
    id,
    text: "Hello. This is a quick speed check.",
    voice: "af_heart",
    speed: 1.1,
  });
  p.then(() => {
    const elapsed = Date.now() - started;
    kokoroProbeDone = true;
    if (elapsed > KOKORO_SPEED_PROBE_MS) {
      console.warn(
        `Kokoro TTS too slow on this machine (${elapsed}ms for a short sentence) — staying on browser TTS.`,
      );
      kokoroTooSlow = true;
      setTtsStatus("failed");
      kokoroWorker?.terminate();
      kokoroWorker = null;
    }
  }).catch(() => {
    kokoroProbeDone = true;
    kokoroTooSlow = true; /* handled via regular error flow */
  });
}

/** Lazily create the worker and start loading the model in the background. */
function getWorker(): Worker | null {
  if (typeof window === "undefined") return null;
  if (kokoroWorker || kokoroFailed) return kokoroWorker;
  try {
    const w = new Worker("/kokoro-worker.js", { type: "module" });
    setTtsStatus("loading");
    w.onmessage = (ev) => {
      const msg = ev.data;
      if (msg.type === "ready") {
        kokoroModelReady = true;
        setTtsStatus("ready");
        // Probe real synthesis speed once, right after the model loads. If the
        // machine can't turn a short sentence into audio quickly, neural TTS
        // would mean a long silent gap every turn — so we stay on the instant
        // browser voice instead.
        probeSpeed(w);
        return;
      }
      if (msg.type === "error") {
        kokoroFailed = true;
        setTtsStatus("failed");
        return;
      }
      const pending = kokoroPending.get(msg.id);
      if (!pending) return;
      kokoroPending.delete(msg.id);
      if (msg.type === "result") pending.resolve(msg.wav as ArrayBuffer);
      else pending.reject();
    };
    w.onerror = () => {
      // Worker failed entirely (e.g. module workers unsupported)
      kokoroFailed = true;
      setTtsStatus("failed");
      kokoroPending.forEach((p) => p.reject());
      kokoroPending.clear();
    };
    w.postMessage({ type: "preload" });
    kokoroWorker = w;
  } catch (e) {
    console.warn(
      "Kokoro TTS worker unavailable — falling back to browser voices.",
      e,
    );
    kokoroFailed = true;
    setTtsStatus("failed");
  }
  return kokoroWorker;
}

/** Kick off model download + local-server probe in the background. */
export async function preloadKokoro(): Promise<boolean> {
  probeTtsServer();
  return !!getWorker();
}

/** Is Kokoro ready to synthesize right now? */
export function kokoroReady() {
  return !!kokoroWorker && !kokoroFailed && !kokoroTooSlow && kokoroProbeDone;
}

// Split long text into speakable chunks (Kokoro has a ~510 phoneme ceiling)
function chunkText(text: string, maxLen = 280): string[] {
  const sentences = text.match(/[^.!?]+[.!?]*\s*/g) || [text];
  const chunks: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if ((cur + s).length > maxLen && cur) {
      chunks.push(cur.trim());
      cur = s;
    } else {
      cur += s;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks.filter(Boolean);
}

// ---------------- Playback queue ----------------

type QueueItem = { text: string; voice: string; speed: number };
let audioQueue: QueueItem[] = [];
let currentAudio: HTMLAudioElement | null = null;
let playbackToken = 0; // bumps on stopSpeaking to invalidate in-flight work
let endCallback: (() => void) | null = null;
let startCallback: (() => void) | null = null;

// ---------------- Engine selection ----------------
// Single engine: Kokoro-82M (in-browser via kokoro-js), served by HF for the
// /api/tts proxy. If the in-browser model isn't loaded (or fails), we fall
// back to the browser's built-in speechSynthesis voice.
// (The old ChatTTS/Bark local-server engines were removed — those models are
// not hosted on HF Inference Providers and Kokoro is both faster and simpler.)

// All valid Kokoro voice ids (for validating the kokoroVoice override) — used
// by both the in-browser worker path and the local TTS server path.
const KOKORO_VOICE_IDS = new Set<string>([
  ...Object.values(KOKORO_VOICE.female),
  ...Object.values(KOKORO_VOICE.male),
  ...Object.values(KOKORO_PERSONA_VOICE),
]);

function resolveKokoroVoice(
  persona?: string,
  gender?: string,
): { voice: string; speed: number } | null {
  if (!kokoroWorker) return null;
  if (persona && KOKORO_PERSONA_VOICE[persona]) {
    return { voice: KOKORO_PERSONA_VOICE[persona], speed: 1.1 };
  }
  if (gender === "male")
    return { voice: KOKORO_VOICE.male.american, speed: 1.1 };
  if (gender === "female")
    return { voice: KOKORO_VOICE.female.american, speed: 1.1 };
  return { voice: KOKORO_VOICE.female.american, speed: 1.1 };
}

function fallbackSpeak(text: string, gender?: string, rate?: number) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

  // Clean text so the voice doesn't literally read symbols, links and markup
  const cleaned = cleanForSpeech(text);
  if (!cleaned) return;

  const synth = window.speechSynthesis;
  const voice = pickVoice(gender);
  const baseRate = rate ?? 1.15;

  // Speak sentence-by-sentence as a chain (each utterance's onend schedules the
  // next). Chaining instead of queueing everything up does two things:
  //  1. lets us insert a small natural pause between sentences (less robotic)
  //  2. avoids Chrome's known bug of dropping utterances queued right after
  //     cancel() — the first speak() is deferred below
  const sentences = chunkText(cleaned, 200);
  const token = playbackToken;
  let ended = false;
  const finish = () => {
    if (ended || token !== playbackToken) return;
    ended = true;
    clearInterval(keepAlive);
    clearTimeout(safety);
    synth.cancel();
    const cb = endCallback;
    endCallback = null;
    cb?.();
  };

  // Chrome kills long speechSynthesis sessions after ~15s of queueing.
  // A resume() heartbeat keeps the queue alive; cleared when we finish.
  const keepAlive = setInterval(() => {
    if (synth.speaking && !synth.paused) synth.resume();
  }, 4000);

  let idx = 0;
  const speakNext = () => {
    if (ended || token !== playbackToken) return;
    if (idx >= sentences.length) {
      finish();
      return;
    }
    const sentence = sentences[idx++];
    const u = new SpeechSynthesisUtterance(sentence);
    if (voice) u.voice = voice;
    // Subtle speed drift: alternate sentences breathe in/out slightly
    u.rate = Math.min(1.5, Math.max(0.7, baseRate + ((idx % 3) - 1) * 0.05));
    // Tiny pitch contour instead of a flat monotone
    u.pitch = voice
      ? 1.0 + ((idx % 5) - 2) * 0.03
      : gender === "male"
        ? 0.8
        : 1.15;
    if (idx === 1 && startCallback) {
      u.onstart = startCallback;
      startCallback = null;
    }
    u.onend = () => {
      if (ended || token !== playbackToken) return;
      if (idx < sentences.length) setTimeout(speakNext, 110); // breath between sentences
      else finish();
    };
    u.onerror = () => {
      // some engines fire error instead of end — keep the chain moving
      if (ended || token !== playbackToken) return;
      if (idx < sentences.length) setTimeout(speakNext, 110);
      else finish();
    };
    synth.speak(u);
  };

  // Defer the first speak() so the cancel() from stopSpeaking()/above has
  // fully settled. Chrome silently drops an utterance spoken in the same
  // task as a cancel — the classic "TTS does nothing" bug.
  setTimeout(speakNext, 50);

  // Safety net: if the engine silently drops the queue (known Chrome bug
  // when voices load late), fire onEnd anyway so the mic resumes.
  const words = cleaned.split(/\s+/).length;
  const estimate = (words / (baseRate * 2.6)) * 1000 + 4000; // ~2.6 wps at rate 1
  const safety = setTimeout(finish, estimate);
}

/** Remove markdown, links and abbreviations the TTS engine would read literally. */
function cleanForSpeech(text: string): string {
  return text
    .replace(/\[(.+?)\]\((.+?)\)/g, "$1") // [text](url) → text
    .replace(/https?:\/\/\S+/g, "this link")
    .replace(/\[(?:pause|sighs|laugh|laughs|clears throat|gasp|whispers)\]/gi, " ")
    .replace(/[*_`#>~|]/g, " ")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\be\.g\.,?/gi, "for example,")
    .replace(/\bi\.e\.,?/gi, "that is,")
    .replace(/\betc\.?\b/gi, "etcetera")
    .replace(/\s+/g, " ")
    .trim();
}

function playNext(token: number, firstItem?: QueueItem) {
  if (token !== playbackToken) return; // stopped meanwhile
  const item = audioQueue.shift();
  if (!item) {
    const cb = endCallback;
    endCallback = null;
    cb?.();
    return;
  }
  const id = ++kokoroReqId;
  const p = new Promise<ArrayBuffer>((resolve, reject) =>
    kokoroPending.set(id, { resolve, reject }),
  );
  kokoroWorker!.postMessage({
    type: "generate",
    id,
    text: item.text,
    voice: item.voice,
    speed: item.speed,
  });
  p.then((wav) => {
    if (token !== playbackToken) return;
    const blob = new Blob([wav], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const a = new Audio(url);
    currentAudio = a;
    const done = () => {
      URL.revokeObjectURL(url);
      if (currentAudio === a) currentAudio = null;
      if (token === playbackToken) playNext(token, firstItem);
    };
    a.onended = done;
    a.onerror = done;
    // Fire onStart on the first chunk's actual playback start
    if (item === firstItem) {
      a.addEventListener(
        "playing",
        () => {
          if (token === playbackToken) startCallback?.();
        },
        { once: true },
      );
    }
    a.play().catch(() => {
      // Autoplay block or decode failure — skip to the next chunk
      done();
    });
  }).catch(() => {
    // One chunk failed: drop it and continue
    if (token === playbackToken) playNext(token, firstItem);
  });
}

export function loadVoices(cb?: () => void) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  cachedVoices = window.speechSynthesis.getVoices();
  if (cb) cb();
  // Voices load async in Chrome — listen for them
  window.speechSynthesis.onvoiceschanged = () => {
    cachedVoices = window.speechSynthesis.getVoices();
    if (cb) cb();
  };
}

function pickVoice(gender?: string): SpeechSynthesisVoice | null {
  if (!cachedVoices.length) cachedVoices = window.speechSynthesis.getVoices();
  if (!cachedVoices.length) return null;

  // Prefer English voices
  const english = cachedVoices.filter((v) =>
    v.lang.toLowerCase().startsWith("en"),
  );
  const pool = english.length ? english : cachedVoices;

  // Prefer neural/natural voices when present (Edge/Chrome online voices) —
  // they sound dramatically less robotic than the classic SAPI voices.
  const natural = pool.filter((v) => /natural|neural|online/i.test(v.name));
  const ranked = natural.length ? [...natural, ...pool] : pool;

  const hints =
    gender === "female" ? FEMALE_HINTS : gender === "male" ? MALE_HINTS : [];
  if (hints.length) {
    for (const group of [ranked, pool]) {
      const match = group.find((v) =>
        hints.some((h) => v.name.toLowerCase().includes(h)),
      );
      if (match) return match;
    }
    return null;
  }
  return ranked[0] ?? null;
}

export function speak(
  text: string,
  opts: {
    gender?: string;
    rate?: number;
    onStart?: () => void;
    onEnd?: () => void;
    /** Exact Kokoro voice override (e.g. "af_heart") */
    kokoroVoice?: string;
  } = {},
) {
  if (typeof window === "undefined" || !text?.trim()) {
    return;
  }

  startCallback = opts.onStart ?? null;
  endCallback = opts.onEnd ?? null;

  // 1) Local TTS server (Kokoro-FastAPI etc.) — best quality, instant start.
  if (!ttsServerFailed && ttsServerProbeDone && ttsServerAvailable) {
    const raw = opts.kokoroVoice;
    const svId = raw && KOKORO_VOICE_IDS.has(raw) ? raw : undefined;
    const persona = raw && !KOKORO_VOICE_IDS.has(raw) ? raw : undefined;
    stopSpeaking();
    startCallback = opts.onStart ?? null;
    endCallback = opts.onEnd ?? null;
    const token = playbackToken;
    const queue = chunkText(text).map((t) => ({
      text: t,
      voice: svId ?? serverVoiceFor(persona, opts.gender),
      speed: opts.rate ?? 1.1,
    }));
    speakViaServer(token, queue, queue[0]);
    return;
  }

  // Browser fallback if neither the local server nor the in-browser Kokoro
  // worker is available
  if (!kokoroWorker || kokoroFailed) {
    stopSpeaking();
    startCallback = opts.onStart ?? null;
    endCallback = opts.onEnd ?? null;
    fallbackSpeak(text, opts.gender, opts.rate);
    return;
  }

  // Model still downloading? Speak immediately with the browser's built-in
  // speechSynthesis so there's never a silent gap. The Kokoro neural voice
  // takes over automatically from the next utterance once it's ready — we
  // don't interrupt the browser voice mid-sentence to swap engines.
  if (!kokoroModelReady || kokoroTooSlow || !kokoroProbeDone) {
    stopSpeaking();
    startCallback = opts.onStart ?? null;
    endCallback = opts.onEnd ?? null;
    fallbackSpeak(text, opts.gender, opts.rate);
    return;
  }

  const raw = opts.kokoroVoice;
  // kokoroVoice may be either a real Kokoro voice id ("bf_emma") or a persona
  // name ("Sara") — map persona names through KOKORO_PERSONA_VOICE so the raw
  // name never reaches kokoro.generate() (which would throw and mute the chunk).
  const voiceId = raw && KOKORO_VOICE_IDS.has(raw) ? raw : undefined;
  const persona = raw && !KOKORO_VOICE_IDS.has(raw) ? raw : undefined;

  const resolved = resolveKokoroVoice(persona, opts.gender) ?? {
    voice: KOKORO_VOICE.female.american,
    speed: 1.1,
  };

  // Cancel anything currently playing (matches old cancel-on-speak behavior).
  // stopSpeaking() nulls the callbacks, so re-attach them afterwards.
  stopSpeaking();
  startCallback = opts.onStart ?? null;
  endCallback = opts.onEnd ?? null;
  const token = playbackToken;
  audioQueue = chunkText(text).map((t) => ({
    text: t,
    voice: voiceId ?? resolved.voice,
    speed: opts.rate ?? resolved.speed,
  }));
  const firstItem = audioQueue[0];
  playNext(token, firstItem);
}

export function stopSpeaking() {
  playbackToken++; // invalidates queued/in-flight Kokoro chunks
  audioQueue = [];
  endCallback = null;
  kokoroPending.forEach((p) => p.reject());
  kokoroPending.clear();
  if (ttsServerAbort) {
    try {
      ttsServerAbort.abort();
    } catch {}
    ttsServerAbort = null;
  }
  if (currentAudio) {
    try {
      currentAudio.pause();
    } catch {}
    currentAudio = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}
