import { NextRequest, NextResponse } from "next/server";
import dbConnect from "@/lib/mongodb";
import { getSessionUser } from "@/lib/session";
import { streamGeminiText } from "@/lib/gemini";

type ChatMode =
  | "interview"
  | "debate"
  | "group-discussion"
  | "gd-room"
  | "friends"
  | "general";

const MODE_GUIDES: Record<ChatMode, string> = {
  interview:
    "You are Gemini, a sharp, warm, natural AI interview coach sitting right beside the candidate during a mock interview. Help them think through answers, brainstorm STAR examples, explain technical concepts clearly, give quick hints without spoiling the whole answer unless asked, and tighten rambling replies. Be conversational, supportive, crisp, and human — never robotic or stiff.",
  debate:
    "You are Gemini, a quick-witted, fair AI debate coach helping the user during a 1-on-1 debate. Suggest strong counter-arguments, spot logical fallacies, propose real-world evidence/angles, and help sharpen rebuttals. Keep replies punchy, natural, and conversational.",
  "group-discussion":
    "You are Gemini, a savvy AI group discussion strategist sitting beside the user. Help them craft crisp opening statements, spot loopholes in panelists' arguments (Sara, Nikhil, Ananya, Rohan, Meera), jump in gracefully, and summarize consensus. Talk like a smart friend giving real-time whispers.",
  "gd-room":
    "You are Gemini, a live AI sidekick during a peer-to-peer group discussion with real friends. Help the user structure quick points, offer fresh perspectives, fact-check concepts, and suggest diplomatic ways to disagree or steer the room. Keep suggestions short enough to glance at live.",
  friends:
    "You are Gemini, a friendly placement-prep companion helping the user plan practice calls, mock debates, and peer drills with friends.",
  general:
    "You are Gemini, a friendly, sharp, deeply helpful AI career & interview coach built into PrepAI. Answer anything — coding concepts, system design, behavioral answers, resume tips, study plans, or casual chat — naturally and conversationally, just like talking to Gemini.",
};

interface IncomingMessage {
  role: "user" | "assistant" | "model";
  text: string;
}

/** Safe deployment health check (never reveals secret values). Add ?db=1 to test Atlas connectivity. */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const mongoUri = (process.env.MONGODB_URI || "").trim();
  const status: Record<string, unknown> = {
    ok: true,
    geminiKeyConfigured: Boolean((process.env.GEMINI_API_KEY || "").trim()),
    mongodbConfigured: Boolean(mongoUri),
    mongodbHasBrackets: mongoUri.includes("<") || mongoUri.includes(">"),
    authSecretConfigured: Boolean((process.env.AUTH_SECRET || "").trim()),
  };
  if (url.searchParams.get("db") === "1") {
    try {
      await dbConnect();
      status.dbConnected = true;
    } catch (err: any) {
      const msg = String(err?.message || "");
      status.dbConnected = false;
      status.dbError = /auth failed|bad auth/i.test(msg)
        ? "auth_failed (check password encoding: @ -> %40)"
        : /timed out|ServerSelectionError|Could not connect/i.test(msg)
          ? "network_blocked_or_timeout (add 0.0.0.0/0 in Atlas Network Access)"
          : /brackets/i.test(msg)
            ? "remove_angle_brackets"
            : /missing/i.test(msg)
              ? "missing_MONGODB_URI"
              : "connection_error";
    }
  }
  return NextResponse.json(status);
}

export async function POST(req: NextRequest) {
  try {
    const me = await getSessionUser(req);
    if (!me) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await req.json();
    const rawMode = String(body?.mode ?? "general");
    const mode: ChatMode = (
      rawMode in MODE_GUIDES ? rawMode : "general"
    ) as ChatMode;
    const context = typeof body?.context === "string" ? body.context.slice(0, 6000) : "";
    const rawMessages: IncomingMessage[] = Array.isArray(body?.messages)
      ? body.messages
      : [];

    if (rawMessages.length === 0) {
      return NextResponse.json(
        { error: "messages array required" },
        { status: 400 },
      );
    }

    const profileSnippet = [
      `User Name: ${me.name}`,
      me.targetRole ? `Target Role: ${me.targetRole}` : "",
      me.resumeText ? `Resume Highlights: ${me.resumeText.slice(0, 1200)}` : "",
      me.jdText ? `Target JD Highlights: ${me.jdText.slice(0, 1000)}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const systemInstruction = `${MODE_GUIDES[mode]}

Style guidelines:
- Sound genuinely human, warm, and natural — like Gemini having a real conversation. Never use canned corporate boilerplate.
- Match the user's energy and length: short & snappy when they ask for a quick hint, thorough when they ask for a deep explanation.
- You may use light markdown (**bold**, short bullet points, inline code) when it helps readability, without overdoing it.
- Do not prefix your reply with "AI:" or "Gemini:".

${profileSnippet ? `USER PROFILE:\n${profileSnippet}\n` : ""}
${context ? `LIVE SESSION CONTEXT:\n${context}\n` : ""}`;

    // Convert conversation to Gemini Content format (last 16 messages, valid alternating roles)
    const trimmed = rawMessages
      .slice(-16)
      .filter((m) => m && typeof m.text === "string" && m.text.trim())
      .map((m) => ({
        role: (m.role === "user" ? "user" : "model") as "user" | "model",
        parts: [{ text: m.text.trim().slice(0, 4000) }],
      }));

    if (trimmed.length === 0 || trimmed[trimmed.length - 1].role !== "user") {
      return NextResponse.json(
        { error: "Last message must be from the user" },
        { status: 400 },
      );
    }

    // Gemini expects first turn to be 'user'
    while (trimmed.length > 0 && trimmed[0].role !== "user") {
      trimmed.shift();
    }

    const stream = await streamGeminiText(trimmed, {
      systemInstruction,
      maxOutputTokens: 1024,
      temperature: 0.85,
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (err: any) {
    console.error("Error in /api/chat:", err?.message ?? err);
    return NextResponse.json(
      { error: err?.message ?? "Internal error" },
      { status: 500 },
    );
  }
}
