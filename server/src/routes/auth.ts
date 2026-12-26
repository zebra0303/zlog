import { Hono } from "hono";
import { deleteCookie } from "hono/cookie";
import { db, analyticsDb } from "../db/index.js";
import * as schema from "../db/schema.js";
import { eq, and, gte, lt } from "drizzle-orm";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { createToken, authMiddleware, setAuthCookie } from "../middleware/auth.js";
import { generateId } from "../lib/uuid.js";
import { getClientIp } from "../lib/clientIp.js";
import type { AppVariables } from "../types/env.js";

// Precomputed dummy scrypt hash used to equalize login response timing when email is not found
const DUMMY_SCRYPT_HASH = hashPassword("zlog-dummy-timing-equalizer-secret");
const MAX_PASSWORD_LENGTH = 128;

function getLockoutSeconds(failCount: number): number {
  if (failCount >= 20) return 900; // 15 minutes
  if (failCount >= 10) return 300; // 5 minutes
  if (failCount >= 5) return 30; // 30 seconds
  return 0;
}

const auth = new Hono<{ Variables: AppVariables }>();

auth.post("/login", async (c) => {
  const body = await c.req.json<{ email?: unknown; password?: unknown }>().catch(() => null);
  const email = body?.email;
  const password = body?.password;

  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
    return c.json({ error: "Email and password are required." }, 400);
  }
  // Cap password length to prevent CPU DoS via scrypt on multi-MB inputs
  if (password.length > MAX_PASSWORD_LENGTH) {
    return c.json({ error: "Password exceeds maximum length." }, 400);
  }

  const normalizedEmail = email.trim();
  const ip = getClientIp(c);
  const now = new Date();

  // Clean up records older than 24 hours
  const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  analyticsDb
    .delete(schema.failedLogins)
    .where(lt(schema.failedLogins.attemptedAt, oneDayAgo))
    .run();

  // Count failures in the last 15 minutes for this IP
  const fifteenMinAgo = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
  const recentFailures = analyticsDb
    .select()
    .from(schema.failedLogins)
    .where(
      and(
        eq(schema.failedLogins.ipAddress, ip),
        gte(schema.failedLogins.attemptedAt, fifteenMinAgo),
      ),
    )
    .all();

  const failCount = recentFailures.length;
  const lockoutSeconds = getLockoutSeconds(failCount);

  if (lockoutSeconds > 0 && failCount > 0) {
    // Find the most recent failure
    const lastFailure = recentFailures.reduce((latest, record) =>
      record.attemptedAt > latest.attemptedAt ? record : latest,
    );
    const lockoutEnd = new Date(
      new Date(lastFailure.attemptedAt).getTime() + lockoutSeconds * 1000,
    );

    if (now < lockoutEnd) {
      const retryAfter = Math.ceil((lockoutEnd.getTime() - now.getTime()) / 1000);
      const minutes = Math.floor(retryAfter / 60);
      const seconds = retryAfter % 60;
      const timeStr = minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
      return c.json(
        {
          error: `Too many login attempts. Try again in ${timeStr}.`,
          retryAfter,
        },
        429,
      );
    }
  }

  const ownerRecord = db
    .select()
    .from(schema.owner)
    .where(eq(schema.owner.email, normalizedEmail))
    .get();

  if (!ownerRecord) {
    // Perform dummy scrypt verification so unknown-email timing matches wrong-password timing
    verifyPassword(password, DUMMY_SCRYPT_HASH);
    analyticsDb
      .insert(schema.failedLogins)
      .values({
        id: generateId(),
        ipAddress: ip,
        attemptedEmail: normalizedEmail,
        attemptedAt: now.toISOString(),
      })
      .run();
    return c.json({ error: "Invalid email or password." }, 401);
  }

  const valid = verifyPassword(password, ownerRecord.passwordHash);
  if (!valid) {
    analyticsDb
      .insert(schema.failedLogins)
      .values({
        id: generateId(),
        ipAddress: ip,
        attemptedEmail: normalizedEmail,
        attemptedAt: now.toISOString(),
      })
      .run();
    return c.json({ error: "Invalid email or password." }, 401);
  }

  // Automatically upgrade legacy SHA-512 password hashes to scrypt on successful login
  if (!ownerRecord.passwordHash.startsWith("scrypt:")) {
    db.update(schema.owner)
      .set({ passwordHash: hashPassword(password), updatedAt: now.toISOString() })
      .where(eq(schema.owner.id, ownerRecord.id))
      .run();
  }

  // Successful login: clear all failure records for this IP
  analyticsDb.delete(schema.failedLogins).where(eq(schema.failedLogins.ipAddress, ip)).run();

  const token = await createToken(ownerRecord.id, ownerRecord.tokenVersion);
  setAuthCookie(c, token);

  const { passwordHash: _, ...ownerData } = ownerRecord;
  return c.json({ owner: ownerData });
});

auth.post("/logout", (c) => {
  deleteCookie(c, "zlog_token", { path: "/" });
  return c.json({ success: true });
});

auth.get("/me", authMiddleware, (c) => {
  const ownerRecord = c.get("owner");
  const { passwordHash: _, ...ownerData } = ownerRecord;
  return c.json(ownerData);
});

export default auth;
