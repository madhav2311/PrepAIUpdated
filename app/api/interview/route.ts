import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@/lib/session";
import { generateGeminiJson, FAST_MODELS, SMART_MODELS } from "@/lib/gemini";
import { computeMetricsFromUserText, pickScore } from "@/lib/metrics";

const MAX_QUESTIONS = 7;

const DIFFICULTY_LADDER: Record<string, string[]> = {
  easy: ["easy", "easy", "easy", "medium", "medium", "medium", "medium"],
  medium: ["easy", "easy", "medium", "medium", "medium", "hard", "hard"],
  hard: ["easy", "medium", "medium", "hard", "hard", "hard", "hard"],
};

const FALLBACK_QUESTIONS: Record<string, string[]> = {
  easy: [
    "Hey! Doing great — how about you? Whenever you're ready, tell me a bit about yourself and what you're studying, working on, or aiming for.",
    "Cool! What's a project, activity, or achievement from college or work that you're really proud of?",
    "What strengths or skills do you feel most confident using day to day?",
  ],
  medium: [
    "Nice! Tell me about a tricky situation or decision you had to handle recently and how it turned out.",
    "If you were put in charge of a tight deadline with a mixed team, how would you keep everyone moving smoothly?",
    "Walk me through a challenge that didn't go as planned at first — what did you learn from it?",
  ],
  hard: [
    "Suppose two key stakeholders strongly disagree on the right direction and you have to make the call today. How do you decide?",
    "Tell me about a high-pressure moment where you had to figure things out with incomplete information.",
    "If you had to improve one major process in your field from scratch, where would you start and how would you measure success?",
  ],
};

export async function POST(req: NextRequest) {
  try {
    const session = getSessionFromRequest(req);
    if (!session?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const userName = session.name || "Candidate";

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
    if (forceReport || (!isFriendly && idx >= MAX_QUESTIONS)) {
      const historyArr = Array.isArray(conversationHistory)
        ? conversationHistory
        : [];
      const userLines = historyArr
        .filter((m: any) => m.role !== "interviewer")
        .map((m: any) => String(m.text || ""));
      const computed = computeMetricsFromUserText(userLines, isFriendly ? "call" : "interview");

      const transcript = historyArr
        .map(
          (m: any) =>
            `${m.role === "interviewer" ? "Interviewer" : "Candidate"}: ${m.text}`,
        )
        .join("\n");

      const reportPrompt = `You are a cool, honest, encouraging coach wrapping up a ${isFriendly ? "friendly chat/practice session" : "mock interview"} with ${userName}.
Target Role / JD: ${jdContext || role || "General / Open Role (adapt to candidate's actual background)"}
Resume Summary: ${resumeContext || "Not provided — judge only based on the actual conversation"} ${skillBlock}${pastBlock}

FULL TRANSCRIPT:
${transcript || "(No transcript recorded)"}

Score based on what they ACTUALLY said — do NOT default to 65! Give realistic, varied scores reflecting their real effort:
- If they only said a quick greeting or 1-2 short lines, score fairly low on technical (20-45) and moderate on communication (40-65).
- If they communicated warmly and naturally across multiple turns, reward communication & confidence generously (70-92).
- If they gave solid technical answers, examples, or trade-offs, reward technical (72-95).
Speak directly to them ("you"), chill and genuinely helpful.

Return strictly JSON (no markdown fences):
{
  "overallScore": 0-100,
  "technicalScore": 0-100,
  "communicationScore": 0-100,
  "confidenceScore": 0-100,
  "summary": "2-3 natural, friendly sentences giving your real takeaway",
  "progress": "1-2 sentences comparing today against past sessions (or welcoming them to their first logged session)",
  "strengths": "2 specific things they did well",
  "improvements": "2 concrete, practical things to try next time",
  "questionFeedback": [
    { "question": "short summary of question", "feedback": "friendly, candid one-liner about their reply" }
  ]
}`;

      const { data } = await generateGeminiJson<any>(reportPrompt, {
        models: SMART_MODELS,
        maxOutputTokens: 1100,
        temperature: 0.7,
        timeoutMs: 14000,
      });

      const report = data
        ? {
          overallScore: pickScore(
            data,
            ["overallScore", "overall_score", "overall"],
            computed.overallScore,
          ),
          technicalScore: pickScore(
            data,
            ["technicalScore", "technical_score", "technical"],
            computed.technicalScore,
          ),
          communicationScore: pickScore(
            data,
            ["communicationScore", "communication_score", "communication"],
            computed.communicationScore,
          ),
          confidenceScore: pickScore(
            data,
            ["confidenceScore", "confidence_score", "confidence"],
            computed.confidenceScore,
          ),
          summary: data.summary || computed.summary,
          progress:
            data.progress ||
            (Array.isArray(pastSessions) && pastSessions.length > 0
              ? "Nice job staying consistent — keep comparing your scores as you practice!"
              : "First session logged — your baseline is set!"),
          strengths: data.strengths || computed.strengths,
          improvements: data.improvements || computed.improvements,
          questionFeedback: Array.isArray(data.questionFeedback)
            ? data.questionFeedback
            : [],
        }
        : {
          overallScore: computed.overallScore,
          technicalScore: computed.technicalScore,
          communicationScore: computed.communicationScore,
          confidenceScore: computed.confidenceScore,
          summary: computed.summary,
          progress:
            Array.isArray(pastSessions) && pastSessions.length > 0
              ? "Calculated from your live transcript — keep climbing!"
              : "First session logged — calculated directly from your conversation!",
          strengths: computed.strengths,
          improvements: computed.improvements,
          questionFeedback: [],
        };

      return NextResponse.json({ success: true, finished: true, report });
    }

    const ladder = DIFFICULTY_LADDER[diff];
    const currentLevel = ladder[Math.min(idx, ladder.length - 1)] ?? diff;

    const askedBlock =
      askedList.length > 0
        ? `\nAlready asked (avoid repeating verbatim):\n${askedList.map((q, i) => `${i + 1}. ${q}`).join("\n")}`
        : "";

    const levelGuidance: Record<string, string> = {
      easy: "Keep it light, easy, and genuinely curious — background, stuff they enjoyed building, or vibes. Zero grilling.",
      medium:
        "Go one notch deeper when appropriate: a fun project decision, practical debugging story, or trade-off tied to what they actually built.",
      hard: "Explore tougher scaling, trade-offs, or edge-case puzzles like a cool senior teammate brainstorming on a whiteboard — never intimidating.",
    };

    const personaStyle = isFriendly
      ? `You're like a super chill, warm, funny, smart best friend and mentor — totally normal human vibes! Talk the way real friends talk over coffee: casual, encouraging, playful, zero stiffness, zero lecturing. If they say "how are you", "what's up", crack a joke, vent, chat about life/college/career, or ask anything random, just roll with it and reply in a cool, natural way!`
      : `You're a genuinely cool, laid-back, friendly mentor/interviewer doing a conversational interview — NOT a stiff corporate robot! Be warm, human, and approachable. If they say "how are you", "hey buddy", crack a light joke, or make small talk, answer warmly and coolly first (e.g. "Doing awesome, thanks for asking! How's your day going?") before smoothly drifting back to the conversation — never scold them for being friendly! Only stay calm and firm if someone is genuinely abusive.`;

    const openingNote = isFriendly
      ? idx === 0
        ? `Kick off a chill, normal friendly chat with ${userName.split(" ")[0] || "your buddy"}! Say hey warmly like a friend, keep it super relaxed, and ask how they're doing or what they feel like chatting about today.`
        : `Open, relaxed friendly chat (turn ${idx + 1}). Respond genuinely and naturally to whatever they just said! Casual banter, "how are you?", jokes, off-topic stuff, hints, explanations — all totally welcome. Only drop in a practice question if it fits naturally or they want one.`
      : idx === 0
        ? `First turn! Greet ${userName.split(" ")[0] || "them"} warmly like a cool human teammate (no stiff script!), ask how they're doing or briefly mention the role, and invite them to share a bit about themselves.`
        : `Turn ${idx + 1} of ${MAX_QUESTIONS}. React directly and warmly like a real human listening closely. Answer greetings/small talk naturally and coolly ("Doing great, appreciate you asking!"), appreciate good points genuinely, and smoothly ask ONE relaxed follow-up question when it fits.`;

    const depthLine = isFriendly
      ? `Keep it completely natural and chill — only go toward ${currentLevel.toUpperCase()} tech depth if they want to practice.`
      : `Target depth when asking tech questions: ${currentLevel.toUpperCase()} — ${levelGuidance[currentLevel]}`;

    const safeHistory = Array.isArray(conversationHistory)
      ? conversationHistory
      : [];
    const transcriptContext =
      safeHistory.length > 0
        ? safeHistory
          .slice(-24)
          .map(
            (m: any, i: number) =>
              `[${i + 1}] ${m.role === "interviewer" ? "You" : userName}: ${String(m.text || "").trim()}`,
          )
          .join("\n")
        : "(Conversation just started — no prior turns yet.)";

    const systemInstruction = `${personaStyle}

STRICT CONTEXT-AWARENESS & ANTI-DRIFT RULES:
- NEVER assume the candidate is from a software/coding background or mention React, Next.js, TypeScript, APIs, or coding UNLESS the candidate explicitly selected a tech role, pasted a tech resume, or brought up tech themselves!
- If the candidate is from a non-tech background (arts, commerce, MBA, HR, marketing, sales, finance, healthcare, teaching, operations, fresher, or general), adapt 100% to THEIR world with zero coding jargon — ask fair, warm, domain-relevant or behavioral questions.
- Track EVERY detail from the candidate's resume, target role/JD, key skills, past sessions, and earlier turns in this conversation (projects, experiences, tools, goals, answers).
- Never invent facts, projects, or quotes the candidate did NOT actually say.
- Never repeat a question already asked. Build directly on what the candidate just said — reference their exact words or experience when asking your follow-up.
- Stay focused on the candidate's actual background, target role, and active conversation thread.
- ${isFriendly ? 'In Friendly Mode, if they greet you ("how are you?"), joke, or ask something casual, reply naturally and warmly like a real friend — stay aware of everything you two discussed earlier and never randomly lose the thread.' : 'If they greet you ("how are you?"), crack a light joke, or drop quick small talk, respond warmly and coolly in one short human line first — then smoothly bridge right back to the interview context and active question/topic.'}
- Keep spoken replies concise and natural: 2-4 crisp sentences, contractions, no markdown, no bullets, no robotic templates.`;

    const prompt = `SESSION CONTEXT:
- Candidate Name: ${userName}
- Target Role / JD: ${jdContext || role || "General / Open Role (adapt to the candidate's actual background)"}
- Resume Highlights: ${resumeContext || "Not provided yet — discover their actual background naturally before assuming any field"}${skillBlock}${pastBlock}

FULL CONVERSATION SO FAR:
${transcriptContext}

CANDIDATE'S LATEST MESSAGE:
"${userResponse ?? ""}"

TURN GUIDANCE:
${openingNote}
${depthLine}${askedBlock}
${expressive ? 'Optionally add at most 1 subtle spoken cue like [pause] or [laughs] only when it genuinely fits.' : ""}

Return strictly JSON (no markdown fences):
{
  "evaluation": "Brief, natural 1-line note on how their reply connected to the context",
  "nextQuestion": "Your complete natural spoken reply grounded in the conversation above",
  "currentLevel": "${currentLevel}",
  "repeatQuestion": false,
  "isConductIssue": false
}`;

    const { data } = await generateGeminiJson<any>(prompt, {
      models: FAST_MODELS,
      systemInstruction,
      maxOutputTokens: 320,
      temperature: 0.72,
      timeoutMs: 6500,
    });

    let nextQuestion = data?.nextQuestion?.trim() || "";
    let evaluation = data?.evaluation || "";
    const repeatQuestion = Boolean(data?.repeatQuestion);
    const isConductIssue = Boolean(data?.isConductIssue);

    // Cool human fallback if the API briefly hiccups
    if (!nextQuestion) {
      const lower = String(userResponse || "").toLowerCase();
      if (/\b(how are you|how r u|how's it going|what's up|wassup|sup|hey|hi|hello)\b/.test(lower)) {
        nextQuestion =
          "Doing awesome, thanks for asking! How's your day going? Whenever you're down, tell me what you've been working on lately or what you want to chat about!";
      } else {
        nextQuestion =
          FALLBACK_QUESTIONS[currentLevel][
          idx % FALLBACK_QUESTIONS[currentLevel].length
          ];
      }
      evaluation = "Keeping the vibe natural.";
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
