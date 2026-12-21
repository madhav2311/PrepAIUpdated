// Shared score normalization and real transcript-based metric calculation.
// Ensures scores always reflect actual user speech/messages instead of returning a flat 60/65.

export function clampScore(value: unknown, fallback = 55): number {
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

const FILLER_WORDS = /\b(um+|uh+|er+|ah+|hmm+|basically|literally|actually|like|you know|sort of|kind of)\b/gi;
const STRUCTURE_WORDS =
  /\b(first|second|third|because|therefore|however|although|example|specifically|result|impact|trade-?off|measure|metric|decided|learned|solved|improved|built|designed|implemented|scaled)\b/gi;
const DOMAIN_DEPTH_WORDS =
  /\b(api|database|sql|nosql|mongo|postgres|redis|cache|caching|scale|scaling|latency|throughput|react|next|node|python|java|typescript|javascript|docker|kubernetes|cloud|aws|gcp|azure|auth|jwt|oauth|security|test|testing|ci\/cd|git|async|queue|webhook|microservice|monolith|architecture|index|query|algorithm|complexity|http|rest|graphql|webrtc|websocket|state|hook|component|deploy|production|debug|bug|error|performance|optimize|memory|cpu|thread|network|model|ml|ai|data|pipeline|strategy|budget|revenue|profit|margin|roi|kpi|campaign|brand|market|customer|client|stakeholder|sales|conversion|funnel|growth|pricing|negotiation|leadership|team|hiring|onboarding|culture|conflict|operations|process|efficiency|deadline|priority|project|roadmap|analysis|research|report|presentation|excel|finance|accounting|audit|compliance|policy|ethics|healthcare|teaching|education|support|retention|satisfaction)\b/gi;

/**
 * Computes genuine, varied metrics directly from what the user actually said.
 * Used both as a sanity fallback when Gemini is unavailable AND to cross-check empty outputs.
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

  // No real speech captured yet
  if (turnCount === 0 || wordCount === 0) {
    return {
      overallScore: 20,
      technicalScore: 15,
      communicationScore: 20,
      confidenceScore: 25,
      wordCount: 0,
      turnCount: 0,
      summary:
        "Looks like we didn't capture much speaking time yet — jump back in and say a few sentences whenever you're ready!",
      strengths: "You opened the session and got everything set up.",
      improvements:
        "Try speaking or typing at least 2-3 full thoughts so we can give you real coaching.",
    };
  }

  const avgWordsPerTurn = wordCount / turnCount;
  const uniqueWords = new Set(words.map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, "")).filter(Boolean));
  const vocabRatio = wordCount > 0 ? uniqueWords.size / wordCount : 0;

  const fillerCount = (fullText.match(FILLER_WORDS) || []).length;
  const fillerRate = wordCount > 0 ? fillerCount / wordCount : 0;
  const structureHits = (fullText.match(STRUCTURE_WORDS) || []).length;
  const techHits = (fullText.match(DOMAIN_DEPTH_WORDS) || []).length;
  const numberHits = (fullText.match(/\b\d+(\.\d+)?%?\b/g) || []).length;
  const sentenceCount = Math.max(1, (fullText.match(/[.!?]+/g) || []).length);

  // Communication: rewards clear length per turn, vocab diversity, structure connectors, low filler
  let communicationScore =
    32 +
    Math.min(28, avgWordsPerTurn * 0.9) +
    Math.min(16, vocabRatio * 20) +
    Math.min(18, structureHits * 3.5) +
    Math.min(6, turnCount * 1.5) -
    Math.min(18, fillerRate * 140);

  // Confidence: rewards participation, steady turn count, decisive phrasing, low filler
  const hesitationHits = (fullText.match(/\b(maybe|i guess|i think maybe|not sure|don't know|idk|sorry)\b/gi) || []).length;
  let confidenceScore =
    38 +
    Math.min(24, turnCount * 6) +
    Math.min(22, Math.log1p(wordCount) * 4.2) +
    Math.min(10, sentenceCount * 1.5) -
    Math.min(14, fillerRate * 110) -
    Math.min(12, hesitationHits * 3);

  // Technical / Depth: rewards specific domain terms, numbers/metrics, structured reasoning
  let technicalScore =
    30 +
    Math.min(34, techHits * 5.2) +
    Math.min(16, numberHits * 4) +
    Math.min(14, structureHits * 3) +
    Math.min(8, Math.log1p(wordCount) * 1.6);

  // If it's a casual/short friendly chat without tech jargon, score fairly on comms & warmth
  if (mode === "call" || (techHits === 0 && wordCount >= 12)) {
    technicalScore = Math.max(technicalScore, Math.round((communicationScore + confidenceScore) * 0.45));
  }

  // Clamp cleanly into realistic 25..95 range (never flat 65!)
  communicationScore = clampScore(communicationScore, 50);
  confidenceScore = clampScore(confidenceScore, 50);
  technicalScore = clampScore(technicalScore, 45);
  const overallScore = clampScore(
    technicalScore * 0.35 + communicationScore * 0.4 + confidenceScore * 0.25,
    50,
  );

  // Human, encouraging, dynamic feedback
  const strengthsList: string[] = [];
  if (avgWordsPerTurn >= 18) strengthsList.push("You gave thoughtful, fleshed-out answers instead of one-liners.");
  else if (turnCount >= 3) strengthsList.push("You kept the conversation flowing naturally across multiple turns.");
  if (techHits >= 3) strengthsList.push("Nice job weaving in concrete, role-relevant specifics.");
  if (numberHits >= 1) strengthsList.push("Great habit backing points with specific numbers/metrics.");
  if (fillerRate < 0.03 && wordCount >= 15) strengthsList.push("Your phrasing stayed crisp with very few filler words.");
  if (strengthsList.length === 0) strengthsList.push("You showed up and jumped right into the conversation comfortably.");

  const improvementsList: string[] = [];
  if (avgWordsPerTurn < 12) improvementsList.push("Try expanding each reply with one quick example or 'why' behind your take.");
  if (techHits < 2 && mode === "interview") improvementsList.push("Drop in a specific example, skill, or decision from your own experience to add depth.");
  if (numberHits === 0 && wordCount >= 25) improvementsList.push("Adding even one real metric (speed, users, % gain) makes answers hit way harder.");
  if (fillerRate >= 0.05) improvementsList.push("Pause for half a second instead of using fillers like 'um' or 'like' — it sounds super confident.");
  if (improvementsList.length === 0) improvementsList.push("Keep pushing with trickier follow-up scenarios to build even more sharpness.");

  const summary =
    overallScore >= 80
      ? `Awesome energy! Across ${turnCount} turn${turnCount === 1 ? "" : "s"} (${wordCount} words), you sounded clear, natural, and well-grounded.`
      : overallScore >= 60
        ? `Solid conversation across ${turnCount} turn${turnCount === 1 ? "" : "s"} (${wordCount} words)! You communicated naturally — a couple more concrete examples will take it up a notch.`
        : `Nice warm-up (${wordCount} words across ${turnCount} turn${turnCount === 1 ? "" : "s"}). Go a bit deeper on your examples next round and watch these scores climb fast!`;

  return {
    overallScore,
    technicalScore,
    communicationScore,
    confidenceScore,
    wordCount,
    turnCount,
    summary,
    strengths: strengthsList.slice(0, 2).join(" "),
    improvements: improvementsList.slice(0, 2).join(" "),
  };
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
