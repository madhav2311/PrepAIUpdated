import { NextRequest, NextResponse } from "next/server";
import dbConnect from "@/lib/mongodb";
import { getSessionUser } from "@/lib/session";
import { Room, makeCode, IRoom } from "@/models/Room";
import { User } from "@/models/User";
import { generateGeminiJson, SMART_MODELS } from "@/lib/gemini";
import {
  computeMetricsFromUserText,
  pickScore,
  STRICT_RUBRIC_PROMPT,
  enforceStrictCeiling,
} from "@/lib/metrics";

// Friend-to-friend WebRTC call signaling.
// Both peers exchange SDP offer/answer + ICE candidates through this API via
// short polling — no websocket server required.

function serialize(room: IRoom, meId: string, since: number) {
  const isHost = String(room.host) === meId;
  return {
    code: room.code,
    status: room.status,
    isHost,
    signals: room.signals
      .map((s, i) => ({
        by: s.by,
        kind: s.kind,
        payload: s.payload,
        at: s.at,
        idx: i,
      }))
      .filter(
        (s) => s.by !== (isHost ? "host" : "guest") && s.idx >= since,
      ),
    count: room.signals.length,
    verdict: room.verdict ?? null,
  };
}

export async function GET(req: NextRequest) {
  try {
    const me = await getSessionUser(req);
    if (!me)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    await dbConnect();
    const url = new URL(req.url);
    const code = url.searchParams.get("code");
    const since = parseInt(url.searchParams.get("since") || "0", 10);

    // No code -> check for an incoming ringing call for me
    if (!code) {
      const incoming = await Room.findOne({
        type: "call",
        status: "waiting",
        guest: me._id,
      }).sort({ createdAt: -1 });
      if (!incoming)
        return NextResponse.json({ success: true, incoming: null });
      const caller = await User.findById(incoming.host)
        .select("name avatar")
        .lean();
      return NextResponse.json({
        success: true,
        incoming: {
          code: incoming.code,
          from: (caller as any)?.name ?? "Friend",
        },
      });
    }

    const room = await Room.findOne({
      code: code.toUpperCase(),
      type: "call",
    });
    if (!room)
      return NextResponse.json({ error: "Call not found", ended: true }, { status: 404 });
    const meId = String(me._id);
    if (String(room.host) !== meId && String(room.guest) !== meId)
      return NextResponse.json({ error: "Not a participant" }, { status: 403 });
    return NextResponse.json({
      success: true,
      call: serialize(room, meId, since),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const me = await getSessionUser(req);
    if (!me)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    await dbConnect();
    const { action, code, friendId, kind, payload, transcript } =
      await req.json();

    // ---- Start ringing a friend ----
    if (action === "invite") {
      if (!friendId)
        return NextResponse.json(
          { error: "friendId required" },
          { status: 400 },
        );
      const existing = await Room.findOne({
        type: "call",
        status: "waiting",
        host: me._id,
        guest: friendId,
      });
      if (existing)
        return NextResponse.json({ success: true, code: existing.code });
      const room = await Room.create({
        type: "call",
        code: makeCode(),
        host: me._id,
        guest: friendId,
        status: "waiting",
        signals: [],
      });
      return NextResponse.json({ success: true, code: room.code });
    }

    if (!code)
      return NextResponse.json({ error: "code required" }, { status: 400 });
    const room = await Room.findOne({
      code: String(code).toUpperCase(),
      type: "call",
    });
    if (!room) {
      // Idempotent end/reject: if the peer already cancelled/deleted the waiting room,
      // treat it as cleanly ended instead of throwing a 404.
      if (action === "reject" || action === "end") {
        return NextResponse.json({
          success: true,
          ended: true,
          cancelled: true,
          verdict: null,
        });
      }
      return NextResponse.json({ error: "Call not found" }, { status: 404 });
    }

    const meId = String(me._id);
    const isHost = String(room.host) === meId;
    if (!isHost && String(room.guest) !== meId)
      return NextResponse.json({ error: "Not a participant" }, { status: 403 });
    const by = isHost ? "host" : "guest";

    // ---- Accept incoming call ----
    if (action === "accept") {
      if (room.status === "ended") {
        return NextResponse.json(
          { error: "Caller already hung up", ended: true },
          { status: 410 },
        );
      }
      room.status = "active";
      await room.save();
      return NextResponse.json({ success: true });
    }

    // ---- Cancel / Reject / Hang up ----
    if (action === "reject" || action === "end") {
      // Call was never answered -> delete cleanly without generating a fake AI report
      if (room.status === "waiting") {
        await room.deleteOne();
        return NextResponse.json({
          success: true,
          cancelled: true,
          rejected: action === "reject",
          verdict: null,
        });
      }

      // Save MY side's speech transcript (from live speech-to-text) if provided
      const cleanTranscript =
        typeof transcript === "string" ? transcript.trim() : "";
      if (cleanTranscript) {
        const existingIdx = room.transcripts.findIndex((t) => t.by === by);
        if (existingIdx >= 0) room.transcripts[existingIdx].text = cleanTranscript;
        else room.transcripts.push({ by, text: cleanTranscript });
      }

      // Push hangup signal once per participant
      const alreadyHungUp = room.signals.some(
        (s) => s.by === by && s.kind === "hangup",
      );
      if (!alreadyHungUp) {
        room.signals.push({ by, kind: "hangup", payload: null });
      }
      room.status = "ended";
      await room.save();

      // Re-read in case the other peer just saved a verdict concurrently
      const fresh = (await Room.findById(room._id)) ?? room;
      let verdict = fresh.verdict ?? null;

      if (!verdict || typeof verdict.overallScore !== "number") {
        const lines = fresh.transcripts
          .map((t) => `${t.by === "host" ? "Caller A" : "Caller B"}: ${t.text}`)
          .join("\n");
        const durationSec = Math.max(
          1,
          Math.round((Date.now() - new Date(fresh.createdAt).getTime()) / 1000),
        );

        const computed = computeMetricsFromUserText(
          fresh.transcripts.map((t) => t.text),
          "call",
        );

        const prompt = `You are a cool, warm, honest communication coach evaluating a peer-to-peer VOICE PRACTICE CALL between two students.
The call lasted about ${Math.max(1, Math.round(durationSec / 60))} minute(s) (${durationSec} seconds).
Each participant's speech was transcribed locally (their own microphone only), so each side may miss parts of what the other said.

TRANSCRIPT (may be one-sided or partial):
${lines || "(No speech was captured — likely muted or mic permission off.)"}

Evaluate the practice conversation rigorously on fluency, clarity, structure, confidence, content quality, and engagement.
${STRICT_RUBRIC_PROMPT}
Return JSON only (no markdown fences):
{
  "overallScore": 0-100,
  "communicationScore": 0-100,
  "confidenceScore": 0-100,
  "summary": "2-3 natural sentences summarizing how the practice call went",
  "strengths": "2 specific things done well",
  "improvements": "2-3 specific, actionable tips for next time"
}`;

        const { data: aiVerdict } = await generateGeminiJson<any>(prompt, {
          models: SMART_MODELS,
          maxOutputTokens: 700,
          temperature: 0.7,
          timeoutMs: 14000,
        });
        verdict = aiVerdict
          ? {
              overallScore: enforceStrictCeiling(pickScore(aiVerdict, ["overallScore", "overall_score"], computed.overallScore), computed),
              communicationScore: enforceStrictCeiling(pickScore(aiVerdict, ["communicationScore", "communication_score"], computed.communicationScore), computed),
              confidenceScore: enforceStrictCeiling(pickScore(aiVerdict, ["confidenceScore", "confidence_score"], computed.confidenceScore), computed),
              summary: aiVerdict.summary || computed.summary,
              strengths: aiVerdict.strengths || computed.strengths,
              improvements: aiVerdict.improvements || computed.improvements,
            }
          : {
              overallScore: computed.overallScore,
              communicationScore: computed.communicationScore,
              confidenceScore: computed.confidenceScore,
              summary: computed.summary,
              strengths: computed.strengths,
              improvements: computed.improvements,
            };

        await Room.updateOne({ _id: fresh._id }, { $set: { verdict } });
      }

      return NextResponse.json({ success: true, ended: true, verdict });
    }

    // ---- Exchange WebRTC signals (offer / answer / ice) ----
    if (action === "signal") {
      if (room.status === "ended") {
        return NextResponse.json({ success: false, ended: true });
      }
      if (!kind)
        return NextResponse.json({ error: "kind required" }, { status: 400 });
      room.signals.push({ by, kind, payload });
      if (room.signals.length > 200) room.signals = room.signals.slice(-200);
      await room.save();
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json(
      { error: e.message ?? "Internal error" },
      { status: 500 },
    );
  }
}
