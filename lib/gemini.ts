import { GoogleGenAI } from "@google/genai";

// Ordered by speed & reliability for live conversational turns.
// Verified against the configured key: gemini-3.5-flash-lite & gemini-flash-lite-latest respond fast;
// gemini-4-hydrogen is tried for deeper reasoning (e.g. final reports) with automatic fallback.
export const FAST_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
];

export const SMART_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3.1-flash-lite",
];

let cachedClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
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
  const timeoutMs = opts.timeoutMs ?? 12000;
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
      // Only log unexpected errors loudly; 429/503/timeout simply rotate to the next model
      if (!/(429|503|timed out|high demand|UNAVAILABLE)/i.test(msg)) {
        console.warn(`[gemini] ${model} failed:`, msg.slice(0, 160));
      }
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
  } catch {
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

  // Attempt to open a working stream before returning the Response so we can fall back cleanly.
  for (const model of models) {
    try {
      const config: Record<string, unknown> = {
        maxOutputTokens: opts.maxOutputTokens ?? 1024,
      };
      if (opts.systemInstruction) config.systemInstruction = opts.systemInstruction;
      if (typeof opts.temperature === "number") config.temperature = opts.temperature;

      const streamIter = await withTimeout(
        ai.models.generateContentStream({ model, contents, config }),
        opts.timeoutMs ?? 12000,
        model,
      );

      // Pull the first chunk to confirm the model actually serves (catches 503/429 lazily).
      const iterator = streamIter[Symbol.asyncIterator]();
      const first = await withTimeout(iterator.next(), opts.timeoutMs ?? 12000, `${model} first chunk`);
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
      const msg = String((err as any)?.message ?? err);
      if (!/(429|503|timed out|high demand|UNAVAILABLE)/i.test(msg)) {
        console.warn(`[gemini stream] ${model} failed:`, msg.slice(0, 160));
      }
    }
  }

  // Never throw a blank 500 — stream a helpful notice so the chat stays responsive.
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
