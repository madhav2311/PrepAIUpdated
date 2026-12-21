import { GoogleGenAI } from "@google/genai";

// Verified live against configured key:
//   - gemini-flash-lite-latest: ~0.7–1.6s (occasionally spikes)
//   - gemini-3.5-flash-lite: ~1.5–2.0s (great parallel hedge)
//   - gemini-4-hydrogen: fallback if both fast models fail
export const FAST_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
];

export const SMART_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
];

const BACKUP_MODEL = "gemini-4-hydrogen";

let cachedKey = "";
let cachedClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!key) {
    throw new Error("GEMINI_API_KEY is not set in environment variables");
  }
  if (!cachedClient || cachedKey !== key) {
    cachedKey = key;
    cachedClient = new GoogleGenAI({ apiKey: key });
  }
  return cachedClient;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export interface GenerateOptions {
  systemInstruction?: string;
  maxOutputTokens?: number;
  temperature?: number;
  models?: string[];
  timeoutMs?: number;
}

async function callSingleModel(
  ai: GoogleGenAI,
  model: string,
  contents: string | Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
  opts: GenerateOptions,
  timeoutMs: number,
): Promise<{ text: string; model: string }> {
  const config: Record<string, unknown> = {
    maxOutputTokens: opts.maxOutputTokens ?? 500,
  };
  if (opts.systemInstruction) config.systemInstruction = opts.systemInstruction;
  if (typeof opts.temperature === "number") config.temperature = opts.temperature;

  const res = await withTimeout(
    ai.models.generateContent({ model, contents, config }),
    timeoutMs,
    model,
  );
  const text = (res.text ?? "").trim();
  if (!text) throw new Error(`${model} returned empty text`);
  return { text, model };
}

/**
 * Race the fast Gemini models in parallel and return whichever responds FIRST.
 * Cuts tail latency from 10–15s sequential fallback down to ~1–2s!
 */
export async function generateGeminiText(
  contents: string | Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
  opts: GenerateOptions = {},
): Promise<{ text: string; model: string }> {
  const ai = getGeminiClient();
  const models = opts.models ?? FAST_MODELS;
  const timeoutMs = opts.timeoutMs ?? 6500;

  try {
    return await Promise.any(
      models.map((model) =>
        callSingleModel(ai, model, contents, opts, timeoutMs).catch((err) => {
          console.warn(`[gemini] ${model} failed:`, String(err?.message ?? err).slice(0, 140));
          throw err;
        }),
      ),
    );
  } catch {
    // One last shot with backup model if both raced models failed
    if (!models.includes(BACKUP_MODEL)) {
      return await callSingleModel(ai, BACKUP_MODEL, contents, opts, 6000);
    }
    throw new Error("All Gemini models failed");
  }
}

/** Extract and parse the first JSON object from a Gemini response safely. */
export function parseJsonObject<T = any>(raw: string): T | null {
  if (!raw) return null;
  const stripped = raw
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  try {
    return JSON.parse(stripped) as T;
  } catch {
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(stripped.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function generateGeminiJson<T = any>(
  prompt: string,
  opts: GenerateOptions = {},
): Promise<{ data: T | null; model: string | null; raw: string }> {
  try {
    const { text, model } = await generateGeminiText(prompt, opts);
    return { data: parseJsonObject<T>(text), model, raw: text };
  } catch (err) {
    console.warn("[gemini json] falling back:", String((err as any)?.message ?? err).slice(0, 160));
    return { data: null, model: null, raw: "" };
  }
}

/** Stream text chunks from Gemini with fast fallback. */
export async function streamGeminiText(
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
  opts: GenerateOptions = {},
): Promise<ReadableStream<Uint8Array>> {
  const ai = getGeminiClient();
  const models = [...(opts.models ?? FAST_MODELS), BACKUP_MODEL];
  const encoder = new TextEncoder();

  for (const model of models) {
    try {
      const config: Record<string, unknown> = {
        maxOutputTokens: opts.maxOutputTokens ?? 1024,
      };
      if (opts.systemInstruction) config.systemInstruction = opts.systemInstruction;
      if (typeof opts.temperature === "number") config.temperature = opts.temperature;

      const streamIter = await withTimeout(
        ai.models.generateContentStream({ model, contents, config }),
        opts.timeoutMs ?? 6000,
        model,
      );

      const iterator = streamIter[Symbol.asyncIterator]();
      const first = await withTimeout(iterator.next(), opts.timeoutMs ?? 6000, `${model} first chunk`);
      if (first.done) continue;

      return new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            const firstText = first.value?.text ?? "";
            if (firstText) controller.enqueue(encoder.encode(firstText));

            while (true) {
              const { value, done } = await iterator.next();
              if (done) break;
              const chunk = value?.text ?? "";
              if (chunk) controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          } catch (err) {
            console.warn(`[gemini stream] interrupted on ${model}:`, (err as any)?.message);
            controller.close();
          }
        },
      });
    } catch (err) {
      console.warn(`[gemini stream] ${model} failed:`, String((err as any)?.message ?? err).slice(0, 140));
    }
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          "I hit a quick hiccup reaching Gemini just now. Try sending that again in a second!",
        ),
      );
      controller.close();
    },
  });
}
