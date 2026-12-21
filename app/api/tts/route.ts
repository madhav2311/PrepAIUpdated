import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session";

// TTS proxy via Hugging Face Inference Providers (Kokoro-82M, the single
// TTS engine). The primary synthesis path runs fully in-browser via kokoro-js;
// this proxy is a server-side fallback. No local server needed.
//
// Setup (free):
//   1. Create a HF token at https://huggingface.co/settings/tokens
//   2. Add to .env.local (and in Vercel project settings):
//        HF_TOKEN=hf_xxx

export async function POST(req: NextRequest) {
  try {
    const me = await getSessionUser(req);
    if (!me) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { text } = await req.json();
    if (!text?.trim())
      return NextResponse.json({ error: "text required" }, { status: 400 });

    const clean = String(text).slice(0, 4000); // Kokoro handles long text fine

    const hfToken = process.env.HF_TOKEN;
    if (!hfToken) {
      return NextResponse.json(
        {
          error:
            "Expressive TTS not configured. Add HF_TOKEN (https://huggingface.co/settings/tokens) to .env.local or Vercel env.",
        },
        { status: 501 },
      );
    }

    // Kokoro voice is fixed server-side (af_heart — warm professional voice).
    // The HF hf-inference endpoint only accepts { inputs }.
    const upstream = await fetch(
      "https://router.huggingface.co/hf-inference/models/hexgrad/Kokoro-82M",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${hfToken}`,
          "Content-Type": "application/json",
          Accept: "audio/wav",
        },
        body: JSON.stringify({ inputs: clean }),
      },
    );

    if (!upstream.ok) {
      const detail = await upstream.text();
      return NextResponse.json(
        {
          error: `Hugging Face TTS error ${upstream.status}: ${detail.slice(0, 300)}`,
        },
        { status: 502 },
      );
    }

    const contentType = upstream.headers.get("content-type") ?? "audio/mpeg";
    if (!contentType.includes("audio")) {
      const detail = await upstream.text();
      return NextResponse.json(
        { error: `HF returned non-audio: ${detail.slice(0, 300)}` },
        { status: 502 },
      );
    }

    const audio = await upstream.arrayBuffer();
    return new NextResponse(audio, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
      },
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: e.message ?? "Internal error" },
      { status: 500 },
    );
  }
}
