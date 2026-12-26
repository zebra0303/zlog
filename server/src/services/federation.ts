import { db, analyticsDb } from "../db/index.js";
import * as schema from "../db/schema.js";
import * as analyticsSchema from "../db/schema/analytics.js";
import { eq, and, desc, gt, sql } from "drizzle-orm";
import { generateId } from "../lib/uuid.js";
import {
  fixRemoteUrl,
  fixRemoteContentUrls,
  validateRemoteUrl,
  safeOutboundFetch,
} from "../lib/remoteUrl.js";
import { sendSafeSlackWebhook } from "../lib/slack.js";
import { verifyWebhookSignature, constantTimeSecretMatch } from "../lib/webhookAuth.js";
import type { WebhookEvent } from "@zlog/shared";
import { getT } from "../lib/i18n/index.js";

const FEDERATION_POST_LIMIT = 200;
const SAFE_REMOTE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

export interface WebhookAuthHeaders {
  rawBody: string;
  signature?: string;
  timestamp?: string;
}

export class FederationService {
  resolveRelativeUrls(content: string, siteUrl: string): string {
    // Fix single-slash relative markdown image URLs (previously had a typo matching //uploads)
    return content.replace(/(!\[.*?\]\()(\/(uploads|img)\/[^)]+\))/g, `$1${siteUrl}$2`);
  }

  resolveUrl(url: string | null, siteUrl: string): string | null {
    if (!url) return url;
    return url.startsWith("/") ? siteUrl + url : url;
  }

  getBlogInfo() {
    const ownerRecord = db.select().from(schema.owner).limit(1).get();
    if (!ownerRecord) throw new Error("Blog information not found.");

    const siteUrl = ownerRecord.siteUrl;
    const avatarAbsoluteUrl = ownerRecord.avatarUrl?.startsWith("/")
      ? `${siteUrl}${ownerRecord.avatarUrl}`
      : ownerRecord.avatarUrl;

    return {
      siteUrl,
      displayName: ownerRecord.displayName,
      blogTitle: ownerRecord.blogTitle,
      blogDescription: ownerRecord.blogDescription,
      avatarUrl: avatarAbsoluteUrl,
      blogHandle: ownerRecord.blogHandle,
    };
  }

  getPublicCategories() {
    const cats = db
      .select()
      .from(schema.categories)
      .where(eq(schema.categories.isPublic, true))
      .all();
    return cats.map((cat) => ({
      id: cat.id,
      name: cat.name,
      slug: cat.slug,
      description: cat.description,
    }));
  }

  getCategoryPosts(
    categoryId: string,
    subscriberUrl?: string,
    since?: string,
    limitParam?: string,
  ) {
    // Enforce public-only access so secret category posts are never exposed via federation
    const category = db
      .select({ id: schema.categories.id, isPublic: schema.categories.isPublic })
      .from(schema.categories)
      .where(and(eq(schema.categories.id, categoryId), eq(schema.categories.isPublic, true)))
      .get();
    if (!category) {
      throw new Error("Category not found.");
    }

    const limit = Math.min(
      Math.max(1, parseInt(limitParam ?? "", 10) || FEDERATION_POST_LIMIT),
      FEDERATION_POST_LIMIT,
    );

    if (subscriberUrl) {
      const cleanSubscriberUrl = subscriberUrl.trim().replace(/\/+$/, "");
      const isSubscribed = db
        .select()
        .from(schema.subscribers)
        .where(
          and(
            eq(schema.subscribers.categoryId, categoryId),
            eq(schema.subscribers.subscriberUrl, cleanSubscriberUrl),
            eq(schema.subscribers.isActive, true),
          ),
        )
        .get();

      if (!isSubscribed) {
        throw new Error("ERR_SUBSCRIPTION_REVOKED");
      }
    }

    const conditions = and(
      eq(schema.posts.categoryId, categoryId),
      eq(schema.posts.status, "published"),
      eq(schema.categories.isPublic, true),
    );

    const postsResult = since
      ? db
          .select({ post: schema.posts })
          .from(schema.posts)
          .innerJoin(schema.categories, eq(schema.posts.categoryId, schema.categories.id))
          .where(and(conditions, gt(schema.posts.updatedAt, since)))
          .orderBy(desc(schema.posts.createdAt))
          .limit(limit)
          .all()
      : db
          .select({ post: schema.posts })
          .from(schema.posts)
          .innerJoin(schema.categories, eq(schema.posts.categoryId, schema.categories.id))
          .where(conditions)
          .orderBy(desc(schema.posts.createdAt))
          .limit(limit)
          .all();

    const ownerRecord = db.select().from(schema.owner).limit(1).get();
    const siteUrl = (ownerRecord?.siteUrl ?? "").replace(/\/+$/, "");

    return postsResult.map(({ post }) => ({
      id: post.id,
      title: post.title,
      slug: post.slug,
      content: this.resolveRelativeUrls(post.content, siteUrl),
      excerpt: post.excerpt,
      coverImage: this.resolveUrl(post.coverImage, siteUrl),
      coverImageWidth: post.coverImageWidth,
      coverImageHeight: post.coverImageHeight,
      uri: `${siteUrl}/posts/${post.id}`,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      author: ownerRecord?.displayName ?? "",
    }));
  }

  getPost(id: string) {
    // Join categories and require isPublic=true to block secret category disclosure
    const row = db
      .select({ post: schema.posts })
      .from(schema.posts)
      .innerJoin(schema.categories, eq(schema.posts.categoryId, schema.categories.id))
      .where(
        and(
          eq(schema.posts.id, id),
          eq(schema.posts.status, "published"),
          eq(schema.categories.isPublic, true),
        ),
      )
      .get();

    if (!row) throw new Error("Post not found.");
    const { post } = row;

    const ownerRecord = db.select().from(schema.owner).limit(1).get();
    const siteUrl = (ownerRecord?.siteUrl ?? "").replace(/\/+$/, "");

    return {
      id: post.id,
      title: post.title,
      slug: post.slug,
      content: this.resolveRelativeUrls(post.content, siteUrl),
      excerpt: post.excerpt,
      coverImage: this.resolveUrl(post.coverImage, siteUrl),
      coverImageWidth: post.coverImageWidth,
      coverImageHeight: post.coverImageHeight,
      uri: `${siteUrl}/posts/${post.id}`,
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      author: ownerRecord?.displayName ?? "",
    };
  }

  recordPostView(postId: string, visitorId: string, subscriberUrl: string) {
    const cleanSubscriberUrl = subscriberUrl.trim().replace(/\/+$/, "");

    const row = db
      .select({ post: schema.posts })
      .from(schema.posts)
      .innerJoin(schema.categories, eq(schema.posts.categoryId, schema.categories.id))
      .where(
        and(
          eq(schema.posts.id, postId),
          eq(schema.posts.status, "published"),
          eq(schema.categories.isPublic, true),
        ),
      )
      .get();
    if (!row?.post.categoryId) {
      throw new Error("Post not found.");
    }
    const categoryId = row.post.categoryId;

    const isSubscribed = db
      .select()
      .from(schema.subscribers)
      .where(
        and(
          eq(schema.subscribers.categoryId, categoryId),
          eq(schema.subscribers.subscriberUrl, cleanSubscriberUrl),
          eq(schema.subscribers.isActive, true),
        ),
      )
      .get();

    if (!isSubscribed) {
      throw new Error("Unauthorized subscriber.");
    }

    const now = new Date();
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

    const existingLog = analyticsDb
      .select()
      .from(analyticsSchema.postAccessLogs)
      .where(
        and(
          eq(analyticsSchema.postAccessLogs.postId, postId),
          eq(analyticsSchema.postAccessLogs.ip, "federation"),
          eq(analyticsSchema.postAccessLogs.referer, cleanSubscriberUrl),
          eq(analyticsSchema.postAccessLogs.userAgent, visitorId),
          gt(analyticsSchema.postAccessLogs.createdAt, dayAgo),
        ),
      )
      .get();

    if (!existingLog) {
      // Use atomic SQL increment to avoid lost updates under concurrent views
      db.update(schema.posts)
        .set({ viewCount: sql`${schema.posts.viewCount} + 1` })
        .where(eq(schema.posts.id, postId))
        .run();

      analyticsDb
        .insert(analyticsSchema.postAccessLogs)
        .values({
          id: generateId(),
          postId,
          ip: "federation",
          referer: cleanSubscriberUrl,
          userAgent: visitorId,
          createdAt: now.toISOString(),
        })
        .run();
    }
  }

  subscribe(
    categoryId: string,
    subscriberUrl: string,
    callbackUrl: string,
    webhookSecret?: string,
  ) {
    const ownerRecord = db.select().from(schema.owner).limit(1).get();
    const mySiteUrl = ownerRecord?.siteUrl ?? "";

    // Normalize trailing slashes BEFORE lookup to prevent duplicate subscriber rows
    const cleanSubscriberUrl = subscriberUrl.trim().replace(/\/+$/, "");
    const cleanCallbackUrl = callbackUrl.trim();

    validateRemoteUrl(cleanSubscriberUrl, mySiteUrl);
    validateRemoteUrl(cleanCallbackUrl, mySiteUrl);

    // Ensure callbackUrl belongs to the same origin as subscriberUrl to prevent webhook redirection abuse
    if (new URL(cleanCallbackUrl).origin !== new URL(cleanSubscriberUrl).origin) {
      throw new Error("Callback URL must share origin with subscriber URL.");
    }

    const validSecret =
      typeof webhookSecret === "string" &&
      webhookSecret.trim().length > 0 &&
      webhookSecret.trim().length <= 256
        ? webhookSecret.trim()
        : null;

    const cat = db
      .select()
      .from(schema.categories)
      .where(eq(schema.categories.id, categoryId))
      .get();
    if (!cat?.isPublic) throw new Error("Category not found.");

    const webhookUrl = db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, "notification_slack_webhook"))
      .get()?.value;

    const existing = db
      .select()
      .from(schema.subscribers)
      .where(
        and(
          eq(schema.subscribers.categoryId, categoryId),
          eq(schema.subscribers.subscriberUrl, cleanSubscriberUrl),
        ),
      )
      .get();

    if (existing) {
      // Verify subscriber ownership when an existing webhookSecret is registered
      if (
        existing.webhookSecret &&
        !constantTimeSecretMatch(validSecret ?? undefined, existing.webhookSecret)
      ) {
        throw new Error("ERR_SUBSCRIBER_UNAUTHORIZED");
      }

      db.update(schema.subscribers)
        .set({
          isActive: true,
          callbackUrl: cleanCallbackUrl,
          ...(validSecret && !existing.webhookSecret ? { webhookSecret: validSecret } : {}),
        })
        .where(eq(schema.subscribers.id, existing.id))
        .run();

      if (webhookUrl) {
        this.sendSlackNotification(webhookUrl, cat.name, cleanSubscriberUrl, "reactivated");
      }

      return { message: "Subscription has been reactivated.", id: existing.id };
    }

    const id = generateId();
    db.insert(schema.subscribers)
      .values({
        id,
        categoryId,
        subscriberUrl: cleanSubscriberUrl,
        callbackUrl: cleanCallbackUrl,
        webhookSecret: validSecret,
        createdAt: new Date().toISOString(),
      })
      .run();

    if (webhookUrl) {
      this.sendSlackNotification(webhookUrl, cat.name, cleanSubscriberUrl, "new");
    }

    return { message: "Subscription has been registered.", id };
  }

  unsubscribe(categoryId: string, subscriberUrl: string, webhookSecret?: string) {
    const cleanSubscriberUrl = subscriberUrl.trim().replace(/\/+$/, "");
    const existing = db
      .select()
      .from(schema.subscribers)
      .where(
        and(
          eq(schema.subscribers.categoryId, categoryId),
          eq(schema.subscribers.subscriberUrl, cleanSubscriberUrl),
        ),
      )
      .get();
    if (!existing) throw new Error("Subscription not found.");

    // Require matching webhookSecret when the subscriber registered one
    if (existing.webhookSecret && !constantTimeSecretMatch(webhookSecret, existing.webhookSecret)) {
      throw new Error("ERR_SUBSCRIBER_UNAUTHORIZED");
    }

    db.update(schema.subscribers)
      .set({ isActive: false })
      .where(eq(schema.subscribers.id, existing.id))
      .run();
  }

  private sendSlackNotification(
    webhookUrl: string,
    categoryName: string,
    subscriberUrl: string,
    type: "new" | "reactivated",
  ) {
    const lang =
      db
        .select()
        .from(schema.siteSettings)
        .where(eq(schema.siteSettings.key, "default_language"))
        .get()?.value ?? "ko";
    const t = getT(lang);

    const titleKey =
      type === "new" ? "slack_new_federation_subscriber" : "slack_federation_reactivated";
    const lines = [
      t(titleKey),
      t("slack_category", { categoryName }),
      t("slack_subscriber_url", { url: subscriberUrl }),
    ];

    // Send via SSRF-hardened Slack helper with redirect blocking
    void sendSafeSlackWebhook(webhookUrl, { text: lines.join("\n") }).catch(() => null);
  }

  async handleWebhook(body: Partial<WebhookEvent>, auth: WebhookAuthHeaders) {
    if (!body.event || !body.post?.id || !body.categoryId || !body.siteUrl) {
      throw new Error("Invalid webhook data.");
    }

    if (!SAFE_REMOTE_ID_REGEX.test(body.post.id)) {
      throw new Error("Invalid post ID format.");
    }

    const ownerRecord = db.select().from(schema.owner).limit(1).get();
    const mySiteUrl = (ownerRecord?.siteUrl ?? "").replace(/\/+$/, "");
    const cleanSiteUrl = body.siteUrl.trim().replace(/\/+$/, "");

    validateRemoteUrl(cleanSiteUrl, mySiteUrl);

    // Require an existing active subscription for (siteUrl, categoryId); never auto-create records from inbound webhooks
    const remoteBlog = db
      .select()
      .from(schema.remoteBlogs)
      .where(eq(schema.remoteBlogs.siteUrl, cleanSiteUrl))
      .get();
    if (!remoteBlog) {
      throw new Error("ERR_WEBHOOK_UNSUBSCRIBED");
    }

    const remoteCat = db
      .select()
      .from(schema.remoteCategories)
      .where(
        and(
          eq(schema.remoteCategories.remoteBlogId, remoteBlog.id),
          eq(schema.remoteCategories.remoteId, body.categoryId),
        ),
      )
      .get();
    if (!remoteCat) {
      throw new Error("ERR_WEBHOOK_UNSUBSCRIBED");
    }

    const activeSubs = db
      .select()
      .from(schema.categorySubscriptions)
      .where(
        and(
          eq(schema.categorySubscriptions.remoteCategoryId, remoteCat.id),
          eq(schema.categorySubscriptions.isActive, true),
        ),
      )
      .all();

    if (activeSubs.length === 0) {
      throw new Error("ERR_WEBHOOK_UNSUBSCRIBED");
    }

    // Authenticate webhook: HMAC-SHA256 when secret exists, or live source verification for legacy peers
    const subsWithSecret = activeSubs.filter((s) => !!s.webhookSecret);
    if (subsWithSecret.length > 0) {
      const verified = subsWithSecret.some(
        (s) =>
          s.webhookSecret !== null &&
          verifyWebhookSignature(auth.rawBody, auth.timestamp, auth.signature, s.webhookSecret),
      );
      if (!verified) {
        throw new Error("ERR_WEBHOOK_UNAUTHORIZED");
      }
    } else {
      // Legacy backward-compatible verification: confirm post state directly against the subscribed remote origin
      try {
        const verifyRes = await safeOutboundFetch(
          `${cleanSiteUrl}/api/federation/posts/${body.post.id}`,
          { signal: AbortSignal.timeout(5000) },
          mySiteUrl,
        );
        if (body.event === "post.published" || body.event === "post.updated") {
          if (!verifyRes.ok) {
            throw new Error("ERR_WEBHOOK_UNAUTHORIZED");
          }
          const verifiedPost = (await verifyRes.json().catch(() => null)) as {
            id?: string;
          } | null;
          if (verifiedPost?.id !== body.post.id) {
            throw new Error("ERR_WEBHOOK_UNAUTHORIZED");
          }
        } else {
          // Confirm the source blog actually removed/unpublished the post before marking deleted locally
          if (verifyRes.status !== 404) {
            throw new Error("ERR_WEBHOOK_UNAUTHORIZED");
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message === "ERR_WEBHOOK_UNAUTHORIZED") {
          throw err;
        }
        throw new Error("ERR_WEBHOOK_UNAUTHORIZED");
      }
    }

    // Guaranteed non-empty by activeSubs.length === 0 guard above
    const primarySub = activeSubs[0];

    const { event, post } = body;
    const now = new Date().toISOString();
    const remoteUri = `${cleanSiteUrl}/posts/${post.id}`;

    if (event === "post.published" || event === "post.updated") {
      const existingPost = db
        .select()
        .from(schema.remotePosts)
        .where(eq(schema.remotePosts.remoteUri, remoteUri))
        .get();

      if (existingPost) {
        if (
          existingPost.remoteUpdatedAt === post.updatedAt &&
          existingPost.remoteStatus === "published" &&
          event === "post.published"
        ) {
          return { message: "Already processed" };
        }
        db.update(schema.remotePosts)
          .set({
            title: post.title,
            slug: post.slug,
            excerpt: post.excerpt ?? "",
            content: fixRemoteContentUrls(post.content, cleanSiteUrl),
            coverImage: fixRemoteUrl(post.coverImage ?? null, cleanSiteUrl),
            coverImageWidth: post.coverImageWidth ?? null,
            coverImageHeight: post.coverImageHeight ?? null,
            // Restore published status and refresh author attribution on republish/update
            remoteStatus: "published",
            localCategoryId: primarySub.localCategoryId,
            authorName: remoteBlog.displayName,
            remoteUpdatedAt: post.updatedAt,
            fetchedAt: now,
          })
          .where(eq(schema.remotePosts.id, existingPost.id))
          .run();
      } else {
        db.insert(schema.remotePosts)
          .values({
            id: generateId(),
            remoteBlogId: remoteBlog.id,
            remoteCategoryId: remoteCat.id,
            localCategoryId: primarySub.localCategoryId,
            remoteUri,
            title: post.title,
            slug: post.slug,
            excerpt: post.excerpt ?? "",
            content: fixRemoteContentUrls(post.content, cleanSiteUrl),
            coverImage: fixRemoteUrl(post.coverImage ?? null, cleanSiteUrl),
            coverImageWidth: post.coverImageWidth ?? null,
            coverImageHeight: post.coverImageHeight ?? null,
            remoteStatus: "published",
            authorName: remoteBlog.displayName,
            remoteCreatedAt: post.createdAt,
            remoteUpdatedAt: post.updatedAt,
            fetchedAt: now,
          })
          .run();
      }
    } else {
      // Soft-mark deleted status so cached references can inform visitors cleanly
      db.update(schema.remotePosts)
        .set({ remoteStatus: "deleted", fetchedAt: now })
        .where(eq(schema.remotePosts.remoteUri, remoteUri))
        .run();
    }

    return { success: true };
  }
}

export const federationService = new FederationService();
