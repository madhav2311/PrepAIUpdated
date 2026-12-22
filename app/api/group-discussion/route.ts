import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/session";
import { generateGeminiJson, FAST_MODELS } from "@/lib/gemini";
import {
  computeMetricsFromUserText,
  pickScore,
  STRICT_RUBRIC_PROMPT,
  enforceStrictCeiling,
} from "@/lib/metrics";

const PERSONAS: Record<string, { gender: string; brief: string }> = {
  Sara: {
    gender: "female",
    brief:
      "Sara (female) — witty Devil's Advocate. Skeptical, curious, spots hidden assumptions and pokes holes politely with real-world examples.",
  },
  Nikhil: {
    gender: "male",
    brief:
      "Nikhil (male) — relaxed Data Analyst. Brings numbers, feasibility checks, benchmarks, and edge cases naturally without sounding like a spreadsheet.",
  },
  Ananya: {
    gender: "female",
    brief:
      "Ananya (female) — warm Consensus Builder. Connects dots between speakers, keeps the human/UX side visible, and moves the room forward.",
  },
  Rohan: {
    gender: "male",
    brief:
      "Rohan (male) — sharp Pragmatist. Cares about execution, timelines, cost, and what actually ships in reality.",
  },
  Meera: {
    gender: "female",
    brief:
      "Meera (female) — thoughtful Storyteller & Customer Advocate. Grounds abstract claims in real human impact and ethics.",
  },
};

const PERSONA_ORDER = ["Sara", "Nikhil", "Ananya", "Rohan", "Meera"];
const MIN_PARTICIPANTS = 2;
const MAX_PARTICIPANTS = 6;
const STRENGTH_CYCLE: string[] = ["moderate", "strong", "weak"];

interface Turn {
  speaker: string;
  statement: string;
  argumentStrength?: string;
}

interface OrchestratorResponse {
  activeSpeaker: string;
  speakerGender: string;
  argumentStrength: string;
  statement: string;
  userTurnAllowed: boolean;
  coachingTip: string;
}

function fallback(
  history: Turn[],
  nextSpeaker: string,
  interrupt: boolean,
): OrchestratorResponse {
  const idx = STRENGTH_CYCLE.indexOf(
    (history[history.length - 1] as any)?.argumentStrength ?? "moderate",
  );
  const strength = interrupt
    ? "strong"
    : STRENGTH_CYCLE[(idx + 1) % STRENGTH_CYCLE.length];

  const naturalFallback: Record<string, string> = {
    Moderator:
      "Alright everyone, great topic on the table — let's jump right in! Who wants to kick us off?",
    Sara: "Hold on, I'm not completely sold yet — that sounds neat in theory, but what happens the moment real users push against it?",
    Nikhil:
      "Interesting take. I'd love to see what metric actually proves that works before we bet the farm on it.",
    Ananya:
      "I think you're both circling the same truth from different angles — maybe we can blend the bold idea with a safer rollout.",
    Rohan:
      "Makes sense on paper, though my first question is always: how fast can we actually ship a v1 of this?",
    Meera:
      "I keep thinking about the person on the receiving end of this decision — how does it feel for them day to day?",
  };

  return {
    activeSpeaker: nextSpeaker,
    speakerGender:
      nextSpeaker === "Moderator"
        ? "neutral"
        : (PERSONAS[nextSpeaker]?.gender ?? "neutral"),
    argumentStrength: nextSpeaker === "Moderator" ? "intro" : strength,
    statement: naturalFallback[nextSpeaker] ?? "Jump in whenever you're ready!",
    userTurnAllowed: true,
    coachingTip: "Jump in on a specific phrase the last speaker used — it shows active listening.",
  };
}

export async function POST(req: NextRequest) {
  try {
    const me = await getSessionUser(req);
    if (!me) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userName = me.name || "Candidate";

    const {
      action,
      jdContext,
      resumeContext,
      topic,
      history,
      interrupted,
      forceNextSpeaker,
      participantCount: rawCount,
    } = await req.json();

    const safeHistory: Turn[] = Array.isArray(history) ? history : [];

    // ---- End-of-call AI evaluation report ----
    if (action === "report") {
      const transcript = safeHistory
        .map((t) => `${t.speaker}: ${t.statement}`)
        .join("\n");

      const reportPrompt = `You are a supportive, sharp communication coach evaluating a live Group Discussion session.
Topic: ${topic || "Group Discussion"}
Candidate: ${userName}

TRANSCRIPT:
${transcript || "(No transcript recorded)"}

Score the candidate rigorously on participation, clarity, structure, listening, and argument strength.
${STRICT_RUBRIC_PROMPT}
Speak directly to them ("you") — be candid and honest. Return JSON only (no markdown fences):
{
  "overallScore": 0-100,
  "technicalScore": 0-100,
  "communicationScore": 0-100,
  "confidenceScore": 0-100,
  "summary": "2-3 natural sentences summarizing how they performed in the group discussion",
  "strengths": "2 specific things they did well",
  "improvements": "2-3 practical tips for their next GD"
}`;

      const userLines = safeHistory
        .filter((t) => t.speaker === "You" || t.speaker === "User")
        .map((t) => t.statement);
      const computed = computeMetricsFromUserText(userLines, "group-discussion");

      const { data: aiReport } = await generateGeminiJson<any>(reportPrompt, {
        models: FAST_MODELS,
        maxOutputTokens: 700,
        temperature: 0.7,
        timeoutMs: 12000,
      });

      const report = aiReport
        ? {
          overallScore: enforceStrictCeiling(pickScore(aiReport, ["overallScore", "overall_score"], computed.overallScore), computed),
          technicalScore: enforceStrictCeiling(pickScore(aiReport, ["technicalScore", "technical_score"], computed.technicalScore), computed),
          communicationScore: enforceStrictCeiling(pickScore(aiReport, ["communicationScore", "communication_score"], computed.communicationScore), computed),
          confidenceScore: enforceStrictCeiling(pickScore(aiReport, ["confidenceScore", "confidence_score"], computed.confidenceScore), computed),
          summary: aiReport.summary || computed.summary,
          strengths: aiReport.strengths || computed.strengths,
          improvements: aiReport.improvements || computed.improvements,
        }
        : {
          overallScore: computed.overallScore,
          technicalScore: computed.technicalScore,
          communicationScore: computed.communicationScore,
          confidenceScore: computed.confidenceScore,
          summary: computed.summary,
          strengths: computed.strengths,
          improvements: computed.improvements,
        };

      return NextResponse.json({ success: true, report });
    }

    const participantCount = Math.min(
      MAX_PARTICIPANTS,
      Math.max(MIN_PARTICIPANTS, Number(rawCount) || 4),
    );
    const panelists = PERSONA_ORDER.slice(0, participantCount - 1);

    // Compute natural next speaker in rotation so the user always gets frequent turns
    const lastSpeaker =
      safeHistory.length > 0 ? safeHistory[safeHistory.length - 1].speaker : "";
    const lastNormalized = lastSpeaker === "You" ? "User" : lastSpeaker;

    let suggestedNext: string;
    if (safeHistory.length === 0) {
      suggestedNext = "Moderator";
    } else if (interrupted) {
      suggestedNext = panelists.includes(lastNormalized) ? lastNormalized : panelists[0];
    } else if (forceNextSpeaker) {
      const idx = panelists.indexOf(lastNormalized);
      suggestedNext = panelists[(idx + 1) % panelists.length];
    } else {
      const order = [...panelists];
      const idx = order.indexOf(lastNormalized);
      suggestedNext = lastNormalized === "User" ? order[0] : order[(idx + 1) % order.length];
    }

    const historyText = safeHistory
      .slice(-24)
      .map(
        (t, i) =>
          `[${i + 1}] ${t.speaker} [${t.argumentStrength ?? "n/a"}]: ${t.statement}`,
      )
      .join("\n");

    const systemInstruction = `You are directing a super chill, lively, natural group discussion in PrepAI (like smart college friends talking over coffee — never stiff or robotic).

STRICT CONTEXT-AWARENESS & ANTI-DRIFT RULES:
- Every speaker must stay strictly locked to the TOPIC ("${topic}"), the candidate's target role/JD/background, and their OWN persona traits.
- Track EVERY point raised by the candidate and panelists so far — directly reference what was JUST said accurately, and never hallucinate or misquote someone.
- Never repeat an identical argument already made in the transcript.
- If the user greets the room ("how are you?"), jokes, or makes brief small talk, respond warmly and coolly in one natural line first — then gently steer back to the discussion topic.
- Write natural spoken dialogue: 2-3 crisp sentences, contractions, zero markdown.`;

    const prompt = `PARTICIPANTS (${participantCount} total):
- Human User: ${userName}
- AI Panelists:
${panelists.map((name) => `- ${PERSONAS[name].brief}`).join("\n")}

CONTEXT:
- Topic: ${topic}
- Candidate Role/JD: ${jdContext || "Open / Any Background (do not assume coding unless mentioned)"}
- Candidate Background: ${resumeContext || "Not specified — adapt to whatever the user brings"}

FULL DISCUSSION SO FAR:
${historyText || "(Fresh start — Moderator opens warmly in 2 sentences, frames the topic clearly, and invites the candidate and group to jump in.)"}

SPECIAL INSTRUCTION:
${interrupted
        ? `The user just raised their hand to speak! Respond as ${suggestedNext} yielding the floor gracefully and naturally in 1 short sentence (e.g. "Oh go ahead, I'd love to hear your take!"). Set "userTurnAllowed": true.`
        : `Respond ONLY as "${suggestedNext}". React directly to the latest speaker's exact point while staying true to ${suggestedNext}'s persona and the topic. Vary argument strength (sometimes a flawed/weak take the user can poke holes in, sometimes a sharp/strong take). Set "userTurnAllowed": true.`
      }

Output strictly JSON (no markdown fences):
{
  "activeSpeaker": "${suggestedNext}",
  "speakerGender": "${suggestedNext === "Moderator" ? "neutral" : PERSONAS[suggestedNext]?.gender ?? "neutral"}",
  "argumentStrength": "weak | moderate | strong | intro",
  "statement": "natural spoken dialogue grounded in the discussion above",
  "userTurnAllowed": true,
  "coachingTip": "one short, genuinely useful real-time whisper tied to the latest turn"
}`;

    const { data } = await generateGeminiJson<OrchestratorResponse>(prompt, {
      models: FAST_MODELS,
      systemInstruction,
      maxOutputTokens: 320,
      temperature: 0.72,
      timeoutMs: 6500,
    });

    if (data?.activeSpeaker && data?.statement) {
      return NextResponse.json({
        success: true,
        ...data,
        speakerGender:
          data.speakerGender ||
          (data.activeSpeaker === "Moderator"
            ? "neutral"
            : PERSONAS[data.activeSpeaker]?.gender ?? "neutral"),
        userTurnAllowed: true,
      });
    }

    return NextResponse.json({
      success: true,
      ...fallback(safeHistory, suggestedNext, Boolean(interrupted)),
    });
  } catch (error: any) {
    console.error("Error in /api/group-discussion:", error);
    return NextResponse.json(
      { error: "Internal Server Error", details: error.message },
      { status: 500 },
    );
  }
}
