import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { SignJWT } from "jose";
import { createApp } from "../app.js";
import { analyticsDb } from "../db/index.js";
import * as schema from "../db/schema.js";
import {
  seedTestAdmin,
  seedDefaultSettings,
  getAuthToken,
  cleanDb,
  type TestAdmin,
} from "./helpers.js";

import { SECRET_KEY } from "../middleware/auth.js";

describe("Auth API", () => {
  const app = createApp();
  let admin: TestAdmin;
  let token: string;

  beforeAll(async () => {
    cleanDb();
    admin = seedTestAdmin();
    seedDefaultSettings();
    token = await getAuthToken(admin.id);
  });

  beforeEach(() => {
    // Clear failed_logins between tests to avoid cross-test interference
    analyticsDb.delete(schema.failedLogins).run();
  });

  describe("POST /api/auth/login", () => {
    it("should return token cookie and owner on valid credentials", async () => {
      const res = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: admin.email, password: admin.password }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Set-Cookie")).toMatch(/zlog_token=/);
      const data = (await res.json()) as { owner: Record<string, unknown> };
      expect(data.owner).toBeDefined();
      expect(data.owner).not.toHaveProperty("passwordHash");
    });

    it("should return 401 for wrong email", async () => {
      const res = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "wrong@test.com", password: admin.password }),
      });
      expect(res.status).toBe(401);
    });

    it("should return 401 for wrong password", async () => {
      const res = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: admin.email, password: "wrongpassword" }),
      });
      expect(res.status).toBe(401);
    });

    it("should return 400 for missing fields", async () => {
      const res = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "" }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe("GET /api/auth/me", () => {
    it("should return owner data with valid token", async () => {
      const res = await app.request("/api/auth/me", {
        headers: { Cookie: `zlog_token=${token}` },
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as Record<string, unknown>;
      expect(data.email).toBe(admin.email);
      expect(data).not.toHaveProperty("passwordHash");
    });

    it("should return 401 without Authorization header", async () => {
      const res = await app.request("/api/auth/me");
      expect(res.status).toBe(401);
    });

    it("should return 401 with invalid token", async () => {
      const res = await app.request("/api/auth/me", {
        headers: { Cookie: "zlog_token=invalid-token-here" },
      });
      expect(res.status).toBe(401);
    });
  });

  describe("GET /api/auth/me — sliding session", () => {
    // Helper to create a token with a custom iat (issued-at) time
    async function createTokenWithAge(ownerId: string, ageSeconds: number): Promise<string> {
      const pastIat = Math.floor(Date.now() / 1000) - ageSeconds;
      return new SignJWT({ sub: ownerId, type: "admin" })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt(pastIat)
        .setExpirationTime("7d")
        .sign(SECRET_KEY);
    }

    it("should NOT include refreshedToken cookie for a fresh token (< 24h)", async () => {
      const freshToken = await getAuthToken(admin.id);
      const res = await app.request("/api/auth/me", {
        headers: { Cookie: `zlog_token=${freshToken}` },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Set-Cookie")).toBeNull();
    });

    it("should include refreshedToken cookie for an old token (> 24h)", async () => {
      const oldToken = await createTokenWithAge(admin.id, 25 * 60 * 60); // 25 hours
      const res = await app.request("/api/auth/me", {
        headers: { Cookie: `zlog_token=${oldToken}` },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Set-Cookie")).toMatch(/zlog_token=/);
    });

    it("should return a valid refreshed token that works for auth", async () => {
      const oldToken = await createTokenWithAge(admin.id, 25 * 60 * 60);
      const res = await app.request("/api/auth/me", {
        headers: { Cookie: `zlog_token=${oldToken}` },
      });
      const cookieHeader = res.headers.get("Set-Cookie");
      expect(cookieHeader).not.toBeNull();
      const match = cookieHeader?.match(/zlog_token=([^;]+)/);
      const newCookieVal = match?.[1] ?? "";

      // Use the refreshed token for another request
      const res2 = await app.request("/api/auth/me", {
        headers: { Cookie: `zlog_token=${newCookieVal}` },
      });
      expect(res2.status).toBe(200);
      // The refreshed token is fresh, so no refreshedToken cookie this time
      expect(res2.headers.get("Set-Cookie")).toBeNull();
    });
  });

  describe("Brute-force protection", () => {
    const loginWithWrongPassword = (ip = "192.168.1.100") =>
      app.request("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": ip,
        },
        body: JSON.stringify({ email: admin.email, password: "wrongpassword" }),
      });

    const loginWithCorrectPassword = (ip = "192.168.1.100") =>
      app.request("/api/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": ip,
        },
        body: JSON.stringify({ email: admin.email, password: admin.password }),
      });

    it("should return 429 after 5 failed attempts", async () => {
      // First 5 attempts should return 401
      for (let i = 0; i < 5; i++) {
        const res = await loginWithWrongPassword();
        expect(res.status).toBe(401);
      }

      // 6th attempt should be blocked
      const res = await loginWithWrongPassword();
      expect(res.status).toBe(429);
    });

    it("should block correct password during lockout", async () => {
      // Trigger lockout with 5 failures
      for (let i = 0; i < 5; i++) {
        await loginWithWrongPassword();
      }

      // Correct password should also be blocked
      const res = await loginWithCorrectPassword();
      expect(res.status).toBe(429);
    });

    it("should include retryAfter in 429 response", async () => {
      for (let i = 0; i < 5; i++) {
        await loginWithWrongPassword();
      }

      const res = await loginWithWrongPassword();
      expect(res.status).toBe(429);
      const data = (await res.json()) as { error: string; retryAfter: number };
      expect(data.retryAfter).toBeDefined();
      expect(typeof data.retryAfter).toBe("number");
      expect(data.retryAfter).toBeGreaterThan(0);
      expect(data.error).toMatch(/^Too many login attempts\. Try again in \d+/);
    });

    it("should not affect different IPs when TRUST_PROXY=true", async () => {
      const prevTrustProxy = process.env.TRUST_PROXY;
      try {
        process.env.TRUST_PROXY = "true";
        // Trigger lockout for one IP
        for (let i = 0; i < 5; i++) {
          await loginWithWrongPassword("10.0.0.1");
        }

        // Different IP should still work
        const res = await loginWithCorrectPassword("10.0.0.2");
        expect(res.status).toBe(200);
      } finally {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
    });

    it("should ignore spoofed X-Forwarded-For when TRUST_PROXY is disabled", async () => {
      const prevTrustProxy = process.env.TRUST_PROXY;
      try {
        process.env.TRUST_PROXY = "false";
        for (let i = 0; i < 5; i++) {
          await loginWithWrongPassword(`198.51.100.${i + 1}`);
        }
        // Rotating X-Forwarded-For cannot bypass lockout when proxy headers are untrusted
        const res = await loginWithWrongPassword("198.51.100.99");
        expect(res.status).toBe(429);
      } finally {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
    });
  });
});
