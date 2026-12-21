import { NextRequest, NextResponse } from "next/server";
import dbConnect from "@/lib/mongodb";
import { getSessionUser, gamify } from "@/lib/session";
import { User } from "@/models/User";
import { Types } from "mongoose";

// Public profile view: any signed-in user can view another user's SAFE fields.
// Private data (resumeText, jdText, email, passwordHash) is never returned.
export async function GET(req: NextRequest, ctx: any) {
  try {
    const me = await getSessionUser(req);
    if (!me)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { id } = (await ctx?.params) ?? {};
    if (!id)
      return NextResponse.json({ error: "id required" }, { status: 400 });

    await dbConnect();
    // Accept either a Mongo ObjectId or a @username
    const query = Types.ObjectId.isValid(id)
      ? { _id: id }
      : { username: String(id).toLowerCase().replace(/^@/, "") };

    const user = await User.findOne(query).select(
      "name username avatar targetRole linkedin github continent xp streak createdAt",
    );
    if (!user)
      return NextResponse.json({ error: "User not found" }, { status: 404 });

    return NextResponse.json({
      profile: {
        id: String(user._id),
        name: user.name,
        username: user.username ?? "",
        avatar: user.avatar ?? "",
        targetRole: user.targetRole ?? "",
        linkedin: user.linkedin ?? "",
        github: user.github ?? "",
        continent: user.continent ?? "",
        xp: user.xp ?? 0,
        streak: user.streak ?? 0,
        memberSince: user.createdAt,
        isMe: String(user._id) === String(me._id),
      },
      stats: gamify(user.xp ?? 0),
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: e.message ?? "Internal error" },
      { status: 500 },
    );
  }
}
