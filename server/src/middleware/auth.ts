import { Context, Next } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { jwtVerify, SignJWT } from "jose";
import { db } from "../db/index.js";
import * as schema from "../db/schema.js";
import { eq } from "drizzle-orm";
import { resolveJwtSecret } from "@zebra/core/server";

// Centralize JWT secret resolution (enforces explicit secret in production)
export const SECRET_KEY = new TextEncoder().encode(
  resolveJwtSecret(process.env.JWT_SECRET, process.env.NODE_ENV),
);

export async function createToken(ownerId: string, tokenVersion = 0): Promise<string> {
  return new SignJWT({ sub: ownerId, type: "admin", ver: tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(SECRET_KEY);
}

export async function verifyToken(
  token: string,
): Promise<{ sub: string; iat: number; ver: number } | null> {
  try {
    const { payload } = await jwtVerify(token, SECRET_KEY);
    // Reject non-admin tokens (e.g. OAuth commenter session cookies)
    if (payload.type === "commenter") return null;
    if (!payload.sub || typeof payload.iat !== "number") return null;
    const ver = typeof payload.ver === "number" ? payload.ver : 0;
    return { sub: payload.sub, iat: payload.iat, ver };
  } catch {
    return null;
  }
}

export async function createCommenterToken(commenterId: string): Promise<string> {
  return new SignJWT({ sub: commenterId, type: "commenter" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(SECRET_KEY);
}

export async function verifyCommenterToken(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, SECRET_KEY);
    if (payload.type !== "commenter" || !payload.sub) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

// Threshold for sliding session renewal (24 hours)
const TOKEN_REFRESH_AGE_SEC = 24 * 60 * 60;

export function setAuthCookie(c: Context, token: string): void {
  setCookie(c, "zlog_token", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    maxAge: 7 * 24 * 60 * 60, // 7 days
    path: "/",
  });
}

export async function authMiddleware(c: Context, next: Next) {
  const token = getCookie(c, "zlog_token");
  if (!token) {
    return c.json({ error: "Authentication required." }, 401);
  }

  const result = await verifyToken(token);
  if (!result) {
    return c.json({ error: "Invalid token." }, 401);
  }

  const ownerRecord = db.select().from(schema.owner).where(eq(schema.owner.id, result.sub)).get();
  if (!ownerRecord) {
    return c.json({ error: "User not found." }, 401);
  }

  // Reject tokens issued prior to the latest password/email rotation
  if (result.ver !== ownerRecord.tokenVersion) {
    return c.json({ error: "Session invalidated. Please sign in again." }, 401);
  }

  c.set("owner", ownerRecord);
  c.set("ownerId", result.sub);

  // Prevent service workers and shared proxies from caching authenticated admin responses
  c.header("Cache-Control", "private, no-store");

  // Perform sliding JWT cookie renewal directly across all authenticated admin routes
  const tokenAge = Math.floor(Date.now() / 1000) - result.iat;
  if (tokenAge >= TOKEN_REFRESH_AGE_SEC) {
    c.set("shouldRefreshToken", true);
    const newToken = await createToken(ownerRecord.id, ownerRecord.tokenVersion);
    setAuthCookie(c, newToken);
  }

  await next();
}

export async function resolveValidAdmin(
  c: Context,
): Promise<typeof schema.owner.$inferSelect | null> {
  const token = getCookie(c, "zlog_token");
  if (!token) return null;
  const result = await verifyToken(token);
  if (!result) return null;
  const ownerRecord = db.select().from(schema.owner).where(eq(schema.owner.id, result.sub)).get();
  if (!ownerRecord) return null;
  if (result.ver !== ownerRecord.tokenVersion) return null;
  return ownerRecord;
}

export async function optionalAuthMiddleware(c: Context, next: Next) {
  const ownerRecord = await resolveValidAdmin(c);
  if (ownerRecord) {
    c.set("owner", ownerRecord);
    c.set("ownerId", ownerRecord.id);
    // Ensure admin-enriched responses (e.g. secret categories, Slack webhook) are never cached publicly
    c.header("Cache-Control", "private, no-store");
  }
  await next();
}
