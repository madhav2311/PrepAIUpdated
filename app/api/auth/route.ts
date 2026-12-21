import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import dbConnect from "@/lib/mongodb";
import { User } from "@/models/User";
import {
  COOKIE_NAME,
  createToken,
  ensureUsername,
  getSessionFromRequest,
  sessionCookieOpts,
} from "@/lib/session";

function hashPassword(password: string, salt?: string) {
  const useSalt = salt ?? crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, useSalt, 64).toString("hex");
  return `${useSalt}:${hash}`;
}

function verifyPassword(password: string, stored: string) {
  const parts = stored.split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const [salt, hash] = parts;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

function normalizeEmail(raw: string) {
  return raw.trim().toLowerCase();
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function GET(req: NextRequest) {
  const session = getSessionFromRequest(req);
  if (!session) {
    // Clear a stale/invalid cookie so the user gets a clean slate
    const clear = NextResponse.json({ user: null }, { status: 401 });
    clear.cookies.set(COOKIE_NAME, "", {
      ...sessionCookieOpts(req),
      maxAge: 0,
    });
    return clear;
  }
  return NextResponse.json({ user: session });
}

function issueSession(
  user: { _id: unknown; name: string; email: string },
  req: NextRequest,
  status: number,
) {
  const res = NextResponse.json(
    {
      success: true,
      user: { id: String(user._id), name: user.name, email: user.email },
    },
    { status },
  );
  res.cookies.set(COOKIE_NAME, createToken(user), sessionCookieOpts(req));
  return res;
}

interface AuthBody {
  action: "login" | "signup" | "logout";
  name?: string;
  email: string;
  password: string;
}

function validateAuthBody(raw: unknown): AuthBody | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Record<string, unknown>;
  if (body.action === "logout") return { action: "logout", email: "", password: "" };
  const { action, name, email, password } = body;
  if (action !== "login" && action !== "signup") return null;
  if (typeof email !== "string" || typeof password !== "string") return null;
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !isValidEmail(cleanEmail) || !password) return null;
  if (action === "signup") {
    if (typeof name !== "string" || !name.trim()) return null;
    if (password.length < 6) return null;
  }
  return {
    action,
    name: typeof name === "string" ? name.trim().slice(0, 100) : undefined,
    email: cleanEmail,
    password,
  };
}

export async function POST(req: NextRequest) {
  try {
    const body = validateAuthBody(await req.json());
    if (!body) {
      return NextResponse.json(
        { error: "Please enter a valid email and password (min 6 characters for sign up)." },
        { status: 400 },
      );
    }
    const { action, name, email, password } = body;

    if (action === "logout") {
      const res = NextResponse.json({ success: true });
      res.cookies.set(COOKIE_NAME, "", {
        ...sessionCookieOpts(req),
        maxAge: 0,
      });
      return res;
    }

    await dbConnect();

    if (action === "signup") {
      const existing = await User.findOne({
        email: { $regex: `^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
      });
      if (existing) {
        return NextResponse.json(
          { error: "An account with this email already exists" },
          { status: 409 },
        );
      }
      const user = await User.create({
        name,
        email,
        passwordHash: hashPassword(password),
        provider: "credentials",
        xp: 0,
        streak: 0,
      });
      try {
        await ensureUsername(user);
      } catch (uErr) {
        console.warn("ensureUsername skipped on signup:", (uErr as any)?.message);
      }
      return issueSession(user, req, 201);
    }

    // login (case-insensitive email lookup for backwards compatibility with older records)
    const user = await User.findOne({
      email: { $regex: `^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
    });
    if (!user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
      return NextResponse.json(
        { error: "Invalid email or password" },
        { status: 401 },
      );
    }
    if (!user.username) await ensureUsername(user);
    return issueSession(user, req, 200);
  } catch (error: any) {
    console.error("Error in /api/auth:", error);
    const msg = String(error?.message || "");
    if (error?.code === 11000) {
      return NextResponse.json(
        { error: "An account with this email already exists" },
        { status: 409 },
      );
    }
    if (msg.includes("MONGODB_URI")) {
      return NextResponse.json({ error: msg }, { status: 500 });
    }
    if (/auth failed|bad auth/i.test(msg)) {
      return NextResponse.json(
        { error: "MongoDB authentication failed — double-check username/password (encode @ as %40) in MONGODB_URI." },
        { status: 500 },
      );
    }
    if (/timed out|ServerSelectionError|ECONNREFUSED|ENOTFOUND|Could not connect to any servers/i.test(msg)) {
      return NextResponse.json(
        { error: "Could not reach MongoDB Atlas — allow 0.0.0.0/0 in Atlas Network Access and check MONGODB_URI." },
        { status: 500 },
      );
    }
    return NextResponse.json(
      { error: "Internal Server Error — check Vercel function logs for details." },
      { status: 500 },
    );
  }
}
