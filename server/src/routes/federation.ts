import crypto from "node:crypto";
import { Hono } from "hono";
import { db } from "../db/index.js";
import * as schema from "../db/schema.js";
import { eq, and, desc } from "drizzle-orm";
import { generateId } from "../lib/uuid.js";
import { authMiddleware } from "../middleware/auth.js";
import {
  fixRemoteUrl,
  fixRemoteContentUrls,
  validateRemoteUrl,
  safeOutboundFetch,
} from "../lib/remoteUrl.js";
import { federationService } from "../services/federation.js";
import { syncSubscription } from "../services/syncService.js";
import type { WebhookEvent } from "@zlog/shared";

const federationRoute = new Hono();
const SAFE_REMOTE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

function getMySiteUrl(): string {
  const ownerRecord = db.select().from(schema.owner).limit(1).get();
  return (ownerRecord?.siteUrl ?? process.env.SITE_URL ?? "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
}

function extractValidatedRemotePostId(remoteUri: string | null): string | null {
  if (!remoteUri) return null;
  const uriParts = remoteUri.split("/posts/");
  const candidate = uriParts.length > 1 ? uriParts[uriParts.length - 1] : null;
  if (!candidate || !SAFE_REMOTE_ID_REGEX.test(candidate)) return null;
  return candidate;
}

federationRoute.get("/info", (c) => {
  try {
    const info = federationService.getBlogInfo();
    return c.json(info);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Error" }, 404);
  }
});

federationRoute.get("/categories", (c) => {
  const categories = federationService.getPublicCategories();
  return c.json(categories);
});

// Default max posts per federation sync to prevent unbounded responses
federationRoute.get("/categories/:id/posts", (c) => {
  const categoryId = c.req.param("id");
  const since = c.req.query("since");
  const limitParam = c.req.query("limit");
  const subscriberUrl = c.req.header("X-Zlog-Subscriber-Url");

  try {
    const posts = federationService.getCategoryPosts(categoryId, subscriberUrl, since, limitParam);
    return c.json(posts);
  } catch (err) {
    if (err instanceof Error && err.message === "Category not found.") {
      return c.json({ error: err.message }, 404);
    }
    if (err instanceof Error && err.message === "ERR_SUBSCRIPTION_REVOKED") {
      return c.json({ error: err.message }, 403);
    }
    return c.json({ error: "Internal Server Error" }, 500);
  }
});

federationRoute.get("/posts/:id", (c) => {
  const id = c.req.param("id");
  try {
    const post = federationService.getPost(id);
    return c.json(post);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Error" }, 404);
  }
});

federationRoute.post("/posts/:id/view", async (c) => {
  const postId = c.req.param("id");
  const body = await c.req.json<{ visitorId?: string; subscriberUrl?: string }>().catch(() => null);

  if (!body?.visitorId || !body.subscriberUrl) {
    return c.json({ error: "Missing required fields." }, 400);
  }

  try {
    federationService.recordPostView(postId, body.visitorId, body.subscriberUrl);
    return c.json({ success: true });
  } catch (err) {
    if (err instanceof Error && err.message === "Unauthorized subscriber.") {
      return c.json({ error: err.message }, 403);
    }
    return c.json({ error: err instanceof Error ? err.message : "Error" }, 404);
  }
});

federationRoute.post("/subscribe", async (c) => {
  const body = await c.req
    .json<{
      categoryId?: string;
      subscriberUrl?: string;
      callbackUrl?: string;
      webhookSecret?: string;
    }>()
    .catch(() => null);
  if (!body?.categoryId || !body.subscriberUrl || !body.callbackUrl) {
    return c.json({ error: "Required fields are missing." }, 400);
  }

  try {
    const result = federationService.subscribe(
      body.categoryId,
      body.subscriberUrl,
      body.callbackUrl,
      body.webhookSecret,
    );
    return c.json(result, result.message.includes("registered") ? 201 : 200);
  } catch (err) {
    if (err instanceof Error && err.message === "Category not found.") {
      return c.json({ error: err.message }, 404);
    }
    if (err instanceof Error && err.message === "ERR_SUBSCRIBER_UNAUTHORIZED") {
      return c.json({ error: err.message }, 403);
    }
    return c.json({ error: err instanceof Error ? err.message : "Error" }, 400);
  }
});

federationRoute.post("/unsubscribe", async (c) => {
  const body = await c.req
    .json<{ categoryId?: string; subscriberUrl?: string; webhookSecret?: string }>()
    .catch(() => null);
  if (!body?.categoryId || !body.subscriberUrl) {
    return c.json({ error: "Required fields are missing." }, 400);
  }

  try {
    federationService.unsubscribe(body.categoryId, body.subscriberUrl, body.webhookSecret);
    return c.json({ message: "Subscription has been cancelled." });
  } catch (err) {
    if (err instanceof Error && err.message === "ERR_SUBSCRIBER_UNAUTHORIZED") {
      return c.json({ error: err.message }, 403);
    }
    return c.json({ error: err instanceof Error ? err.message : "Error" }, 404);
  }
});

federationRoute.post("/webhook", async (c) => {
  // Read raw body text so HMAC-SHA256 signature verification checks the exact transmitted payload
  const rawBody = await c.req.text();
  let body: Partial<WebhookEvent>;
  try {
    body = JSON.parse(rawBody) as Partial<WebhookEvent>;
  } catch {
    return c.json({ error: "Invalid JSON payload." }, 400);
  }

  try {
    const result = await federationService.handleWebhook(body, {
      rawBody,
      signature: c.req.header("X-Zlog-Signature"),
      timestamp: c.req.header("X-Zlog-Timestamp"),
    });
    return c.json(result);
  } catch (err) {
    if (err instanceof Error && err.message === "ERR_WEBHOOK_UNAUTHORIZED") {
      return c.json({ error: err.message }, 401);
    }
    if (err instanceof Error && err.message === "ERR_WEBHOOK_UNSUBSCRIBED") {
      return c.json({ error: err.message }, 403);
    }
    return c.json({ error: err instanceof Error ? err.message : "Error" }, 400);
  }
});

// Require admin authentication to prevent unauthorized subscription creation and SSRF
federationRoute.post("/local-subscribe", authMiddleware, async (c) => {
  const body = await c.req.json<{
    remoteSiteUrl: string;
    remoteCategoryId: string;
    remoteCategoryName?: string;
    remoteCategorySlug?: string;
    localCategorySlug: string;
  }>();

  if (!body.remoteSiteUrl || !body.remoteCategoryId || !body.localCategorySlug) {
    return c.json({ error: "Required fields are missing." }, 400);
  }

  const mySiteUrl = getMySiteUrl();
  // Strip trailing slashes consistently to avoid duplicate remote_blogs records
  const cleanRemoteSiteUrl = body.remoteSiteUrl.trim().replace(/\/+$/, "");

  try {
    validateRemoteUrl(cleanRemoteSiteUrl, mySiteUrl);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Invalid URL." }, 400);
  }

  // Find local category
  const localCat = db
    .select()
    .from(schema.categories)
    .where(eq(schema.categories.slug, body.localCategorySlug))
    .get();
  if (!localCat) return c.json({ error: "Local category not found." }, 404);

  // Find or create remoteBlog
  let remoteBlog = db
    .select()
    .from(schema.remoteBlogs)
    .where(eq(schema.remoteBlogs.siteUrl, cleanRemoteSiteUrl))
    .get();
  if (!remoteBlog) {
    const id = generateId();
    try {
      const infoRes = await safeOutboundFetch(
        `${cleanRemoteSiteUrl}/api/federation/info`,
        { signal: AbortSignal.timeout(10000) },
        mySiteUrl,
      );
      const info = (await infoRes.json()) as {
        displayName?: string;
        blogTitle?: string;
        avatarUrl?: string;
      };
      db.insert(schema.remoteBlogs)
        .values({
          id,
          siteUrl: cleanRemoteSiteUrl,
          displayName: info.displayName ?? null,
          blogTitle: info.blogTitle ?? null,
          avatarUrl: fixRemoteUrl(info.avatarUrl ?? null, cleanRemoteSiteUrl),
          createdAt: new Date().toISOString(),
        })
        .run();
    } catch {
      db.insert(schema.remoteBlogs)
        .values({ id, siteUrl: cleanRemoteSiteUrl, createdAt: new Date().toISOString() })
        .run();
    }
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    remoteBlog = db.select().from(schema.remoteBlogs).where(eq(schema.remoteBlogs.id, id)).get()!;
  }

  // Find or create remoteCategory
  let remoteCat = db
    .select()
    .from(schema.remoteCategories)
    .where(
      and(
        eq(schema.remoteCategories.remoteBlogId, remoteBlog.id),
        eq(schema.remoteCategories.remoteId, body.remoteCategoryId),
      ),
    )
    .get();
  if (!remoteCat) {
    const id = generateId();
    db.insert(schema.remoteCategories)
      .values({
        id,
        remoteBlogId: remoteBlog.id,
        remoteId: body.remoteCategoryId,
        name: body.remoteCategoryName ?? "Unknown",
        slug: body.remoteCategorySlug ?? "unknown",
        createdAt: new Date().toISOString(),
      })
      .run();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    remoteCat = db
      .select()
      .from(schema.remoteCategories)
      .where(eq(schema.remoteCategories.id, id))
      .get()!;
  }

  // Find or create categorySubscription
  const existingSub = db
    .select()
    .from(schema.categorySubscriptions)
    .where(
      and(
        eq(schema.categorySubscriptions.localCategoryId, localCat.id),
        eq(schema.categorySubscriptions.remoteCategoryId, remoteCat.id),
      ),
    )
    .get();

  const webhookSecret = existingSub?.webhookSecret ?? crypto.randomBytes(32).toString("hex");

  if (existingSub) {
    db.update(schema.categorySubscriptions)
      .set({ isActive: true, webhookSecret })
      .where(eq(schema.categorySubscriptions.id, existingSub.id))
      .run();
    // Restore localCategoryId for existing remotePosts
    db.update(schema.remotePosts)
      .set({ localCategoryId: localCat.id })
      .where(
        and(
          eq(schema.remotePosts.remoteCategoryId, remoteCat.id),
          eq(schema.remotePosts.remoteStatus, "published"),
        ),
      )
      .run();

    // Notify remote blog to reactivate webhook delivery with shared secret
    try {
      await safeOutboundFetch(
        `${cleanRemoteSiteUrl}/api/federation/subscribe`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            categoryId: body.remoteCategoryId,
            subscriberUrl: mySiteUrl,
            callbackUrl: `${mySiteUrl}/api/federation/webhook`,
            webhookSecret,
          }),
          signal: AbortSignal.timeout(10000),
        },
        mySiteUrl,
      );
    } catch {
      console.warn("⚠️ Failed to reactivate remote subscription (local subscription persisted)");
    }

    return c.json({
      message: "Subscription has been reactivated.",
      subscriptionId: existingSub.id,
    });
  }

  const subId = generateId();
  db.insert(schema.categorySubscriptions)
    .values({
      id: subId,
      localCategoryId: localCat.id,
      remoteCategoryId: remoteCat.id,
      webhookSecret,
      createdAt: new Date().toISOString(),
    })
    .run();

  // Register as subscriber on remote blog with HMAC shared secret (local subscription persists on failure)
  try {
    await safeOutboundFetch(
      `${cleanRemoteSiteUrl}/api/federation/subscribe`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categoryId: body.remoteCategoryId,
          subscriberUrl: mySiteUrl,
          callbackUrl: `${mySiteUrl}/api/federation/webhook`,
          webhookSecret,
        }),
        signal: AbortSignal.timeout(10000),
      },
      mySiteUrl,
    );
  } catch {
    console.warn(
      "⚠️ Failed to register as subscriber on remote blog (local subscription persisted)",
    );
  }

  return c.json({ message: "Local subscription registered.", subscriptionId: subId }, 201);
});

// ============ Local unsubscribe ============
// Require admin authentication for modifying local subscriptions
federationRoute.post("/local-unsubscribe", authMiddleware, async (c) => {
  const body = await c.req.json<{
    remoteSiteUrl: string;
    remoteCategoryId: string;
    localCategorySlug: string;
  }>();

  const cleanRemoteSiteUrl = body.remoteSiteUrl.trim().replace(/\/+$/, "");

  const localCat = db
    .select()
    .from(schema.categories)
    .where(eq(schema.categories.slug, body.localCategorySlug))
    .get();
  if (!localCat) return c.json({ error: "Local category not found." }, 404);

  const remoteBlog = db
    .select()
    .from(schema.remoteBlogs)
    .where(eq(schema.remoteBlogs.siteUrl, cleanRemoteSiteUrl))
    .get();
  if (!remoteBlog) return c.json({ error: "Remote blog not found." }, 404);

  const remoteCat = db
    .select()
    .from(schema.remoteCategories)
    .where(
      and(
        eq(schema.remoteCategories.remoteBlogId, remoteBlog.id),
        eq(schema.remoteCategories.remoteId, body.remoteCategoryId),
      ),
    )
    .get();
  if (!remoteCat) return c.json({ error: "Remote category not found." }, 404);

  const sub = db
    .select()
    .from(schema.categorySubscriptions)
    .where(
      and(
        eq(schema.categorySubscriptions.localCategoryId, localCat.id),
        eq(schema.categorySubscriptions.remoteCategoryId, remoteCat.id),
      ),
    )
    .get();
  if (!sub) return c.json({ error: "Subscription not found." }, 404);

  db.update(schema.categorySubscriptions)
    .set({ isActive: false })
    .where(eq(schema.categorySubscriptions.id, sub.id))
    .run();

  // Hide synced remote posts from the local category feed upon unsubscribe
  db.update(schema.remotePosts)
    .set({ localCategoryId: null })
    .where(
      and(
        eq(schema.remotePosts.remoteCategoryId, remoteCat.id),
        eq(schema.remotePosts.localCategoryId, localCat.id),
      ),
    )
    .run();

  // Notify remote blog to stop delivering webhooks
  const mySiteUrl = getMySiteUrl();
  try {
    await safeOutboundFetch(
      `${remoteBlog.siteUrl}/api/federation/unsubscribe`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categoryId: remoteCat.remoteId,
          subscriberUrl: mySiteUrl,
          ...(sub.webhookSecret ? { webhookSecret: sub.webhookSecret } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      },
      mySiteUrl,
    );
  } catch {
    console.warn("⚠️ Failed to notify remote blog of unsubscription");
  }

  return c.json({ message: "Local subscription cancelled." });
});

// ============ Remote post detail (real-time source status check) ============
federationRoute.get("/remote-posts/:id", async (c) => {
  const id = c.req.param("id");
  const rp = db.select().from(schema.remotePosts).where(eq(schema.remotePosts.id, id)).get();
  if (!rp) return c.json({ error: "Post not found." }, 404);

  const remoteBlog = db
    .select()
    .from(schema.remoteBlogs)
    .where(eq(schema.remoteBlogs.id, rp.remoteBlogId))
    .get();

  const remoteBlogInfo = remoteBlog
    ? {
        siteUrl: remoteBlog.siteUrl,
        displayName: remoteBlog.displayName,
        blogTitle: remoteBlog.blogTitle,
        avatarUrl: fixRemoteUrl(remoteBlog.avatarUrl, remoteBlog.siteUrl),
      }
    : null;

  // Check latest status from source blog via SSRF-hardened fetch
  if (remoteBlog && rp.remoteUri) {
    const remotePostId = extractValidatedRemotePostId(rp.remoteUri);
    if (remotePostId) {
      const mySiteUrl = getMySiteUrl();
      try {
        const res = await safeOutboundFetch(
          `${remoteBlog.siteUrl}/api/federation/posts/${remotePostId}`,
          { signal: AbortSignal.timeout(5000) },
          mySiteUrl,
        );
        const now = new Date().toISOString();
        if (res.status === 404) {
          // Source deleted → update local status
          db.update(schema.remotePosts)
            .set({ remoteStatus: "deleted", fetchedAt: now })
            .where(eq(schema.remotePosts.id, id))
            .run();
          return c.json({
            ...rp,
            remoteStatus: "deleted",
            remoteBlog: remoteBlogInfo,
          });
        } else if (res.ok) {
          const original = (await res.json()) as {
            title: string;
            slug: string;
            content: string;
            excerpt?: string | null;
            coverImage?: string | null;
            updatedAt: string;
          };
          // If source was updated, refresh local cache
          if (original.updatedAt > rp.remoteUpdatedAt) {
            const fixedContent = fixRemoteContentUrls(original.content, remoteBlog.siteUrl);
            const fixedCover = fixRemoteUrl(original.coverImage ?? null, remoteBlog.siteUrl);
            db.update(schema.remotePosts)
              .set({
                title: original.title,
                slug: original.slug,
                content: fixedContent,
                excerpt: original.excerpt ?? null,
                coverImage: fixedCover,
                remoteUpdatedAt: original.updatedAt,
                fetchedAt: now,
              })
              .where(eq(schema.remotePosts.id, id))
              .run();
            // Respond with refreshed data
            const updated = db
              .select()
              .from(schema.remotePosts)
              .where(eq(schema.remotePosts.id, id))
              .get();
            return c.json({
              ...updated,
              remoteBlog: remoteBlogInfo,
            });
          }
        }
        // For other statuses (502, timeout, etc.), return existing cache as-is
      } catch {
        // Return existing cache on network error
      }
    }
  }

  if (rp.remoteStatus !== "published") return c.json({ error: "Post not found." }, 404);

  return c.json({
    ...rp,
    remoteBlog: remoteBlogInfo,
  });
});

// ============ Proxy: fetch remote comments ============
federationRoute.get("/remote-posts/:id/comments", async (c) => {
  const id = c.req.param("id");
  const pageStr = c.req.query("page");
  const rp = db.select().from(schema.remotePosts).where(eq(schema.remotePosts.id, id)).get();
  if (!rp) return c.json({ error: "Post not found." }, 404);

  const remoteBlog = db
    .select()
    .from(schema.remoteBlogs)
    .where(eq(schema.remoteBlogs.id, rp.remoteBlogId))
    .get();

  if (!remoteBlog || !rp.remoteUri) {
    return c.json({ error: "Remote blog information missing." }, 404);
  }

  const remotePostId = extractValidatedRemotePostId(rp.remoteUri);
  if (!remotePostId) {
    return c.json({ error: "Invalid remote URI." }, 400);
  }

  try {
    const mySiteUrl = getMySiteUrl();
    const url = new URL(`${remoteBlog.siteUrl}/api/posts/${remotePostId}/comments`);
    if (pageStr) url.searchParams.set("page", pageStr);

    const res = await safeOutboundFetch(
      url.toString(),
      { signal: AbortSignal.timeout(5000) },
      mySiteUrl,
    );

    if (!res.ok) {
      return c.json({ error: `Remote server returned ${res.status}` }, 502);
    }

    const comments = await res.json();
    return c.json(comments);
  } catch {
    return c.json({ error: "Failed to fetch remote comments." }, 502);
  }
});

// ============ Admin: proxy fetch remote blog categories ============
federationRoute.get("/remote-categories", authMiddleware, async (c) => {
  const url = c.req.query("url");
  if (!url) return c.json({ error: "url parameter is required." }, 400);

  const mySiteUrl = getMySiteUrl();

  try {
    validateRemoteUrl(url, mySiteUrl);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Invalid URL." }, 400);
  }

  const normalized = url.replace(/\/+$/, "");
  try {
    const res = await safeOutboundFetch(
      `${normalized}/api/federation/categories`,
      {
        signal: AbortSignal.timeout(10000),
      },
      mySiteUrl,
    );
    if (!res.ok) return c.json({ error: `Remote server error: ${res.status}` }, 502);
    const cats = await res.json();
    return c.json(cats);
  } catch {
    return c.json({ error: "Failed to connect to remote server." }, 502);
  }
});

// ============ Admin: list my subscribed categories ============
federationRoute.get("/subscriptions", authMiddleware, (c) => {
  const subs = db
    .select({
      id: schema.categorySubscriptions.id,
      isActive: schema.categorySubscriptions.isActive,
      lastSyncedAt: schema.categorySubscriptions.lastSyncedAt,
      createdAt: schema.categorySubscriptions.createdAt,
      localCategoryId: schema.categorySubscriptions.localCategoryId,
      localCategoryName: schema.categories.name,
      localCategorySlug: schema.categories.slug,
      remoteCategoryId: schema.remoteCategories.id,
      remoteCategoryName: schema.remoteCategories.name,
      remoteCategoryRemoteId: schema.remoteCategories.remoteId,
      remoteBlogId: schema.remoteBlogs.id,
      remoteBlogSiteUrl: schema.remoteBlogs.siteUrl,
      remoteBlogTitle: schema.remoteBlogs.blogTitle,
      remoteBlogDisplayName: schema.remoteBlogs.displayName,
    })
    .from(schema.categorySubscriptions)
    .innerJoin(
      schema.categories,
      eq(schema.categorySubscriptions.localCategoryId, schema.categories.id),
    )
    .innerJoin(
      schema.remoteCategories,
      eq(schema.categorySubscriptions.remoteCategoryId, schema.remoteCategories.id),
    )
    .innerJoin(schema.remoteBlogs, eq(schema.remoteCategories.remoteBlogId, schema.remoteBlogs.id))
    .orderBy(desc(schema.categorySubscriptions.createdAt))
    .all();

  return c.json(subs);
});

// ============ Admin: manual sync subscription category ============
federationRoute.post("/subscriptions/:id/sync", authMiddleware, async (c) => {
  const id = c.req.param("id") ?? "";
  const sub = db
    .select()
    .from(schema.categorySubscriptions)
    .where(eq(schema.categorySubscriptions.id, id))
    .get();
  if (!sub) return c.json({ error: "Subscription not found." }, 404);

  try {
    // Delegate manual sync to syncService to share SSRF protection, transactions, and in-flight locks
    const synced = await syncSubscription(sub, { forceFullSync: true });
    const refreshed = db
      .select({ lastSyncedAt: schema.categorySubscriptions.lastSyncedAt })
      .from(schema.categorySubscriptions)
      .where(eq(schema.categorySubscriptions.id, id))
      .get();

    return c.json({
      message: `${synced} post(s) synced.`,
      syncedCount: synced,
      lastSyncedAt: refreshed?.lastSyncedAt ?? new Date().toISOString(),
    });
  } catch (err) {
    if (err instanceof Error && err.message === "ERR_SUBSCRIPTION_REVOKED") {
      return c.json({ error: "ERR_SUBSCRIPTION_REVOKED" }, 403);
    }
    console.error("❌ Manual sync failed:", err);
    return c.json({ error: "Failed to connect to remote server." }, 502);
  }
});

// ============ Admin: toggle subscription active/inactive ============
federationRoute.put("/subscriptions/:id/toggle", authMiddleware, (c) => {
  const id = c.req.param("id") ?? "";
  const existing = db
    .select()
    .from(schema.categorySubscriptions)
    .where(eq(schema.categorySubscriptions.id, id))
    .get();
  if (!existing) return c.json({ error: "Subscription not found." }, 404);
  const newActive = !existing.isActive;
  db.update(schema.categorySubscriptions)
    .set({ isActive: newActive })
    .where(eq(schema.categorySubscriptions.id, id))
    .run();
  if (!newActive) {
    // On deactivation, set localCategoryId to null in remotePosts to remove from listing
    db.update(schema.remotePosts)
      .set({ localCategoryId: null })
      .where(
        and(
          eq(schema.remotePosts.remoteCategoryId, existing.remoteCategoryId),
          eq(schema.remotePosts.localCategoryId, existing.localCategoryId),
        ),
      )
      .run();
  } else {
    // On activation, restore localCategoryId in remotePosts
    db.update(schema.remotePosts)
      .set({ localCategoryId: existing.localCategoryId })
      .where(
        and(
          eq(schema.remotePosts.remoteCategoryId, existing.remoteCategoryId),
          eq(schema.remotePosts.remoteStatus, "published"),
        ),
      )
      .run();
  }
  return c.json({
    message: newActive ? "Subscription activated." : "Subscription deactivated.",
    isActive: newActive,
  });
});

// ============ Admin: delete subscription ============
federationRoute.delete("/subscriptions/:id", authMiddleware, async (c) => {
  const id = c.req.param("id") ?? "";
  const existing = db
    .select()
    .from(schema.categorySubscriptions)
    .where(eq(schema.categorySubscriptions.id, id))
    .get();
  if (!existing) return c.json({ error: "Subscription not found." }, 404);

  const remoteCat = db
    .select()
    .from(schema.remoteCategories)
    .where(eq(schema.remoteCategories.id, existing.remoteCategoryId))
    .get();
  const remoteBlog = remoteCat
    ? db
        .select()
        .from(schema.remoteBlogs)
        .where(eq(schema.remoteBlogs.id, remoteCat.remoteBlogId))
        .get()
    : null;

  // Set localCategoryId to null in remotePosts
  db.update(schema.remotePosts)
    .set({ localCategoryId: null })
    .where(
      and(
        eq(schema.remotePosts.remoteCategoryId, existing.remoteCategoryId),
        eq(schema.remotePosts.localCategoryId, existing.localCategoryId),
      ),
    )
    .run();
  // Permanently delete subscription record
  db.delete(schema.categorySubscriptions).where(eq(schema.categorySubscriptions.id, id)).run();

  // Notify remote blog to deactivate outbound webhook delivery
  if (remoteCat && remoteBlog) {
    const mySiteUrl = getMySiteUrl();
    try {
      await safeOutboundFetch(
        `${remoteBlog.siteUrl}/api/federation/unsubscribe`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            categoryId: remoteCat.remoteId,
            subscriberUrl: mySiteUrl,
            ...(existing.webhookSecret ? { webhookSecret: existing.webhookSecret } : {}),
          }),
          signal: AbortSignal.timeout(10000),
        },
        mySiteUrl,
      );
    } catch {
      console.warn("⚠️ Failed to notify remote blog of subscription deletion");
    }
  }

  return c.json({ message: "Subscription deleted." });
});

// ============ Admin: list subscribers ============
federationRoute.get("/subscribers", authMiddleware, (c) => {
  const subs = db
    .select({
      id: schema.subscribers.id,
      categoryId: schema.subscribers.categoryId,
      categoryName: schema.categories.name,
      subscriberUrl: schema.subscribers.subscriberUrl,
      callbackUrl: schema.subscribers.callbackUrl,
      isActive: schema.subscribers.isActive,
      createdAt: schema.subscribers.createdAt,
    })
    .from(schema.subscribers)
    .leftJoin(schema.categories, eq(schema.subscribers.categoryId, schema.categories.id))
    .orderBy(desc(schema.subscribers.createdAt))
    .all();

  return c.json(subs);
});

// ============ Admin: delete subscriber ============
federationRoute.delete("/subscribers/:id", authMiddleware, (c) => {
  const id = c.req.param("id") ?? "";
  const existing = db.select().from(schema.subscribers).where(eq(schema.subscribers.id, id)).get();
  if (!existing) return c.json({ error: "Subscription not found." }, 404);
  db.delete(schema.subscribers).where(eq(schema.subscribers.id, id)).run();
  return c.json({ message: "Subscriber deleted." });
});

export default federationRoute;
