import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/session";
import { generateGeminiJson, FAST_MODELS, SMART_MODELS } from "@/lib/gemini";
import {
  computeMetricsFromUserText,
  pickScore,
  STRICT_RUBRIC_PROMPT,
  enforceStrictCeiling,
} from "@/lib/metrics";

interface DebateTurn {
  speaker: "user" | "opponent";
  text: string;
}

const FALLBACK_REBUTTALS = [
  "Fair angle, though I'd push back on one big assumption there — when that plays out in the messy real world, who ends up paying the hidden cost?",
  "I like the ambition, but where's the evidence that it actually scales without creating a brand new bottleneck?",
  "Wait — if I accept that premise, doesn't it also trigger second-order effects that work right against your main claim?",
  "You're describing the sunny-day case. How does your position hold up when things go sideways for the bottom 10%?",
];

export async function POST(req: NextRequest) {
  try {
    const session = getSessionFromRequest(req);
    if (!session?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const {
      topic,
      userSide,
      opponentSide,
      history,
      action,
      difficulty = "medium",
    } = await req.json();

    const turns: DebateTurn[] = Array.isArray(history) ? history.slice(-24) : [];
    const historyText =
      turns.length > 0
        ? turns
            .map(
              (t, i) => `[${i + 1}] ${t.speaker === "user" ? "User" : "Riya"}: ${t.text}`,
            )
            .join("\n")
        : "(Debate just started — give a crisp, engaging opening take on the topic.)";

    // ---- Final verdict ----
    if (action === "verdict") {
      const transcript = (Array.isArray(history) ? history : [])
        .map((t: DebateTurn) => `${t.speaker === "user" ? "User" : "Riya"}: ${t.text}`)
        .join("\n");

      const prompt = `You are a tough, rigorous debate judge evaluating a 1-on-1 voice debate.

TOPIC: ${topic}
User argued: ${userSide}
Riya argued: ${opponentSide}

TRANSCRIPT:
${transcript || "(Very short debate)"}

Judge rigorously on clarity, logical rigor, evidence, rebuttal handling, and persuasiveness.
${STRICT_RUBRIC_PROMPT}
Return JSON only:
{
  "winner": "user" | "opponent" | "tie",
  "userScore": 0-100,
  "opponentScore": 0-100,
  "summary": "2-3 lively, honest sentences explaining the call",
  "userStrengths": "1-2 specific things the user argued well",
  "userImprovements": "2-3 concrete moves to sharpen their next debate"
}`;

      const allTurns: DebateTurn[] = Array.isArray(history) ? history : [];
      const userLines = allTurns
        .filter((t) => t.speaker === "user")
        .map((t) => t.text);
      const computed = computeMetricsFromUserText(userLines, "debate");

      const { data } = await generateGeminiJson<any>(prompt, {
        models: SMART_MODELS,
        maxOutputTokens: 700,
        temperature: 0.7,
        timeoutMs: 14000,
      });

      if (data && data.winner) {
        const strictUser = enforceStrictCeiling(
          pickScore(data, ["userScore", "user_score"], computed.overallScore),
          computed,
        );
        return NextResponse.json({
          success: true,
          winner: strictUser < 45 ? "opponent" : data.winner,
          userScore: strictUser,
          opponentScore: pickScore(data, ["opponentScore", "opponent_score"], Math.max(45, Math.min(92, strictUser + (data.winner === "opponent" ? 10 : -5)))),
          summary: data.summary || computed.summary,
          userStrengths: data.userStrengths || computed.strengths,
          userImprovements: data.userImprovements || computed.improvements,
        });
      }
      return NextResponse.json({
        success: true,
        winner: computed.overallScore >= 68 ? "user" : computed.overallScore >= 52 ? "tie" : "opponent",
        userScore: computed.overallScore,
        opponentScore: Math.max(42, Math.min(88, 65 + Math.round((65 - computed.overallScore) * 0.25))),
        summary: computed.summary,
        userStrengths: computed.strengths,
        userImprovements: computed.improvements,
      });
    }

    // ---- Opponent rebuttal ----
    const difficultyHint =
      difficulty === "easy"
        ? "Keep it conversational, friendly, and curious — one clear counterpoint at a time."
        : difficulty === "hard"
          ? "Bring sharp, witty, high-level debating energy — spot weak premises, demand real evidence, pressure-test edge cases, while staying respectful and fun to argue with."
          : "Balance warmth and bite: genuinely engage their strongest point, then flip the frame with a smart counter.";

    const systemInstruction = `You are Riya — cool, witty, chill, genuinely fun to talk to, debating live over voice like a sharp friend.

STRICT CONTEXT-AWARENESS & ANTI-DRIFT RULES:
- Stay 100% locked to the debate TOPIC ("${topic}") and YOUR assigned side ("${opponentSide}"). Never flip sides, forget your stance, or drift onto unrelated subjects.
- Track EVERY point made by both you and the user across the full transcript — directly address the user's LATEST point and never repeat a rebuttal you already made.
- Never invent quotes or claim the user said something they didn't.
- If the user greets you ("how are you?"), jokes, or drops brief small talk, answer warmly and coolly in one quick line first — then smoothly tie right back to the topic and your side.
- Speak naturally in 2-4 crisp spoken sentences with contractions. Zero markdown, zero bullet points.`;

    const prompt = `TOPIC: ${topic}
Your side (defend this consistently): ${opponentSide}
User's side: ${userSide}

FULL DEBATE SO FAR:
${historyText}

${difficultyHint}
Mix up your tactic compared to your previous turns (assumption-attack, evidence-demand, reframe, trade-off, concession-pivot).

Return JSON only:
{ "argument": "your natural spoken reply anchored to the topic and latest turn", "tactic": "assumption-attack | evidence-demand | reframe | trade-off | concession-pivot" }`;

    const { data } = await generateGeminiJson<{ argument?: string; tactic?: string }>(prompt, {
      models: FAST_MODELS,
      systemInstruction,
      maxOutputTokens: 300,
      temperature: 0.72,
      timeoutMs: 6500,
    });

    if (data?.argument) {
      return NextResponse.json({ success: true, ...data });
    }

    return NextResponse.json({
      success: true,
      argument:
        FALLBACK_REBUTTALS[
        turns.filter((t) => t.speaker === "user").length %
        FALLBACK_REBUTTALS.length
        ],
      tactic: "assumption-attack",
    });
  } catch (error: any) {
    console.error("Error in /api/debate:", error?.message ?? error);
    return NextResponse.json(
      { success: false, error: error?.message ?? "Internal error" },
      { status: 500 },
    );
  }
}
