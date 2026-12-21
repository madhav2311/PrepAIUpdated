// Kokoro-82M TTS in a Web Worker — keeps ONNX synthesis off the main thread
// so the browser UI never freezes while generating speech.
import { KokoroTTS } from "https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm";

// If local model files exist under /kokoro/, serve from our own domain;
// otherwise let transformers.js load from Hugging Face CDN (e.g. on Vercel).
const LOCAL_PREFIX = "/kokoro/";
const HF_MODEL_RE =
  /^https?:\/\/huggingface\.co\/onnx-community\/Kokoro-82M-v1\.0-ONNX\/resolve\/[^/]+\/(.*)$/;
const origFetch = self.fetch;
let useLocal = false;

self.fetch = function (input, init) {
  if (useLocal) {
    const url = typeof input === "string" ? input : input.url;
    const m = HF_MODEL_RE.exec(url);
    if (m) {
      const localUrl = LOCAL_PREFIX + m[1];
      return origFetch(
        localUrl,
        typeof input === "string" ? init : { ...init, headers: init?.headers },
      );
    }
  }
  return origFetch(input, init);
};

let tts = null;
let loadingPromise = null;

async function detectLocalModel() {
  try {
    const res = await origFetch(`${LOCAL_PREFIX}config.json`, { method: "HEAD" });
    useLocal = res.ok;
  } catch {
    useLocal = false;
  }
}

function load() {
  if (!loadingPromise) {
    loadingPromise = detectLocalModel()
      .then(() =>
        KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
          dtype: "q8",
        }),
      )
      .then((m) => {
        tts = m;
        self.postMessage({ type: "ready" });
      })
      .catch((e) => {
        console.warn("Kokoro worker: model load failed", e);
        self.postMessage({ type: "error", message: String(e) });
      });
  }
  return loadingPromise;
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === "preload") {
    load();
    return;
  }
  if (msg.type === "generate") {
    await load();
    if (!tts) {
      self.postMessage({ type: "failed", id: msg.id });
      return;
    }
    try {
      const audio = await tts.generate(msg.text, {
        voice: msg.voice,
        speed: msg.speed,
      });
      const wav = audio.toWav();
      self.postMessage({ type: "result", id: msg.id, wav }, [wav]);
    } catch (e) {
      console.warn("Kokoro worker: generate failed", e);
      self.postMessage({ type: "failed", id: msg.id });
    }
  }
};
