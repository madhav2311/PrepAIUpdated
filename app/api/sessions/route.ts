import { NextRequest, NextResponse } from "next/server";
import dbConnect from "@/lib/mongodb";
import { getSessionFromRequest } from "@/lib/session";
import { SessionLog } from "@/models/SessionLog";
import { User } from "@/models/User";

export async function GET(req: NextRequest) {
  try {
    const session = getSessionFromRequest(req);
    if (!session?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    await dbConnect();

    const sessions = await SessionLog.find({ userId: session.id }).sort({
      createdAt: -1,
    });
    return NextResponse.json({ success: true, sessions });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = getSessionFromRequest(req);
    if (!session?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    await dbConnect();

    const body = await req.json();
    const { sessionType, transcript, metrics, report } = body;
    const userId = session.id;

    if (!sessionType) {
      return NextResponse.json(
        { error: "sessionType is required" },
        { status: 400 },
      );
    }

    const newSession = await SessionLog.create({
      userId,
      sessionType,
      transcript: Array.isArray(transcript) ? transcript : [],
      metrics: metrics || {
        technicalScore: 0,
        communicationScore: 0,
        confidenceScore: 0,
      },
      report:
        report && typeof report === "object"
          ? {
              overallScore: report.overallScore,
              summary: report.summary,
              progress: report.progress,
              strengths: report.strengths,
              improvements: report.improvements,
            }
          : undefined,
    });

    // ---- Gamification: award XP + maintain daily streak ----
    try {
      const m = metrics || {};
      const avgScore = Math.round(
        ((m.technicalScore ?? 0) +
          (m.communicationScore ?? 0) +
          (m.confidenceScore ?? 0)) /
          3,
      );
      const earnedXp = Math.max(10, Math.round(avgScore));
      const user = await User.findById(userId);
      if (user) {
        const last = user.lastSessionDate
          ? new Date(user.lastSessionDate)
          : null;
        const today = new Date();
        const sameDay = last && last.toDateString() === today.toDateString();
        const yesterday = new Date(today.getTime() - 864e5);
        if (!sameDay) {
          user.streak =
            last && last.toDateString() === yesterday.toDateString()
              ? (user.streak ?? 0) + 1
              : 1;
          user.lastSessionDate = today;
        }
        user.xp = (user.xp ?? 0) + earnedXp;
        await user.save();
      }
    } catch (e) {
      console.error("Gamification update failed:", e);
    }

    return NextResponse.json(
      { success: true, session: newSession },
      { status: 201 },
    );
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
