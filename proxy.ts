import { NextRequest, NextResponse } from "next/server";

const COOKIE_NAME = "prep_session";
const SECRET = process.env.AUTH_SECRET || "prep-ai-dev-secret-change-me";

// Edge-compatible HMAC-SHA256 verification using Web Crypto
async function signPayload(payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function decodeBase64Url(input: string): string | null {
  try {
    const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4;
    const padded = pad ? normalized + "=".repeat(4 - pad) : normalized;
    return atob(padded);
  } catch {
    return null;
  }
}

async function verifyToken(token: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;
  const expected = await signPayload(payload);
  if (!timingSafeEqualHex(expected, sig)) return false;

  const decoded = decodeBase64Url(payload);
  if (!decoded) return false;
  try {
    const session = JSON.parse(decoded);
    if (!session?.id) return false;
    if (session?.exp && Date.now() > Number(session.exp)) return false;
    return true;
  } catch {
    return false;
  }
}

const PROTECTED_PREFIXES = [
  "/dashboard",
  "/interview",
  "/group-discussion",
  "/gd-room",
  "/debate",
  "/friends",
  "/leaderboard",
  "/analytics",
  "/profile",
  "/codex",
];

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isProtectedPage = PROTECTED_PREFIXES.some((p) =>
    pathname.startsWith(p),
  );

  const token = req.cookies.get(COOKIE_NAME)?.value;
  const authed = token ? await verifyToken(token) : false;

  // Strict login: redirect unauthenticated visitors to /login (preserving intended destination)
  if (isProtectedPage && !authed) {
    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("next", pathname);
    const res = NextResponse.redirect(loginUrl);
    if (token) {
      res.cookies.set(COOKIE_NAME, "", { path: "/", maxAge: 0 });
    }
    return res;
  }

  // Redirect signed-in users away from auth pages
  if ((pathname === "/login" || pathname === "/signup") && authed) {
    return NextResponse.redirect(new URL("/dashboard", req.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/interview/:path*",
    "/group-discussion/:path*",
    "/gd-room/:path*",
    "/debate/:path*",
    "/friends/:path*",
    "/leaderboard/:path*",
    "/analytics/:path*",
    "/profile/:path*",
    "/codex/:path*",
    "/login",
    "/signup",
  ],
};
