import crypto from "crypto";
import { NextRequest } from "next/server";
import dbConnect from "@/lib/mongodb";
import { User, IUser } from "@/models/User";

function slugify(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "")
    .slice(0, 17);
}

export const COOKIE_NAME = "prep_session";
const SECRET = (() => {
  const s = process.env.AUTH_SECRET;
  if (s && s !== "prep-ai-dev-secret-change-me") return s;
  return "prep-ai-dev-secret-change-me";
})();
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

function signPayload(payload: string) {
  return crypto.createHmac("sha256", SECRET).update(payload).digest("hex");
}

export function verifyToken(token: string) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expected = signPayload(payload);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(sig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!session?.id) return null;
    // Expired token -> treated as logged out
    if (session?.exp && Date.now() > Number(session.exp)) return null;
    return session;
  } catch {
    return null;
  }
}

/** Signed session token with an expiry baked in. */
export function createToken(user: { _id: unknown; name: string; email: string }) {
  const payload = Buffer.from(
    JSON.stringify({
      id: String(user._id),
      name: user.name,
      email: user.email,
      exp: Date.now() + TOKEN_TTL_SECONDS * 1000,
    }),
  ).toString("base64url");
  return `${payload}.${signPayload(payload)}`;
}

/**
 * Cookie options. `secure` is based on the REQUEST protocol, not NODE_ENV —
 * setting it from NODE_ENV silently drops the cookie when the production
 * build is served over plain http://localhost, which logged the user out
 * on every navigation.
 */
export function sessionCookieOpts(req: { url: string } | NextRequest) {
  const isHttps = (() => {
    try {
      return new URL(req.url).protocol === "https:";
    } catch {
      return false;
    }
  })();
  const xfp = (req as any).headers?.get?.("x-forwarded-proto");
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: TOKEN_TTL_SECONDS,
    secure: isHttps || xfp === "https",
  };
}

export async function getSessionUser(req: NextRequest): Promise<IUser | null> {
  const session = getSessionFromRequest(req);
  if (!session?.id) return null;
  await dbConnect();
  return User.findById(session.id);
}

/** Shared cookie parsing + token verification for route handlers. */
export function getSessionFromRequest(req: NextRequest) {
  const token = req.cookies.get(COOKIE_NAME)?.value;
  const session = token ? verifyToken(token) : null;
  if (!session || !session.id) return null;
  return session;
}

export const CONTINENTS = [
  "Africa",
  "Asia",
  "Europe",
  "North America",
  "South America",
  "Oceania",
  "Antarctica",
];

/** Ensure a user has a unique @username; derive from name/email, dedupe with suffixes. */
export async function ensureUsername(user: IUser): Promise<string> {
  if (user.username) return user.username;
  const base = slugify(user.name || user.email.split("@")[0]) || "user";
  let candidate = base;
  for (let i = 0; i < 50; i++) {
    const clash = await User.findOne({ username: candidate }).lean();
    if (!clash || String((clash as any)._id) === String(user._id)) break;
    candidate = `${base}${Math.floor(Math.random() * 9000) + 100}`;
  }
  user.username = candidate;
  // Explicit update — robust even if the compiled model is stale
  await User.updateOne({ _id: user._id }, { $set: { username: candidate } });
  return candidate;
}

export function isValidUsername(u: string) {
  return /^[a-z0-9_]{3,20}$/.test(u);
}

/** Derive gamification stats (level, badges) from XP. */
export function gamify(xp: number) {
  const level = Math.max(1, Math.floor(Math.sqrt(xp / 50)) + 1);
  const nextLevelXp = 50 * level * level;
  const prevXp = 50 * (level - 1) * (level - 1);
  const progress = Math.min(
    100,
    Math.round(((xp - prevXp) / (nextLevelXp - prevXp)) * 100),
  );
  const badges: string[] = [];
  if (xp >= 50) badges.push("First Steps");
  if (xp >= 250) badges.push("Consistent Learner");
  if (xp >= 600) badges.push("Interview Warrior");
  if (xp >= 1200) badges.push("Placement Pro");
  if (xp >= 2500) badges.push("Legend");
  return { level, nextLevelXp, progress, badges };
}
