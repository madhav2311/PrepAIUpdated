import { GoogleGenAI } from "@google/genai";

// Ordered by real measured speed & reliability for Vercel serverless (<10s limit).
// Live benchmark against configured key:
//   - gemini-flash-lite-latest: ~690ms
//   - gemini-3.5-flash-lite: ~6.5s (sometimes faster, great fallback)
//   - gemini-4-hydrogen: intermittent 503 during spikes
export const FAST_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
];

export const SMART_MODELS = [
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
];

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

/** Generate plain text from Gemini with fast automatic model fallback and timeout protection. */
export async function generateGeminiText(
  contents: string | Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
  opts: GenerateOptions = {},
): Promise<{ text: string; model: string }> {
  const ai = getGeminiClient();
  const models = opts.models ?? FAST_MODELS;
  const timeoutMs = opts.timeoutMs ?? 8000;
  let lastError: unknown = null;

  for (const model of models) {
    try {
      const config: Record<string, unknown> = {
        maxOutputTokens: opts.maxOutputTokens ?? 700,
      };
      if (opts.systemInstruction) config.systemInstruction = opts.systemInstruction;
      if (typeof opts.temperature === "number") config.temperature = opts.temperature;

      const res = await withTimeout(
        ai.models.generateContent({ model, contents, config }),
        timeoutMs,
        model,
      );
      const text = (res.text ?? "").trim();
      if (text) return { text, model };
    } catch (err) {
      lastError = err;
      const msg = String((err as any)?.message ?? err);
      console.warn(`[gemini] ${model} failed:`, msg.slice(0, 180));
    }
  }

  throw lastError instanceof Error ? lastError : new Error("All Gemini models failed");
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
    console.warn("[gemini json] falling back:", String((err as any)?.message ?? err).slice(0, 180));
    return { data: null, model: null, raw: "" };
  }
}

/** Stream text chunks from Gemini with fallback across models if the stream fails before emitting text. */
export async function streamGeminiText(
  contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }>,
  opts: GenerateOptions = {},
): Promise<ReadableStream<Uint8Array>> {
  const ai = getGeminiClient();
  const models = opts.models ?? FAST_MODELS;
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
        opts.timeoutMs ?? 8000,
        model,
      );

      const iterator = streamIter[Symbol.asyncIterator]();
      const first = await withTimeout(iterator.next(), opts.timeoutMs ?? 8000, `${model} first chunk`);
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
      console.warn(`[gemini stream] ${model} failed:`, String((err as any)?.message ?? err).slice(0, 180));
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
