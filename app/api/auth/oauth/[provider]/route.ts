import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import dbConnect from "@/lib/mongodb";
import { User } from "@/models/User";
import {
  ensureUsername,
  COOKIE_NAME,
  createToken,
  sessionCookieOpts,
} from "@/lib/session";

// Unified OAuth login for Google, GitHub and LinkedIn.
// Config via .env.local (or Vercel env vars):
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
//   GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET
//   LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET
// Optional: APP_URL=https://your-domain.vercel.app

const PROVIDERS: Record<
  string,
  {
    authUrl: string;
    tokenUrl: string;
    userInfo: (
      accessToken: string,
    ) => Promise<{ id: string; email: string; name: string; avatar?: string }>;
    scope: string;
  }
> = {
  google: {
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scope: "openid email profile",
    userInfo: async (token) => {
      const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`Google userinfo failed: ${res.status}`);
      const d = await res.json();
      return {
        id: String(d.sub || ""),
        email: String(d.email || ""),
        name: d.name || d.email || "User",
        avatar: d.picture,
      };
    },
  },
  github: {
    authUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    scope: "read:user user:email",
    userInfo: async (token) => {
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
        },
      });
      if (!res.ok) throw new Error(`GitHub userinfo failed: ${res.status}`);
      const d = await res.json();
      let email = d.email || "";
      if (!email) {
        const er = await fetch("https://api.github.com/user/emails", {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
          },
        });
        if (er.ok) {
          const emails = await er.json();
          if (Array.isArray(emails)) {
            email =
              emails.find((e: any) => e.primary && e.verified)?.email ??
              emails.find((e: any) => e.primary)?.email ??
              emails.find((e: any) => e.verified)?.email ??
              emails[0]?.email ??
              "";
          }
        }
      }
      return {
        id: String(d.id || ""),
        email: String(email),
        name: d.name || d.login || "User",
        avatar: d.avatar_url,
      };
    },
  },
  linkedin: {
    authUrl: "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
    scope: "openid profile email",
    userInfo: async (token) => {
      const res = await fetch("https://api.linkedin.com/v2/userinfo", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`LinkedIn userinfo failed: ${res.status}`);
      const d = await res.json();
      return {
        id: String(d.sub || ""),
        email: String(d.email || ""),
        name: d.name || d.email || "User",
        avatar: d.picture,
      };
    },
  },
};

function isPlaceholder(val?: string) {
  if (!val) return true;
  return /^(your_|replace_|example|placeholder|changeme|xxx)/i.test(val.trim());
}

function providerConfig(provider: string) {
  const envKey = provider.toUpperCase();
  const clientId = process.env[`${envKey}_CLIENT_ID`];
  const clientSecret = process.env[`${envKey}_CLIENT_SECRET`];
  if (
    !PROVIDERS[provider] ||
    isPlaceholder(clientId) ||
    isPlaceholder(clientSecret)
  ) {
    return null;
  }
  return {
    clientId: clientId!.trim(),
    clientSecret: clientSecret!.trim(),
    ...PROVIDERS[provider],
  };
}

/** Resolve public origin accurately behind Vercel / reverse proxies (prevents redirect_uri_mismatch). */
function getPublicOrigin(req: NextRequest): string {
  const explicit = process.env.APP_URL?.trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const fwdHost = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const fwdProto = req.headers.get("x-forwarded-proto");
  if (fwdHost) {
    const isLocal = /^localhost(:\d+)?$|^127\.0\.0\.1(:\d+)?$/i.test(fwdHost);
    const proto = fwdProto || (isLocal ? "http" : "https");
    return `${proto}://${fwdHost}`;
  }
  return new URL(req.url).origin;
}

export async function GET(req: NextRequest, ctx: any) {
  const origin = getPublicOrigin(req);
  const provider = (await ctx?.params)?.provider;
  const config = providerConfig(provider);
  if (!config) {
    const loginUrl = new URL("/login", origin);
    loginUrl.searchParams.set("error", "oauth_unconfigured");
    if (provider) loginUrl.searchParams.set("provider", String(provider));
    return NextResponse.redirect(loginUrl);
  }

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const oauthErr = url.searchParams.get("error");
  const redirectUri = `${origin}/api/auth/oauth/${provider}`;
  const tempCookieOpts = { ...sessionCookieOpts(req), maxAge: 600 };

  if (oauthErr) {
    const loginUrl = new URL("/login", origin);
    loginUrl.searchParams.set("error", "oauth_cancelled");
    loginUrl.searchParams.set("provider", String(provider));
    return NextResponse.redirect(loginUrl);
  }

  // ---- Step 1: redirect to the provider's consent screen ----
  if (!code) {
    const state = crypto.randomBytes(16).toString("hex");
    const auth = new URL(config.authUrl);
    auth.searchParams.set("client_id", config.clientId);
    auth.searchParams.set("redirect_uri", redirectUri);
    auth.searchParams.set("response_type", "code");
    auth.searchParams.set("scope", config.scope);
    auth.searchParams.set("state", state);

    // Preserve the intended destination across the OAuth round-trip
    const nextRaw = url.searchParams.get("next") || "/dashboard";
    const nextPath =
      nextRaw.startsWith("/") && !nextRaw.startsWith("//")
        ? nextRaw
        : "/dashboard";
    const res = NextResponse.redirect(auth.toString());
    res.cookies.set("oauth_state", state, tempCookieOpts);
    res.cookies.set("oauth_next", nextPath, tempCookieOpts);
    return res;
  }

  // ---- Step 2: exchange the code, load the profile, upsert the user ----
  try {
    const state = url.searchParams.get("state");
    if (!state || state !== req.cookies.get("oauth_state")?.value) {
      return NextResponse.redirect(
        new URL("/login?error=invalid_state", origin),
      );
    }

    const tokenRes = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) {
      console.error(`OAuth ${provider} token error:`, tokenData?.error || tokenRes.status);
      return NextResponse.redirect(new URL("/login?error=oauth_token", origin));
    }

    const info = await config.userInfo(tokenData.access_token);
    if (!info.email || !info.id) {
      return NextResponse.redirect(new URL("/login?error=oauth_email", origin));
    }

    const email = info.email.trim().toLowerCase();
    await dbConnect();
    let user = await User.findOne({ provider, providerId: info.id });
    if (!user) user = await User.findOne({ email });
    if (!user) {
      user = await User.create({
        name: info.name,
        email,
        provider,
        providerId: info.id,
        avatar: info.avatar,
        xp: 0,
        streak: 0,
      });
    } else {
      user.provider = provider;
      user.providerId = info.id;
      if (info.avatar && !user.avatar) user.avatar = info.avatar;
      await user.save();
    }
    await ensureUsername(user);

    const savedNext = req.cookies.get("oauth_next")?.value || "/dashboard";
    const safeNext =
      savedNext.startsWith("/") && !savedNext.startsWith("//")
        ? savedNext
        : "/dashboard";
    const res = NextResponse.redirect(new URL(safeNext, origin));
    res.cookies.set(COOKIE_NAME, createToken(user), sessionCookieOpts(req));
    res.cookies.set("oauth_state", "", { ...tempCookieOpts, maxAge: 0 });
    res.cookies.set("oauth_next", "", { ...tempCookieOpts, maxAge: 0 });
    return res;
  } catch (error: any) {
    console.error(`OAuth ${provider} failed:`, error);
    return NextResponse.redirect(new URL("/login?error=oauth_failed", origin));
  }
}
