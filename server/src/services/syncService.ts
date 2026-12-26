/**
 * Subscription sync service
 *
 * Syncs all active subscriptions via pull on server start (once) and periodically thereafter.
 * The interval is determined by the webhook_sync_interval setting (in minutes).
 */

import { db } from "../db/index.js";
import * as schema from "../db/schema.js";
import { eq, inArray } from "drizzle-orm";
import { generateId } from "../lib/uuid.js";
import {
  fixRemoteUrl,
  fixRemoteContentUrls,
  validateRemoteUrl,
  safeOutboundFetch,
} from "../lib/remoteUrl.js";

// Prevent concurrent sync race conditions for the same subscription
const inFlightSyncs = new Set<string>();

export interface SyncSubscriptionOptions {
  /** Ignore lastSyncedAt cursor and refresh all posts (used for manual admin sync) */
  forceFullSync?: boolean;
}

/**
 * Pull-sync posts for a single subscription
 */
export async function syncSubscription(
  sub: typeof schema.categorySubscriptions.$inferSelect,
  options: SyncSubscriptionOptions = {},
): Promise<number> {
  if (inFlightSyncs.has(sub.id)) {
    return 0;
  }
  inFlightSyncs.add(sub.id);

  try {
    const remoteCat = db
      .select()
      .from(schema.remoteCategories)
      .where(eq(schema.remoteCategories.id, sub.remoteCategoryId))
      .get();
    if (!remoteCat) return 0;

    const remoteBlog = db
      .select()
      .from(schema.remoteBlogs)
      .where(eq(schema.remoteBlogs.id, remoteCat.remoteBlogId))
      .get();
    if (!remoteBlog) return 0;

    const ownerRecord = db.select().from(schema.owner).limit(1).get();
    const mySiteUrl = (ownerRecord?.siteUrl ?? "").replace(/\/+$/, "");
    try {
      validateRemoteUrl(remoteBlog.siteUrl, mySiteUrl);
    } catch (err) {
      console.warn(`⚠️ Skipping sync for unsafe URL (${remoteBlog.siteUrl}):`, err);
      return 0;
    }

    // Only fetch posts after lastSyncedAt unless a full manual sync was requested
    let postsUrl = `${remoteBlog.siteUrl}/api/federation/categories/${encodeURIComponent(remoteCat.remoteId)}/posts`;
    if (sub.lastSyncedAt && !options.forceFullSync) {
      postsUrl += `?since=${encodeURIComponent(sub.lastSyncedAt)}`;
    }

    const res = await safeOutboundFetch(
      postsUrl,
      {
        headers: {
          "X-Zlog-Subscriber-Url": mySiteUrl,
        },
        signal: AbortSignal.timeout(15000),
      },
      mySiteUrl,
    );

    const now = new Date().toISOString();

    if (res.status === 403) {
      // Subscription revoked by remote blog
      db.update(schema.categorySubscriptions)
        .set({ isActive: false })
        .where(eq(schema.categorySubscriptions.id, sub.id))
        .run();

      // Mark all synced posts as unreachable
      db.update(schema.remotePosts)
        .set({ remoteStatus: "unreachable", fetchedAt: now })
        .where(eq(schema.remotePosts.remoteCategoryId, sub.remoteCategoryId))
        .run();

      throw new Error("ERR_SUBSCRIPTION_REVOKED");
    }

    if (!res.ok) {
      if (options.forceFullSync) {
        throw new Error(`Remote server error: ${res.status}`);
      }
      return 0;
    }

    const posts = (await res.json()) as {
      id: string;
      title: string;
      slug: string;
      content: string;
      excerpt?: string;
      coverImage?: string;
      coverImageWidth?: number;
      coverImageHeight?: number;
      uri?: string;
      createdAt: string;
      updatedAt: string;
    }[];

    let synced = 0;

    // Batch-load existing remote posts by URI to avoid N+1 queries
    const remoteUris = posts.map((p) => {
      const rawUri = p.uri ?? `${remoteBlog.siteUrl}/posts/${p.id}`;
      return rawUri.replace(/^https?:\/\/[^/]+/, remoteBlog.siteUrl);
    });
    const existingMap = new Map<string, typeof schema.remotePosts.$inferSelect>();
    if (remoteUris.length > 0) {
      const rows = db
        .select()
        .from(schema.remotePosts)
        .where(inArray(schema.remotePosts.remoteUri, remoteUris))
        .all();
      for (const r of rows) existingMap.set(r.remoteUri, r);
    }

    const inserts: (typeof schema.remotePosts.$inferInsert)[] = [];

    // Use a transaction for performance
    db.transaction((tx) => {
      for (const post of posts) {
        const rawUri = post.uri ?? `${remoteBlog.siteUrl}/posts/${post.id}`;
        const remoteUri = rawUri.replace(/^https?:\/\/[^/]+/, remoteBlog.siteUrl);
        const fixedContent = fixRemoteContentUrls(post.content, remoteBlog.siteUrl);
        const fixedCover = fixRemoteUrl(post.coverImage ?? null, remoteBlog.siteUrl);

        const existing = existingMap.get(remoteUri);

        if (existing) {
          tx.update(schema.remotePosts)
            .set({
              title: post.title,
              slug: post.slug,
              content: fixedContent,
              excerpt: post.excerpt ?? null,
              coverImage: fixedCover,
              coverImageWidth: post.coverImageWidth ?? null,
              coverImageHeight: post.coverImageHeight ?? null,
              remoteStatus: "published",
              authorName: remoteBlog.displayName,
              remoteUpdatedAt: post.updatedAt,
              fetchedAt: now,
              localCategoryId: sub.localCategoryId,
            })
            .where(eq(schema.remotePosts.id, existing.id))
            .run();
        } else {
          inserts.push({
            id: generateId(),
            remoteUri,
            remoteBlogId: remoteBlog.id,
            remoteCategoryId: remoteCat.id,
            localCategoryId: sub.localCategoryId,
            title: post.title,
            slug: post.slug,
            content: fixedContent,
            excerpt: post.excerpt ?? null,
            coverImage: fixedCover,
            coverImageWidth: post.coverImageWidth ?? null,
            coverImageHeight: post.coverImageHeight ?? null,
            remoteStatus: "published",
            authorName: remoteBlog.displayName,
            remoteCreatedAt: post.createdAt,
            remoteUpdatedAt: post.updatedAt,
            fetchedAt: now,
          });
        }
        synced++;
      }

      if (inserts.length > 0) {
        // Chunk inserts to avoid SQLite binding limits
        const chunkSize = 100;
        for (let i = 0; i < inserts.length; i += chunkSize) {
          tx.insert(schema.remotePosts)
            .values(inserts.slice(i, i + chunkSize))
            .run();
        }
      }

      tx.update(schema.categorySubscriptions)
        .set({ lastSyncedAt: now })
        .where(eq(schema.categorySubscriptions.id, sub.id))
        .run();
    });

    return synced;
  } finally {
    inFlightSyncs.delete(sub.id);
  }
}

let isSyncingAll = false;

/**
 * Sync all active subscriptions (re-entrancy guarded to prevent overlapping sync cycles)
 */
export async function syncAllSubscriptions(): Promise<void> {
  if (isSyncingAll) return;
  isSyncingAll = true;
  try {
    const subs = db
      .select()
      .from(schema.categorySubscriptions)
      .where(eq(schema.categorySubscriptions.isActive, true))
      .all();

    if (subs.length === 0) return;

    console.log(`🔄 Starting sync for ${subs.length} subscription(s)...`);
    let totalSynced = 0;

    for (const sub of subs) {
      try {
        const count = await syncSubscription(sub);
        totalSynced += count;
      } catch (err) {
        // On individual subscription failure, continue with the rest
        const remoteCat = db
          .select()
          .from(schema.remoteCategories)
          .where(eq(schema.remoteCategories.id, sub.remoteCategoryId))
          .get();
        console.error(
          `⚠️ Subscription sync failed (${remoteCat?.name ?? sub.id}):`,
          err instanceof Error ? err.message : err,
        );
      }
    }

    console.log(`✅ Sync complete: ${totalSynced} post(s) synced`);

    // Trigger GC after sync (clean up temporary objects from fetch responses, JSON parsing, etc.)
    if (typeof globalThis.gc === "function") {
      globalThis.gc();
    }
  } finally {
    isSyncingAll = false;
  }
}

let initialSyncTimer: ReturnType<typeof setTimeout> | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;

// Track recently triggered subscription IDs to prevent duplicate syncs
const recentlyTriggered = new Set<string>();

/**
 * Background-sync stale subscriptions when post lists are queried
 * - Only targets subscriptions where enough time has passed since last sync
 * - Prevents duplicate triggers for the same subscription (30-second cooldown)
 */
export function triggerStaleSync(): void {
  const subs = db
    .select()
    .from(schema.categorySubscriptions)
    .where(eq(schema.categorySubscriptions.isActive, true))
    .all();

  if (subs.length === 0) return;

  const now = Date.now();
  // Stale threshold: more than 3 minutes since last sync
  const staleThresholdMs = 3 * 60 * 1000;

  const staleSubs = subs.filter((sub) => {
    if (recentlyTriggered.has(sub.id)) return false;
    if (!sub.lastSyncedAt) return true;
    return now - new Date(sub.lastSyncedAt).getTime() > staleThresholdMs;
  });

  if (staleSubs.length === 0) return;

  // Dedup: record triggered subscription IDs for 30 seconds (unref timer so it never keeps process alive)
  for (const sub of staleSubs) {
    recentlyTriggered.add(sub.id);
    const cooldownTimer = setTimeout(() => recentlyTriggered.delete(sub.id), 30000);
    cooldownTimer.unref();
  }

  // Run asynchronously in the background (non-blocking)
  void (async () => {
    for (const sub of staleSubs) {
      try {
        await syncSubscription(sub);
      } catch {
        // Ignore individual failures
      }
    }
  })();
}

/**
 * Start background sync worker
 * - First sync 5 seconds after server start
 * - Then repeats at webhook_sync_interval (minutes) intervals
 */
export function startSyncWorker(): void {
  const intervalSetting = db
    .select()
    .from(schema.siteSettings)
    .where(eq(schema.siteSettings.key, "webhook_sync_interval"))
    .get();
  const intervalMinutes = Math.max(1, Number(intervalSetting?.value) || 15);
  const intervalMs = intervalMinutes * 60 * 1000;

  // Clean up any existing timers before starting to prevent leaks on repeated calls
  stopSyncWorker();

  // First sync 5 seconds after start (wait for bootstrap to complete)
  initialSyncTimer = setTimeout(() => {
    initialSyncTimer = null;
    void syncAllSubscriptions();
  }, 5000);
  initialSyncTimer.unref();

  // Periodic sync
  syncTimer = setInterval(() => {
    void syncAllSubscriptions();
  }, intervalMs);
  syncTimer.unref();

  console.log(`🔄 Background sync worker started (interval: ${intervalMinutes}min)`);
}

/**
 * Clean up worker (used on graceful shutdown and in tests)
 */
export function stopSyncWorker(): void {
  if (initialSyncTimer) {
    clearTimeout(initialSyncTimer);
    initialSyncTimer = null;
  }
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}
