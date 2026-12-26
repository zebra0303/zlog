import { describe, it, expect, beforeEach, beforeAll } from "vitest";
import { createApp } from "../app.js";
import { analyticsDb } from "../db/index.js";
import * as analyticsSchema from "../db/schema/analytics.js";
import { seedTestAdmin, getAuthToken, cleanDb } from "./helpers.js";

describe("Analytics API", () => {
  const app = createApp();
  let adminId: string;
  let token: string;

  beforeAll(async () => {
    cleanDb();
    const admin = seedTestAdmin();
    adminId = admin.id;
    token = await getAuthToken(adminId);
  });

  beforeEach(() => {
    analyticsDb.delete(analyticsSchema.visitorLogs).run();
  });

  it("should record a visit for anonymous user and respect TRUST_PROXY", async () => {
    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      // With TRUST_PROXY=true, extractClientIp reads forwarded IP header
      process.env.TRUST_PROXY = "true";
      const res = await app.request("/api/analytics/visit", {
        method: "POST",
        headers: {
          "User-Agent": "Mozilla/5.0 (Test)",
          "X-Forwarded-For": "1.2.3.4",
        },
      });

      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual({ counted: true });

      // Check DB
      const log = analyticsDb.select().from(analyticsSchema.visitorLogs).get();
      expect(log).toBeDefined();
      expect(log?.ip).toBe("1.2.3.4");

      // With TRUST_PROXY disabled, spoofed X-Forwarded-For must be ignored
      analyticsDb.delete(analyticsSchema.visitorLogs).run();
      process.env.TRUST_PROXY = "false";
      const resUntrusted = await app.request("/api/analytics/visit", {
        method: "POST",
        headers: {
          "User-Agent": "Mozilla/5.0 (Test)",
          "X-Forwarded-For": "5.6.7.8",
        },
      });
      expect(resUntrusted.status).toBe(200);
      const untrustedLog = analyticsDb.select().from(analyticsSchema.visitorLogs).get();
      expect(untrustedLog?.ip).toBeNull();
    } finally {
      process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it("should not count visit if cookie exists", async () => {
    // 1. First visit
    const res1 = await app.request("/api/analytics/visit", {
      method: "POST",
    });
    expect(res1.status).toBe(200);
    const cookie = res1.headers.get("Set-Cookie");
    expect(cookie).toContain("zlog_visited_today=true");

    // 2. Second visit with cookie
    const res2 = await app.request("/api/analytics/visit", {
      method: "POST",
      headers: { Cookie: cookie ?? "" },
    });
    expect(res2.status).toBe(200);
    const data = await res2.json();
    expect(data).toEqual({ counted: false, reason: "already_visited" });
  });

  it("should not count visit for admin", async () => {
    const res = await app.request("/api/analytics/visit", {
      method: "POST",
      headers: { Cookie: `zlog_token=${token}` },
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toEqual({ counted: false, reason: "is_admin" });

    const log = analyticsDb.select().from(analyticsSchema.visitorLogs).get();
    expect(log).toBeUndefined(); // No row created
  });

  it("should return visitor stats for admin", async () => {
    // Generate some data
    await app.request("/api/analytics/visit", { method: "POST" });

    const res = await app.request("/api/analytics/visitors", {
      headers: { Cookie: `zlog_token=${token}` },
    });

    expect(res.status).toBe(200);
    const data = (await res.json()) as { count: number; recent: unknown[] };
    expect(data.count).toBe(1);
    expect(data.recent).toHaveLength(1);
  });

  it("should block non-admin from viewing stats", async () => {
    const res = await app.request("/api/analytics/visitors");
    expect(res.status).toBe(401);
  });
});
