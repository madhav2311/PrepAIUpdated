import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/session";
import { generateGeminiJson, FAST_MODELS, SMART_MODELS } from "@/lib/gemini";

const MAX_QUESTIONS = 7;

const DIFFICULTY_LADDER: Record<string, string[]> = {
  easy: ["easy", "easy", "easy", "medium", "medium", "medium", "medium"],
  medium: ["easy", "easy", "medium", "medium", "medium", "hard", "hard"],
  hard: ["easy", "medium", "medium", "hard", "hard", "hard", "hard"],
};

const FALLBACK_QUESTIONS: Record<string, string[]> = {
  easy: [
    "Tell me a bit about yourself and what kind of problems excite you most right now.",
    "What project have you built recently that you still think about?",
    "Walk me through the tools you reach for first when starting something new.",
  ],
  medium: [
    "Pick your proudest project — what was the trickiest technical trade-off you had to make?",
    "If traffic to your main app suddenly jumped 10x tomorrow, what breaks first and how do you tackle it?",
    "Tell me about a tough bug that fooled you for a while. How did you finally track it down?",
  ],
  hard: [
    "Walk me through designing a real-time collaborative system for millions of daily users — where are the hardest edges?",
    "Imagine your service starts dropping 0.1% of requests only during peak traffic with no clear stack trace. How do you hunt it down?",
    "How would you move a busy production service to a brand new data model without taking it offline?",
  ],
};

export async function POST(req: NextRequest) {
  try {
    const session = getSessionFromRequest(req);
    if (!session?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const {
      resumeContext,
      jdContext,
      userResponse,
      conversationHistory,
      askedQuestions,
      questionIndex,
      role,
      difficulty = "medium",
      style = "real",
      skills,
      pastSessions,
      forceReport = false,
      expressive = false,
    } = await req.json();

    const isFriendly = style === "friendly";
    const diff: string = ["easy", "medium", "hard"].includes(difficulty)
      ? difficulty
      : "medium";
    const askedList: string[] = Array.isArray(askedQuestions)
      ? askedQuestions
      : [];
    const idx =
      typeof questionIndex === "number" ? questionIndex : askedList.length;

    const skillBlock =
      typeof skills === "string" && skills.trim()
        ? `\nKey skills the candidate wants to explore: ${skills.trim()}`
        : "";

    const pastBlock =
      Array.isArray(pastSessions) && pastSessions.length > 0
        ? `\nCandidate's past interview scores (oldest → newest): ${(pastSessions as any[])
            .map(
              (s, i) =>
                `#${i + 1}: overall ${s.overall ?? "n/a"}, tech ${s.technical ?? "n/a"}, comms ${s.communication ?? "n/a"}, conf ${s.confidence ?? "n/a"}${s.weakness ? ` (focus: ${s.weakness})` : ""}`,
            )
            .join("; ")}`
        : "";

    // ---- Final evaluation report ----
    // Real interview mode wraps up after MAX_QUESTIONS; Friendly mode is open-ended
    // so users can chat naturally as long as they like until clicking End Call.
    if (forceReport || (!isFriendly && idx >= MAX_QUESTIONS)) {
      const transcript = (
        Array.isArray(conversationHistory) ? conversationHistory : []
      )
        .map(
          (m: any) =>
            `${m.role === "interviewer" ? "Interviewer" : "Candidate"}: ${m.text}`,
        )
        .join("\n");

      const reportPrompt = `You are a thoughtful, perceptive senior engineer wrapping up a mock interview with ${session.name || "the candidate"}.
Target Role / JD: ${jdContext || role || "Software Engineer"}
Resume Summary: ${resumeContext || "General developer background"}${skillBlock}${pastBlock}

FULL TRANSCRIPT:
${transcript || "(No transcript recorded)"}

Write a ${isFriendly ? "warm, encouraging, honest mentor-style" : "fair, insightful, genuinely human"} evaluation based ONLY on what the candidate actually said. Speak directly to them ("you"), not like a cold rubric sheet.

Return strictly JSON (no markdown fences):
{
  "overallScore": 0-100,
  "technicalScore": 0-100,
  "communicationScore": 0-100,
  "confidenceScore": 0-100,
  "summary": "2-3 natural, conversational sentences giving your real takeaway",
  "progress": "1-2 sentences comparing today against their past sessions (or welcoming them to their baseline if this is the first)",
  "strengths": "2-3 specific things they actually nailed",
  "improvements": "2-3 concrete, practical things to try next time",
  "questionFeedback": [
    { "question": "short summary of question", "feedback": "specific, candid one-liner about their answer" }
  ]
}`;

      const { data } = await generateGeminiJson<any>(reportPrompt, {
        models: SMART_MODELS,
        maxOutputTokens: 1100,
        temperature: 0.7,
        timeoutMs: 14000,
      });

      const report =
        data && typeof data.overallScore === "number"
          ? data
          : {
              overallScore: 65,
              technicalScore: 65,
              communicationScore: 68,
              confidenceScore: 64,
              summary:
                "Nice run completing the interview! I couldn't reach the full evaluator just now, so these scores are a quick baseline.",
              progress:
                Array.isArray(pastSessions) && pastSessions.length > 0
                  ? "We'll compare your next session closely once scoring reconnects."
                  : "First session logged — your baseline is ready.",
              strengths: "You stayed engaged and worked through the conversation.",
              improvements:
                "Try tightening answers with one concrete metric or trade-off per example.",
              questionFeedback: [],
            };

      return NextResponse.json({ success: true, finished: true, report });
    }

    const ladder = DIFFICULTY_LADDER[diff];
    const currentLevel = ladder[Math.min(idx, ladder.length - 1)] ?? diff;

    const askedBlock =
      askedList.length > 0
        ? `\nAlready asked (do NOT repeat or lightly rephrase):\n${askedList.map((q, i) => `${i + 1}. ${q}`).join("\n")}`
        : "";

    const levelGuidance: Record<string, string> = {
      easy: "Keep this easy and conversational — genuine warm-up curiosity about their background, projects they loved, or motivations. Do NOT grill them on obscure theory or heavy system design yet.",
      medium:
        "Go one layer deeper: ask about a real decision from their project, a practical design/debugging moment, or a behavioral reflection tied to their role.",
      hard: "Challenge them thoughtfully like a senior peer: scalability, trade-offs under pressure, edge cases, or tricky engineering judgment — still grounded in their real context.",
    };

    const personaStyle = isFriendly
      ? `You're like a chill, smart, genuinely warm friend and senior mentor hanging out over coffee — totally natural, relaxed, witty, and human. In Friendly Mode, the user can talk completely normally with you: casual chat, off-topic questions, jokes, nerves, asking for explanations or hints, or practicing interview answers — roll with EVERYTHING naturally! Never lecture them about staying on topic or sound like a strict interviewer.`
      : `You're a seasoned, approachable human interviewer at a top tech company — sharp and attentive, never cold or robotic. Acknowledge what they just said naturally like a real person listening closely.`;

    const openingNote = isFriendly
      ? idx === 0
        ? `This is the start of a relaxed, friendly chat with ${session.name?.split(" ")[0] || "your buddy"}! Say hi warmly like a friend, keep zero pressure, and ask something easy and conversational (what's on their mind, how prep is going, or if they want to warm up with a casual question).`
        : `This is an open, normal friendly conversation (turn ${idx + 1}). Just respond naturally to whatever they just said! If they're chatting casually or asking an off-topic question, answer it genuinely like a friend (no scolding or forcing back to an interview!). If they ask for a hint, explanation, or feedback, give it clearly and warmly. If it feels natural, end with a light follow-up or ask if they want to try a practice question — never force one if they're just talking.`
      : idx === 0
        ? `This is the VERY FIRST turn of the interview! Greet ${session.name?.split(" ")[0] || "them"} warmly and naturally (no stiff script!), briefly reference the role or something interesting from their resume if provided, and open with an easy, inviting conversation-starter question.`
        : `This is turn ${idx + 1} of ${MAX_QUESTIONS}. React directly and authentically to what the candidate just said — if they made a sharp point, build on it; if they made small talk, answer warmly and smoothly steer back; if they drifted off-topic or got rude, respond calmly, firmly, and naturally in your own words (never a canned script!) and guide them back. Then flow naturally into ONE clear question.`;

    const depthLine = isFriendly
      ? `Keep the conversation natural and pressure-free (only ramp toward ${currentLevel.toUpperCase()} technical depth if the user wants interview practice).`
      : `Target depth: ${currentLevel.toUpperCase()} — ${levelGuidance[currentLevel]}`;

    const prompt = `${personaStyle}
You are running a live spoken voice conversation, so write how a real human SPEAKS: natural rhythm, contractions, varied sentence length, 2-4 concise sentences total. No bullet lists, no markdown, no robotic phrasing like "Thank you for your response. Moving on to question number...".

Candidate Name: ${session.name || "Candidate"}
Target Role / JD: ${jdContext || role || "Software Engineer"}
Resume Highlights: ${resumeContext || "General developer background"}${skillBlock}${pastBlock}

Recent conversation:
${JSON.stringify((Array.isArray(conversationHistory) ? conversationHistory : []).slice(-8))}

Candidate's latest message: "${userResponse ?? ""}"
${openingNote}
${depthLine}${askedBlock}
${expressive ? 'Optionally weave in at most 1 subtle spoken cue like [pause] or [laughs] only when it genuinely fits.' : ""}

Return strictly JSON (no markdown fences):
{
  "evaluation": "Brief, natural 1-line internal note on how their last reply landed",
  "nextQuestion": "Your complete spoken reply: genuine reaction + natural transition + next question",
  "currentLevel": "${currentLevel}",
  "repeatQuestion": false,
  "isConductIssue": false
}`;

    const { data } = await generateGeminiJson<any>(prompt, {
      models: FAST_MODELS,
      maxOutputTokens: 500,
      temperature: 0.9,
      timeoutMs: 10000,
    });

    let nextQuestion = data?.nextQuestion?.trim() || "";
    let evaluation = data?.evaluation || "";
    let repeatQuestion = Boolean(data?.repeatQuestion);
    let isConductIssue = Boolean(data?.isConductIssue);

    if (!nextQuestion) {
      nextQuestion =
        FALLBACK_QUESTIONS[currentLevel][
          idx % FALLBACK_QUESTIONS[currentLevel].length
        ];
      evaluation = "Continuing naturally.";
    }

    return NextResponse.json({
      success: true,
      evaluation,
      nextQuestion,
      currentLevel: data?.currentLevel || currentLevel,
      repeatQuestion,
      isConductIssue,
    });
  } catch (error: any) {
    console.error("Error in /api/interview:", error?.message ?? error);
    return NextResponse.json(
      { success: false, error: error?.message ?? "Internal error" },
      { status: 500 },
    );
  }
}
