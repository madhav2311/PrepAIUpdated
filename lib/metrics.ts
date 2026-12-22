// Shared strict score normalization and real transcript-based metric calculation.
// Designed to be tough, honest, and fair across BOTH tech and non-tech domains —
// zero grade inflation for short, vague, or filler-heavy responses.

export function clampScore(value: unknown, fallback = 40): number {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? parseFloat(value.replace(/[^0-9.-]/g, ""))
        : NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export interface ComputedMetrics {
  overallScore: number;
  technicalScore: number;
  communicationScore: number;
  confidenceScore: number;
  wordCount: number;
  turnCount: number;
  summary: string;
  strengths: string;
  improvements: string;
}

const FILLER_WORDS = /\b(um+|uh+|er+|ah+|hmm+|basically|literally|actually|like|you know|sort of|kind of|i mean|stuff|things)\b/gi;
const STRUCTURE_WORDS =
  /\b(first|second|third|because|therefore|however|although|example|specifically|result|impact|trade-?off|measure|metric|decided|learned|solved|improved|built|designed|implemented|scaled|situation|task|action|outcome|evidence|reason|data|compare|challenge)\b/gi;
const DOMAIN_DEPTH_WORDS =
  /\b(api|database|sql|nosql|mongo|postgres|redis|cache|caching|scale|scaling|latency|throughput|react|next|node|python|java|typescript|javascript|docker|kubernetes|cloud|aws|gcp|azure|auth|jwt|oauth|security|test|testing|ci\/cd|git|async|queue|webhook|microservice|monolith|architecture|index|query|algorithm|complexity|http|rest|graphql|webrtc|websocket|state|hook|component|deploy|production|debug|bug|error|performance|optimize|memory|cpu|thread|network|model|ml|ai|data|pipeline|strategy|budget|revenue|profit|margin|roi|kpi|campaign|brand|market|customer|client|stakeholder|sales|conversion|funnel|growth|pricing|negotiation|leadership|team|hiring|onboarding|culture|conflict|operations|process|efficiency|deadline|priority|project|roadmap|analysis|research|report|presentation|excel|finance|accounting|audit|compliance|policy|ethics|healthcare|teaching|education|support|retention|satisfaction)\b/gi;
const HESITATION_WORDS =
  /\b(maybe|i guess|i think maybe|not sure|don't know|dont know|idk|sorry|probably|hopefully|somewhat|just a little)\b/gi;

/** Strict shared scoring rubric injected into every AI evaluator prompt. */
export const STRICT_RUBRIC_PROMPT = `
STRICT, TOUGH SCORING RUBRIC (follow rigorously — NO grade inflation, NO polite 70s/80s!):
- 0-25: Almost no substance — silence, greetings only, 1-liner, refusal, rude/abusive, or completely off-topic.
- 26-44: Weak — very short, generic, vague claims with NO real examples, structure, or depth.
- 45-62: Below bar / Nominal — answered the prompt on the surface, missing concrete evidence, metrics, or trade-offs.
- 63-76: Solid — clear, structured reasoning with at least 1-2 specific examples from real experience/logic.
- 77-88: Strong — consistently sharp, well-structured, concise, backed by concrete specifics/numbers/trade-offs across multiple turns.
- 89-96: Exceptional (RARE) — hiring-bar top 5% performance: crisp structure, deep nuance, quantified impact, handles pushback effortlessly.
- DEDUCT heavily for: filler words ("um", "uh", "like", "basically"), rambling, dodging questions, missing numbers/metrics, hesitation ("maybe", "idk", "not sure"), or too few turns/words.
- Apply the exact same strict standard fairly whether the candidate is from a tech OR non-tech background.
`.trim();

/**
 * Computes tough, realistic metrics directly from what the user actually said.
 * Enforces the same strict rubric bands as STRICT_RUBRIC_PROMPT.
 */
export function computeMetricsFromUserText(
  userMessages: string[],
  mode: "interview" | "debate" | "group-discussion" | "call" = "interview",
): ComputedMetrics {
  const cleaned = userMessages
    .map((m) => String(m || "").trim())
    .filter((m) => m && !/^\[(skipped|candidate ended)/i.test(m));

  const turnCount = cleaned.length;
  const fullText = cleaned.join(" ");
  const words = fullText ? fullText.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;

  // Silence or virtually nothing said
  if (turnCount === 0 || wordCount < 4) {
    return {
      overallScore: 10,
      technicalScore: 8,
      communicationScore: 12,
      confidenceScore: 12,
      wordCount,
      turnCount,
      summary:
        "Almost nothing substantial was captured — you can't pass an evaluation on silence or a single greeting.",
      strengths: "Session started.",
      improvements:
        "Give complete, structured answers (3-5 sentences each) with concrete examples and clear reasoning.",
    };
  }

  const avgWordsPerTurn = wordCount / turnCount;
  const uniqueWords = new Set(
    words
      .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ""))
      .filter(Boolean),
  );
  const vocabRatio = wordCount > 0 ? uniqueWords.size / wordCount : 0;

  const fillerCount = (fullText.match(FILLER_WORDS) || []).length;
  const fillerRate = wordCount > 0 ? fillerCount / wordCount : 0;
  const hesitationCount = (fullText.match(HESITATION_WORDS) || []).length;
  const structureHits = (fullText.match(STRUCTURE_WORDS) || []).length;
  const depthHits = (fullText.match(DOMAIN_DEPTH_WORDS) || []).length;
  const numberHits = (fullText.match(/\b\d+(\.\d+)?%?\b/g) || []).length;
  const sentenceCount = Math.max(1, (fullText.match(/[.!?]+/g) || []).length);

  // Strict Communication: needs real length/turn, clear structure, diverse vocab, low fillers
  let communicationScore =
    18 +
    Math.min(26, avgWordsPerTurn * 0.65) +
    Math.min(14, vocabRatio * 18) +
    Math.min(22, structureHits * 3.8) +
    Math.min(10, turnCount * 1.8) -
    Math.min(26, fillerRate * 190) -
    Math.min(12, hesitationCount * 2.5);

  // Strict Confidence: needs sustained participation, decisive language, full sentences, low hedging
  let confidenceScore =
    20 +
    Math.min(24, turnCount * 4.5) +
    Math.min(22, Math.log1p(wordCount) * 3.6) +
    Math.min(12, sentenceCount * 1.4) -
    Math.min(22, fillerRate * 160) -
    Math.min(18, hesitationCount * 4);

  // Strict Domain Depth: demands concrete terms, quantified results, structured trade-offs
  let technicalScore =
    14 +
    Math.min(34, depthHits * 4.8) +
    Math.min(18, numberHits * 4.5) +
    Math.min(18, structureHits * 3.0) +
    Math.min(10, Math.log1p(wordCount) * 1.5);

  // For casual peer calls without domain keywords, weigh comms/confidence fairly (still strict!)
  if (mode === "call" && depthHits === 0) {
    technicalScore = Math.max(
      technicalScore,
      Math.round((communicationScore + confidenceScore) * 0.42),
    );
  }

  // Hard volume ceilings so short/nominal sessions can NEVER score high
  let ceiling = 96;
  if (wordCount < 15) ceiling = 32;
  else if (wordCount < 30) ceiling = 46;
  else if (wordCount < 60) ceiling = 60;
  else if (turnCount < 2) ceiling = 52;
  else if (wordCount < 110) ceiling = 74;
  else if (numberHits === 0 && depthHits < 2) ceiling = 68;

  communicationScore = Math.min(ceiling + 4, clampScore(communicationScore, 35));
  confidenceScore = Math.min(ceiling + 4, clampScore(confidenceScore, 35));
  technicalScore = Math.min(ceiling, clampScore(technicalScore, 28));
  const overallScore = Math.min(
    ceiling,
    clampScore(
      technicalScore * 0.4 + communicationScore * 0.35 + confidenceScore * 0.25,
      35,
    ),
  );

  const strengthsList: string[] = [];
  if (avgWordsPerTurn >= 25 && structureHits >= 2)
    strengthsList.push("Well-developed, structured responses with solid elaboration.");
  else if (turnCount >= 4)
    strengthsList.push("Consistent participation across multiple turns.");
  if (depthHits >= 4)
    strengthsList.push("Strong use of specific, role-relevant terminology.");
  if (numberHits >= 2)
    strengthsList.push("Good discipline quantifying points with concrete numbers.");
  if (fillerRate < 0.02 && wordCount >= 40)
    strengthsList.push("Clean, controlled delivery with minimal filler words.");
  if (strengthsList.length === 0)
    strengthsList.push("Completed the session — baseline established.");

  const improvementsList: string[] = [];
  if (wordCount < 60)
    improvementsList.push("Answers were far too short — aim for 3-5 structured sentences per turn.");
  if (depthHits < 3)
    improvementsList.push("Too generic — cite concrete skills, methods, or real decisions from your experience.");
  if (numberHits === 0)
    improvementsList.push("Missing quantified impact — include metrics, percentages, timelines, or scale.");
  if (fillerRate >= 0.04)
    improvementsList.push("Cut down filler words ('um', 'like', 'basically') — pause silently instead.");
  if (hesitationCount >= 2)
    improvementsList.push("Avoid hedging ('maybe', 'I guess', 'not sure') — state your reasoning decisively.");
  if (improvementsList.length === 0)
    improvementsList.push("Push harder on counter-arguments, edge cases, and trade-offs to break into the 90+ tier.");

  const summary =
    overallScore >= 80
      ? `Strong showing (${turnCount} turns, ${wordCount} words). You met a tough bar with concrete depth and crisp structure.`
      : overallScore >= 63
        ? `Solid baseline (${turnCount} turns, ${wordCount} words), but still room to sharpen specificity and quantified impact.`
        : overallScore >= 45
          ? `Below target bar (${turnCount} turns, ${wordCount} words). Responses stayed too surface-level — back up claims with real examples and numbers.`
          : `Weak attempt (${turnCount} turns, ${wordCount} words). Far too brief or generic for a real evaluation — go much deeper next round.`;

  return {
    overallScore,
    technicalScore,
    communicationScore,
    confidenceScore,
    wordCount,
    turnCount,
    summary,
    strengths: strengthsList.slice(0, 2).join(" "),
    improvements: improvementsList.slice(0, 3).join(" "),
  };
}

/**
 * Enforce strict caps even on AI-returned scores so Gemini can't hand out
 * inflated 80s for a 10-word greeting or 1-turn reply.
 */
export function enforceStrictCeiling(score: number, computed: ComputedMetrics): number {
  const s = clampScore(score, computed.overallScore);
  if (computed.wordCount < 4) return Math.min(s, 18);
  if (computed.wordCount < 15) return Math.min(s, 36);
  if (computed.wordCount < 30) return Math.min(s, 50);
  if (computed.turnCount < 2) return Math.min(s, 56);
  if (computed.wordCount < 60) return Math.min(s, 64);
  return s;
}

/** Pick the first numeric field across camelCase / snake_case keys from Gemini JSON. */
export function pickScore(obj: any, keys: string[], fallback: number): number {
  if (!obj || typeof obj !== "object") return fallback;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") {
      const val = clampScore(obj[k], NaN);
      if (Number.isFinite(val)) return val;
    }
  }
  return fallback;
}
