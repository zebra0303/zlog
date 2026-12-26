import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { createApp } from "../app.js";
import { db, analyticsDb } from "../db/index.js";
import * as schema from "../db/schema.js";
import * as analyticsSchema from "../db/schema/analytics.js";
import {
  seedTestAdmin,
  seedDefaultSettings,
  createTestCategory,
  createTestRemoteBlog,
  createTestRemotePost,
  createTestPost,
  cleanDb,
} from "./helpers.js";
import { eq } from "drizzle-orm";
import { signWebhookPayload } from "../lib/webhookAuth.js";

// Unmock syncService to test real implementation
vi.unmock("../services/syncService.js");
// We need to re-import it after unmocking
const { syncSubscription } = await import("../services/syncService.js");

describe("Federation & Sync Security", () => {
  const app = createApp();

  beforeAll(() => {
    cleanDb();
    seedTestAdmin();
    seedDefaultSettings();
  });

  beforeEach(() => {
    cleanDb();
    seedTestAdmin();
    seedDefaultSettings();
    vi.restoreAllMocks();
  });

  describe("GET /api/federation/info", () => {
    it("should return blog metadata", async () => {
      const res = await app.request("/api/federation/info");
      expect(res.status).toBe(200);
      const data = (await res.json()) as Record<string, unknown>;
      expect(data.siteUrl).toBeDefined();
      expect(data.displayName).toBeDefined();
      expect(data.blogTitle).toBeDefined();
      expect(data.blogHandle).toBeDefined();
    });
  });

  describe("GET /api/federation/categories", () => {
    it("should return only public categories", async () => {
      createTestCategory({ name: "Public Cat", slug: "public-cat-fed", isPublic: true });
      createTestCategory({ name: "Secret Cat", slug: "secret-cat-fed", isPublic: false });

      const res = await app.request("/api/federation/categories");
      expect(res.status).toBe(200);
      const data = (await res.json()) as { name: string }[];
      const names = data.map((c) => c.name);
      expect(names).toContain("Public Cat");
      expect(names).not.toContain("Secret Cat");
    });
  });

  describe("GET /api/federation/posts/:id", () => {
    it("should return a published post with resolved URLs", async () => {
      const cat = createTestCategory();
      const post = createTestPost({ categoryId: cat.id, status: "published" });

      const res = await app.request(`/api/federation/posts/${post.id}`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as Record<string, unknown>;
      expect(data.id).toBe(post.id);
      expect(data.title).toBe(post.title);
      expect(data.uri).toBeDefined();
      expect(data.author).toBeDefined();
    });

    it("should return 404 for draft post", async () => {
      const cat = createTestCategory();
      const post = createTestPost({ categoryId: cat.id, status: "draft" });

      const res = await app.request(`/api/federation/posts/${post.id}`);
      expect(res.status).toBe(404);
    });

    it("should return 404 for non-existent post", async () => {
      const res = await app.request("/api/federation/posts/non-existent-id");
      expect(res.status).toBe(404);
    });
  });

  describe("POST /api/federation/unsubscribe", () => {
    it("should deactivate an existing subscription", async () => {
      const cat = createTestCategory();
      const subUrl = "https://unsub-test.com";

      db.insert(schema.subscribers)
        .values({
          id: "sub-unsub-1",
          categoryId: cat.id,
          subscriberUrl: subUrl,
          callbackUrl: `${subUrl}/webhook`,
          isActive: true,
          createdAt: new Date().toISOString(),
        })
        .run();

      const res = await app.request("/api/federation/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId: cat.id, subscriberUrl: subUrl }),
      });
      expect(res.status).toBe(200);

      const sub = db
        .select()
        .from(schema.subscribers)
        .where(eq(schema.subscribers.id, "sub-unsub-1"))
        .get();
      expect(sub?.isActive).toBe(false);
    });

    it("should return 404 when subscription does not exist", async () => {
      const res = await app.request("/api/federation/unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categoryId: "non-existent",
          subscriberUrl: "https://nobody.com",
        }),
      });
      expect(res.status).toBe(404);
    });
  });

  describe("POST /api/federation/webhook", () => {
    let fetchSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      // Return matching post ID for legacy live-verification callback against subscribed remote source
      fetchSpy = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            id: "remote-post-wh-1",
            displayName: "Remote Author",
            blogTitle: "Remote Blog",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      vi.stubGlobal("fetch", fetchSpy);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("should reject webhook with missing fields", async () => {
      const res = await app.request("/api/federation/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: "post.published" }), // missing post, categoryId, siteUrl
      });
      expect(res.status).toBe(400);
    });

    it("should accept a valid post.published webhook and store remote post", async () => {
      const localCat = createTestCategory();
      const remoteSiteUrl = "https://remote-webhook-test.example.com";

      // Create remote blog + category + subscription so the webhook can map to localCat
      const rb = createTestRemoteBlog({ siteUrl: remoteSiteUrl });
      const rcId = "rc-wh-1";
      db.insert(schema.remoteCategories)
        .values({
          id: rcId,
          remoteBlogId: rb.id,
          remoteId: "remote-cat-wh",
          name: "WH Category",
          slug: "wh-category",
          createdAt: new Date().toISOString(),
        })
        .run();
      db.insert(schema.categorySubscriptions)
        .values({
          id: "sub-wh-1",
          localCategoryId: localCat.id,
          remoteCategoryId: rcId,
          isActive: true,
          createdAt: new Date().toISOString(),
        })
        .run();

      const res = await app.request("/api/federation/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "post.published",
          post: {
            id: "remote-post-wh-1",
            title: "Webhook Post",
            slug: "webhook-post",
            content: "# Hello from webhook",
            excerpt: "Hello from webhook",
            status: "published",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          categoryId: "remote-cat-wh",
          siteUrl: remoteSiteUrl,
        }),
      });
      expect(res.status).toBe(200);

      // Verify the remote post was stored
      const stored = db
        .select()
        .from(schema.remotePosts)
        .where(eq(schema.remotePosts.remoteUri, `${remoteSiteUrl}/posts/remote-post-wh-1`))
        .get();
      expect(stored).toBeDefined();
      expect(stored?.title).toBe("Webhook Post");
      expect(stored?.localCategoryId).toBe(localCat.id);
    });

    it("should reject unauthenticated/unsubscribed webhooks with 403 and never auto-create records", async () => {
      const rogueSite = "https://spoofed-blog.example.com";
      const res = await app.request("/api/federation/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "post.published",
          post: {
            id: "spoof-1",
            title: "Spoofed",
            slug: "spoofed",
            content: "Injected content",
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          categoryId: "unknown-cat",
          siteUrl: rogueSite,
        }),
      });
      expect(res.status).toBe(403);

      // Must never create remote_blogs or remote_posts for unsubscribed origins
      const rogueBlog = db
        .select()
        .from(schema.remoteBlogs)
        .where(eq(schema.remoteBlogs.siteUrl, rogueSite))
        .get();
      expect(rogueBlog).toBeUndefined();
    });

    it("should enforce HMAC-SHA256 webhook signature and handle post.unpublished via soft status", async () => {
      const localCat = createTestCategory();
      const remoteSiteUrl = "https://hmac-peer.example.com";
      const secret = "a".repeat(64);
      const rb = createTestRemoteBlog({ siteUrl: remoteSiteUrl });
      const rcId = "rc-hmac-1";

      db.insert(schema.remoteCategories)
        .values({
          id: rcId,
          remoteBlogId: rb.id,
          remoteId: "remote-cat-hmac",
          name: "HMAC Category",
          slug: "hmac-category",
          createdAt: new Date().toISOString(),
        })
        .run();
      db.insert(schema.categorySubscriptions)
        .values({
          id: "sub-hmac-1",
          localCategoryId: localCat.id,
          remoteCategoryId: rcId,
          isActive: true,
          webhookSecret: secret,
          createdAt: new Date().toISOString(),
        })
        .run();

      const payloadObj = {
        event: "post.published" as const,
        post: {
          id: "hmac-post-1",
          title: "Signed Post",
          slug: "signed-post",
          content: "Verified body",
          excerpt: "Verified",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        categoryId: "remote-cat-hmac",
        siteUrl: remoteSiteUrl,
      };
      const rawBody = JSON.stringify(payloadObj);

      // 1. Missing signature -> 401
      const unsignedRes = await app.request("/api/federation/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: rawBody,
      });
      expect(unsignedRes.status).toBe(401);

      // 2. Expired timestamp (> 5 min) -> 401
      const expiredTs = String(Math.floor(Date.now() / 1000) - 600);
      const expiredRes = await app.request("/api/federation/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Zlog-Timestamp": expiredTs,
          "X-Zlog-Signature": signWebhookPayload(rawBody, expiredTs, secret),
        },
        body: rawBody,
      });
      expect(expiredRes.status).toBe(401);

      // 3. Valid signature -> 200
      const nowTs = String(Math.floor(Date.now() / 1000));
      const validRes = await app.request("/api/federation/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Zlog-Timestamp": nowTs,
          "X-Zlog-Signature": signWebhookPayload(rawBody, nowTs, secret),
        },
        body: rawBody,
      });
      expect(validRes.status).toBe(200);

      // 4. post.unpublished -> soft-marks remoteStatus = "deleted" (preserves row)
      const unpubBody = JSON.stringify({ ...payloadObj, event: "post.unpublished" });
      const unpubRes = await app.request("/api/federation/webhook", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Zlog-Timestamp": nowTs,
          "X-Zlog-Signature": signWebhookPayload(unpubBody, nowTs, secret),
        },
        body: unpubBody,
      });
      expect(unpubRes.status).toBe(200);

      const stored = db
        .select()
        .from(schema.remotePosts)
        .where(eq(schema.remotePosts.remoteUri, `${remoteSiteUrl}/posts/hmac-post-1`))
        .get();
      expect(stored).toBeDefined();
      expect(stored?.remoteStatus).toBe("deleted");
    });
  });

  describe("Secret category isolation in federation endpoints", () => {
    it("should return 404 for secret category posts feed and single post endpoint", async () => {
      const secretCat = createTestCategory({
        name: "Private Notes",
        slug: "private-notes",
        isPublic: false,
      });
      const secretPost = createTestPost({
        categoryId: secretCat.id,
        title: "Top Secret",
        slug: "top-secret",
        status: "published",
      });

      const feedRes = await app.request(`/api/federation/categories/${secretCat.id}/posts`);
      expect(feedRes.status).toBe(404);

      const postRes = await app.request(`/api/federation/posts/${secretPost.id}`);
      expect(postRes.status).toBe(404);
    });
  });

  describe("Provider Side: Subscriber Validation", () => {
    it("should allow request when no identification header is provided (Public mode)", async () => {
      const cat = createTestCategory();
      const res = await app.request(`/api/federation/categories/${cat.id}/posts`);
      expect(res.status).toBe(200);
    });

    it("should allow request when a valid subscriber URL is provided in header", async () => {
      const cat = createTestCategory();
      const subUrl = "https://friend-blog.com";

      db.insert(schema.subscribers)
        .values({
          id: "sub-1",
          categoryId: cat.id,
          subscriberUrl: subUrl,
          callbackUrl: `${subUrl}/api/webhook`,
          isActive: true,
          createdAt: new Date().toISOString(),
        })
        .run();

      const res = await app.request(`/api/federation/categories/${cat.id}/posts`, {
        headers: { "X-Zlog-Subscriber-Url": subUrl },
      });
      expect(res.status).toBe(200);
    });

    it("should return 403 when subscriber is revoked (trailing slash normalization check)", async () => {
      const cat = createTestCategory();
      const subUrl = "https://former-friend.com";

      db.insert(schema.subscribers)
        .values({
          id: "sub-2",
          categoryId: cat.id,
          subscriberUrl: subUrl, // No slash in DB
          callbackUrl: `${subUrl}/api/webhook`,
          isActive: false,
          createdAt: new Date().toISOString(),
        })
        .run();

      const res = await app.request(`/api/federation/categories/${cat.id}/posts`, {
        headers: { "X-Zlog-Subscriber-Url": `${subUrl}/` }, // Slash in header
      });
      expect(res.status).toBe(403);
      const data = (await res.json()) as { error: string };
      expect(data.error).toBe("ERR_SUBSCRIPTION_REVOKED");
    });
  });

  describe("Provider Side: Slack Notification", () => {
    let fetchSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      fetchSpy = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
      vi.stubGlobal("fetch", fetchSpy);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("should send a slack notification when someone subscribes", async () => {
      const cat = createTestCategory();
      db.insert(schema.siteSettings)
        .values({
          id: "slack-webhook",
          key: "notification_slack_webhook",
          value: "https://hooks.slack.com/services/test",
          updatedAt: new Date().toISOString(),
        })
        .onConflictDoUpdate({
          target: schema.siteSettings.key,
          set: { value: "https://hooks.slack.com/services/test" },
        })
        .run();

      const res = await app.request("/api/federation/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categoryId: cat.id,
          subscriberUrl: "https://subscriber.com",
          callbackUrl: "https://subscriber.com/webhook",
        }),
      });

      expect(res.status).toBe(201);

      await new Promise((r) => setTimeout(r, 50));

      const slackCall = fetchSpy.mock.calls.find(([url]) => {
        try {
          const parsed = new URL(typeof url === "string" ? url : "");
          return parsed.hostname === "hooks.slack.com";
        } catch {
          return false;
        }
      });
      expect(slackCall).toBeDefined();
      if (!slackCall) throw new Error("Expected Slack call not found");
      const callOpts = slackCall[1] as { body: string };
      const body = JSON.parse(callOpts.body) as { text: string };
      expect(body.text).toContain("🤝 새 Federation 구독자 알림");
      expect(body.text).toContain(cat.name);
      expect(body.text).toContain("https://subscriber.com");
    });
  });

  describe("Provider Side: Post View Count Tracking", () => {
    it("should increment view count and log visit for active subscriber", async () => {
      const cat = createTestCategory();
      const post = createTestPost({ categoryId: cat.id, status: "published" });

      const subUrl = "https://reader-blog.com";
      db.insert(schema.subscribers)
        .values({
          id: "sub-view-1",
          categoryId: cat.id,
          subscriberUrl: subUrl,
          callbackUrl: `${subUrl}/webhook`,
          isActive: true,
          createdAt: new Date().toISOString(),
        })
        .run();

      const res = await app.request(`/api/federation/posts/${post.id}/view`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          visitorId: "visitor-uuid-123",
          subscriberUrl: subUrl,
        }),
      });

      expect(res.status).toBe(200);
      const data = (await res.json()) as { success: boolean };
      expect(data.success).toBe(true);

      const updatedPost = db.select().from(schema.posts).where(eq(schema.posts.id, post.id)).get();
      expect(updatedPost?.viewCount).toBe(1);

      const logs = analyticsDb
        .select()
        .from(analyticsSchema.postAccessLogs)
        .where(eq(analyticsSchema.postAccessLogs.postId, post.id))
        .all();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.referer).toBe(subUrl);
      expect(logs[0]?.userAgent).toBe("visitor-uuid-123");
    });

    it("should prevent duplicate view count increments within 24h", async () => {
      const cat = createTestCategory();
      const post = createTestPost({ categoryId: cat.id, status: "published" });

      const subUrl = "https://reader-blog.com";
      db.insert(schema.subscribers)
        .values({
          id: "sub-view-2",
          categoryId: cat.id,
          subscriberUrl: subUrl,
          callbackUrl: `${subUrl}/webhook`,
          isActive: true,
          createdAt: new Date().toISOString(),
        })
        .run();

      // First view
      await app.request(`/api/federation/posts/${post.id}/view`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitorId: "visitor-uuid-dup", subscriberUrl: subUrl }),
      });

      // Second view (duplicate)
      const res2 = await app.request(`/api/federation/posts/${post.id}/view`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visitorId: "visitor-uuid-dup", subscriberUrl: subUrl }),
      });

      expect(res2.status).toBe(200);

      const updatedPost = db.select().from(schema.posts).where(eq(schema.posts.id, post.id)).get();
      expect(updatedPost?.viewCount).toBe(1); // Still 1

      const logs = analyticsDb
        .select()
        .from(analyticsSchema.postAccessLogs)
        .where(eq(analyticsSchema.postAccessLogs.postId, post.id))
        .all();
      expect(logs).toHaveLength(1); // Still 1
    });

    it("should return 403 for unauthorized subscriber", async () => {
      const cat = createTestCategory();
      const post = createTestPost({ categoryId: cat.id, status: "published" });

      const res = await app.request(`/api/federation/posts/${post.id}/view`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          visitorId: "visitor-uuid-456",
          subscriberUrl: "https://unknown-blog.com",
        }),
      });

      expect(res.status).toBe(403);
    });
  });

  describe("Pull Side: Sync Revocation Handling", () => {
    it("should deactivate local subscription and mark posts unreachable on 403 response", async () => {
      const localCat = createTestCategory();
      const rb = createTestRemoteBlog({ siteUrl: "https://remote.com" });
      const rcId = "rc-1";
      db.insert(schema.remoteCategories)
        .values({
          id: rcId,
          remoteBlogId: rb.id,
          remoteId: "remote-cat-id",
          name: "Remote Cat",
          slug: "remote-cat",
          createdAt: new Date().toISOString(),
        })
        .run();

      const subId = "sub-local-1";
      db.insert(schema.categorySubscriptions)
        .values({
          id: subId,
          localCategoryId: localCat.id,
          remoteCategoryId: rcId,
          isActive: true,
          createdAt: new Date().toISOString(),
        })
        .run();

      const post = createTestRemotePost(rb.id, localCat.id, { remoteCategoryId: rcId });

      // Mock fetch to return 403
      const mockFetch = vi.fn().mockResolvedValue({
        status: 403,
        ok: false,
        json: () => Promise.resolve({ error: "ERR_SUBSCRIPTION_REVOKED" }),
      });
      vi.stubGlobal("fetch", mockFetch);

      const subRecord = db
        .select()
        .from(schema.categorySubscriptions)
        .where(eq(schema.categorySubscriptions.id, subId))
        .get();

      expect(subRecord).toBeDefined();
      if (subRecord) {
        await expect(syncSubscription(subRecord)).rejects.toThrow("ERR_SUBSCRIPTION_REVOKED");
      }

      const updatedSub = db
        .select()
        .from(schema.categorySubscriptions)
        .where(eq(schema.categorySubscriptions.id, subId))
        .get();
      expect(updatedSub?.isActive).toBe(false);

      const updatedPost = db
        .select()
        .from(schema.remotePosts)
        .where(eq(schema.remotePosts.id, post.id))
        .get();
      expect(updatedPost?.remoteStatus).toBe("unreachable");
    });
  });

  describe("Proxy: Remote Comments", () => {
    it("should fetch comments from remote blog", async () => {
      const cat = createTestCategory();
      const rb = createTestRemoteBlog({ siteUrl: "https://remote-blog.com" });
      const post = createTestRemotePost(rb.id, cat.id, {
        remoteUri: "https://remote-blog.com/posts/original-123",
      });

      // Mock fetch
      const mockComments = { items: [{ id: "rc-1", content: "Remote Comment" }] };
      const fetchSpy = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(mockComments), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      vi.stubGlobal("fetch", fetchSpy);

      const res = await app.request(`/api/federation/remote-posts/${post.id}/comments?page=2`);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data).toEqual(mockComments);

      // Verify fetch call
      expect(fetchSpy).toHaveBeenCalled();
      const firstCall = fetchSpy.mock.calls[0];
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (!firstCall) throw new Error("fetchSpy was not called");
      const callUrl = firstCall[0] as string;
      expect(callUrl).toContain("https://remote-blog.com/api/posts/original-123/comments");
      expect(callUrl).toContain("page=2");
    });

    it("should return 502 when remote blog fetch fails", async () => {
      const cat = createTestCategory();
      const rb = createTestRemoteBlog();
      const post = createTestRemotePost(rb.id, cat.id);

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("error", { status: 500 })));

      const res = await app.request(`/api/federation/remote-posts/${post.id}/comments`);
      expect(res.status).toBe(502);
    });
  });

  describe("Admin-only local subscription routes", () => {
    it("should reject unauthenticated POST /api/federation/local-subscribe with 401", async () => {
      const cat = createTestCategory();
      const res = await app.request("/api/federation/local-subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          localCategoryId: cat.id,
          remoteSiteUrl: "https://example.com",
          remoteCategoryId: "rc-1",
          remoteCategoryName: "Remote",
          remoteCategorySlug: "remote",
        }),
      });
      expect(res.status).toBe(401);
    });

    it("should reject unauthenticated POST /api/federation/local-unsubscribe with 401", async () => {
      const res = await app.request("/api/federation/local-unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscriptionId: "sub-1" }),
      });
      expect(res.status).toBe(401);
    });
  });
});
