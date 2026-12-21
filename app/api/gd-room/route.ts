import { NextRequest, NextResponse } from "next/server";
import dbConnect from "@/lib/mongodb";
import { getSessionUser } from "@/lib/session";
import { Room, makeCode, IRoom } from "@/models/Room";
import { User } from "@/models/User";
import { Types } from "mongoose";

const MAX_PARTICIPANTS = 8;

// Attach avatars + usernames to participants for the room UI (public fields only)
async function decorateParticipants(room: IRoom) {
  const ids = (room.participants ?? []).map((p) => p.userId);
  if (!ids.length)
    return new Map<string, { avatar: string; username: string }>();
  const users = await User.find({ _id: { $in: ids } })
    .select("avatar username")
    .lean();
  const map = new Map<string, { avatar: string; username: string }>();
  for (const u of users as any[]) {
    map.set(String(u._id), {
      avatar: u.avatar ?? "",
      username: u.username ?? "",
    });
  }
  return map;
}

function serialize(
  room: IRoom,
  meId: string,
  sinceSignal: number,
  sinceMsg: number,
  userInfo: Map<string, { avatar: string; username: string }>,
) {
  const meStr = String(meId);
  return {
    code: room.code,
    status: room.status,
    isHost: String(room.host) === meStr,
    topic: room.topic ?? null,
    participants: (room.participants ?? []).map((p) => ({
      id: String(p.userId),
      name: p.name,
      micOn: p.micOn,
      isMe: String(p.userId) === meStr,
      avatar: userInfo.get(String(p.userId))?.avatar ?? "",
      username: userInfo.get(String(p.userId))?.username ?? "",
    })),
    // Chat messages newer than sinceMsg
    messages: (room.messages ?? [])
      .map((m, i) => ({
        id: String(m.userId),
        name: m.name,
        text: m.text,
        at: m.at,
        idx: i,
      }))
      .slice(Math.max(0, sinceMsg)),
    msgCount: (room.messages ?? []).length,
    // WebRTC signals addressed TO ME (or broadcast hangup), newer than sinceSignal
    signals: (room.signals ?? [])
      .map((s, i) => ({
        by: s.by,
        to: s.to,
        kind: s.kind,
        payload: s.payload,
        at: s.at,
        idx: i,
      }))
      .filter(
        (s) =>
          s.idx >= sinceSignal &&
          s.by !== meStr &&
          (s.to === meStr || (s.kind === "hangup" && !s.to)),
      ),
    signalCount: (room.signals ?? []).length,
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
    if (!code)
      return NextResponse.json({ error: "code required" }, { status: 400 });

    const room = await Room.findOne({ code: code.toUpperCase(), type: "gd" });
    if (!room)
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    const meId = String(me._id);
    if (!(room.participants ?? []).some((p) => String(p.userId) === meId))
      return NextResponse.json({ error: "Not a participant" }, { status: 403 });

    return NextResponse.json({
      success: true,
      room: serialize(
        room,
        meId,
        parseInt(url.searchParams.get("sinceSignal") || "0", 10),
        parseInt(url.searchParams.get("sinceMsg") || "0", 10),
        await decorateParticipants(room),
      ),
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
    const { action, code, topic, text, micOn, to, kind, payload } =
      await req.json();
    const meId = new Types.ObjectId(String(me._id));

    // ---- Create a new GD room ----
    if (action === "create") {
      const room = await Room.create({
        type: "gd",
        code: makeCode(),
        host: meId,
        status: "active",
        topic: String(topic || "Free-form group discussion").slice(0, 300),
        participants: [
          { userId: meId, name: me.name, joinedAt: new Date(), micOn: true },
        ],
        signals: [],
        messages: [],
      });
      return NextResponse.json({ success: true, code: room.code });
    }

    if (!code)
      return NextResponse.json({ error: "code required" }, { status: 400 });
    const room = await Room.findOne({ code: code.toUpperCase(), type: "gd" });
    if (!room)
      return NextResponse.json({ error: "Room not found" }, { status: 404 });
    room.participants = room.participants ?? [];

    // ---- Join by code ----
    if (action === "join") {
      if (room.status === "ended")
        return NextResponse.json(
          { error: "This room has ended" },
          { status: 410 },
        );
      if (room.participants.length >= MAX_PARTICIPANTS)
        return NextResponse.json(
          { error: "Room is full (8 max)" },
          { status: 409 },
        );
      const already = room.participants.find(
        (p) => String(p.userId) === String(me._id),
      );
      if (!already) {
        room.participants.push({
          userId: meId,
          name: me.name,
          joinedAt: new Date(),
          micOn: true,
        });
        room.messages = room.messages ?? [];
        room.messages.push({
          userId: meId,
          name: me.name,
          text: "joined the room",
          at: new Date(),
        });
        await room.save();
      }
      return NextResponse.json({ success: true, code: room.code });
    }

    const mine = room.participants.find(
      (p) => String(p.userId) === String(me._id),
    );
    if (!mine)
      return NextResponse.json({ error: "Not a participant" }, { status: 403 });

    // ---- Leave ----
    if (action === "leave") {
      room.participants = room.participants.filter(
        (p) => String(p.userId) !== String(me._id),
      );
      room.messages = room.messages ?? [];
      room.messages.push({
        userId: meId,
        name: me.name,
        text: "left the room",
        at: new Date(),
      });
      // Tell everyone I'm gone (mesh teardown)
      room.signals = room.signals ?? [];
      room.signals.push({ by: String(me._id), kind: "hangup", payload: null });
      if (room.participants.length === 0) room.status = "ended";
      await room.save();
      return NextResponse.json({ success: true });
    }

    // ---- Toggle my mic (broadcast state) ----
    if (action === "mic") {
      mine.micOn = !!micOn;
      await room.save();
      return NextResponse.json({ success: true });
    }

    // ---- Chat message ----
    if (action === "chat") {
      if (!text?.trim())
        return NextResponse.json({ error: "text required" }, { status: 400 });
      room.messages = room.messages ?? [];
      room.messages.push({
        userId: meId,
        name: me.name,
        text: String(text).slice(0, 2000),
        at: new Date(),
      });
      if (room.messages.length > 300) room.messages = room.messages.slice(-300);
      await room.save();
      return NextResponse.json({ success: true });
    }

    // ---- Relay a WebRTC signal to a specific participant ----
    if (action === "signal") {
      if (!to || !kind)
        return NextResponse.json(
          { error: "to and kind required" },
          { status: 400 },
        );
      room.signals = room.signals ?? [];
      room.signals.push({ by: String(me._id), kind, payload, to });
      if (room.signals.length > 500) room.signals = room.signals.slice(-500);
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
