import { Hono, Context } from "hono";
import { getCookie } from "hono/cookie";
import { db, sqlite } from "../db/index.js";
import * as schema from "../db/schema.js";
import { eq, and, sql, inArray, isNull, asc, desc } from "drizzle-orm";
import { generateId } from "../lib/uuid.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { resolveValidAdmin, verifyCommenterToken } from "../middleware/auth.js";
import { sendSafeSlackWebhook } from "../lib/slack.js";
import { getT } from "../lib/i18n/index.js";

const commentsRoute = new Hono();

/**
 * Strip HTML tags safely without HTML-entity double-encoding plain text quotes/ampersands
 */
function sanitizePlainText(input: string): string {
  if (typeof input !== "string") return "";
  let cleaned = input;
  let prev = "";
  while (cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned.replace(/<[^>]*>/g, "");
  }
  return cleaned.replace(/[<>]/g, "").trim();
}

/**
 * URL validation — allow http/https only
 */
function sanitizeUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/** Get comment_mode setting */
function getCommentMode(): string {
  const setting = db
    .select()
    .from(schema.siteSettings)
    .where(eq(schema.siteSettings.key, "comment_mode"))
    .get();
  return setting?.value ?? "sso_only";
}

function getSlackWebhook(): string {
  return (
    db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, "notification_slack_webhook"))
      .get()?.value ?? ""
  );
}

function getDefaultLanguage(): string {
  return (
    db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, "default_language"))
      .get()?.value ?? "ko"
  );
}

async function sendSlackNotification(
  webhookUrl: string,
  post: { title: string; slug: string },
  comment: { authorName: string; content: string; parentId: string | null },
): Promise<void> {
  const lang = getDefaultLanguage();
  const t = getT(lang);

  const canonicalUrl =
    db.select().from(schema.siteSettings).where(eq(schema.siteSettings.key, "canonical_url")).get()
      ?.value ?? "";
  const postUrl = canonicalUrl ? `${canonicalUrl}/posts/${post.slug}` : "";

  const typeKey = comment.parentId ? "slack_new_reply" : "slack_new_comment";
  const preview =
    comment.content.length > 200 ? comment.content.slice(0, 200) + "…" : comment.content;

  const lines = [
    t(typeKey),
    t("slack_post", { title: post.title }),
    t("slack_author", { authorName: comment.authorName }),
    t("slack_content", { content: preview }),
    postUrl ? `🔗 ${postUrl}` : "",
  ].filter(Boolean);

  // Send Slack notification through SSRF-hardened Slack helper
  await sendSafeSlackWebhook(webhookUrl, { text: lines.join("\n") }).catch(() => null);
}

/** Check if the user is a valid authenticated admin (enforces tokenVersion) */
async function isAdmin(c: Context): Promise<boolean> {
  return Boolean(await resolveValidAdmin(c));
}

/** Resolve authenticated OAuth commenter ID from signed HttpOnly cookie */
async function getVerifiedCommenterId(c: Context): Promise<string | null> {
  const token = getCookie(c, "zlog_commenter_token");
  if (!token) return null;
  return verifyCommenterToken(token);
}

/** Verify post is accessible (published + public category unless admin) */
function isPostAccessible(postId: string, admin: boolean): boolean {
  const post = db.select().from(schema.posts).where(eq(schema.posts.id, postId)).get();
  if (!post || post.status === "deleted") return false;
  if (!admin && post.status !== "published") return false;
  if (!admin && post.categoryId) {
    const cat = db
      .select({ isPublic: schema.categories.isPublic })
      .from(schema.categories)
      .where(eq(schema.categories.id, post.categoryId))
      .get();
    if (cat && !cat.isPublic) return false;
  }
  return true;
}

/** Exclude password hash and authorEmail PII from public comment responses */
function stripPassword(comment: typeof schema.comments.$inferSelect) {
  const { password, authorEmail: _email, ...rest } = comment;
  return { ...rest, hasPassword: !!password };
}

function buildCommentTree(
  allComments: (ReturnType<typeof stripPassword> & {
    likeCount: number;
    isLikedByMe: boolean;
  })[],
  parentId: string | null = null,
  depth = 0,
): (ReturnType<typeof stripPassword> & {
  likeCount: number;
  isLikedByMe: boolean;
  replies: ReturnType<typeof buildCommentTree>;
})[] {
  if (depth >= 3) return [];
  return allComments
    .filter((c) => c.parentId === parentId)
    .map((comment) => ({
      ...comment,
      replies: buildCommentTree(allComments, comment.id, depth + 1),
    }));
}

// ==================== GET comment list ====================
commentsRoute.get("/posts/:postId/comments", async (c) => {
  const postId = c.req.param("postId");
  const admin = await isAdmin(c);
  if (!isPostAccessible(postId, admin)) {
    return c.json({ error: "Post not found." }, 404);
  }
  const visitorId = c.req.query("visitorId") ?? "";
  const pageStr = c.req.query("page");
  // Guard against NaN / negative page numbers to prevent SQL OFFSET NaN errors
  const parsedPage = pageStr ? parseInt(pageStr, 10) : 1;
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

  const perPageSetting = db
    .select()
    .from(schema.siteSettings)
    .where(eq(schema.siteSettings.key, "comments_per_page"))
    .get();
  const perPage = parseInt(perPageSetting?.value ?? "50", 10) || 50;

  // 1. Get total root comments
  const countResult = db
    .select({ count: sql<number>`count(*)` })
    .from(schema.comments)
    .where(and(eq(schema.comments.postId, postId), isNull(schema.comments.parentId)))
    .get();
  const total = countResult?.count ?? 0;
  const totalPages = Math.ceil(total / perPage);

  // 2. Fetch root comments for the current page
  const rootComments = db
    .select()
    .from(schema.comments)
    .where(and(eq(schema.comments.postId, postId), isNull(schema.comments.parentId)))
    .orderBy(desc(schema.comments.createdAt))
    .limit(perPage)
    .offset((page - 1) * perPage)
    .all();

  const allComments = [...rootComments];

  // 3. Fetch descendants level by level
  if (rootComments.length > 0) {
    const rootIds = rootComments.map((c) => c.id);
    const level1 = db
      .select()
      .from(schema.comments)
      .where(and(eq(schema.comments.postId, postId), inArray(schema.comments.parentId, rootIds)))
      .orderBy(asc(schema.comments.createdAt))
      .all();

    if (level1.length > 0) {
      allComments.push(...level1);
      const level1Ids = level1.map((c) => c.id);
      const level2 = db
        .select()
        .from(schema.comments)
        .where(
          and(eq(schema.comments.postId, postId), inArray(schema.comments.parentId, level1Ids)),
        )
        .orderBy(asc(schema.comments.createdAt))
        .all();

      if (level2.length > 0) {
        allComments.push(...level2);
        const level2Ids = level2.map((c) => c.id);
        const level3 = db
          .select()
          .from(schema.comments)
          .where(
            and(eq(schema.comments.postId, postId), inArray(schema.comments.parentId, level2Ids)),
          )
          .orderBy(asc(schema.comments.createdAt))
          .all();
        if (level3.length > 0) {
          allComments.push(...level3);
        }
      }
    }
  }

  const commentIds = allComments.map((c) => c.id);

  // Batch: like counts (single query)
  const likeCountMap = new Map<string, number>();
  if (commentIds.length > 0) {
    const rows = db
      .select({
        commentId: schema.commentLikes.commentId,
        count: sql<number>`count(*)`,
      })
      .from(schema.commentLikes)
      .where(inArray(schema.commentLikes.commentId, commentIds))
      .groupBy(schema.commentLikes.commentId)
      .all();
    for (const r of rows) likeCountMap.set(r.commentId, r.count);
  }

  // Batch: visitor's likes (single query)
  const myLikeSet = new Set<string>();
  if (visitorId && commentIds.length > 0) {
    const rows = db
      .select({ commentId: schema.commentLikes.commentId })
      .from(schema.commentLikes)
      .where(
        and(
          inArray(schema.commentLikes.commentId, commentIds),
          eq(schema.commentLikes.visitorId, visitorId),
        ),
      )
      .all();
    for (const r of rows) myLikeSet.add(r.commentId);
  }

  const commentsWithLikes = allComments.map((comment) => ({
    ...stripPassword(comment),
    likeCount: likeCountMap.get(comment.id) ?? 0,
    isLikedByMe: myLikeSet.has(comment.id),
  }));

  const tree = buildCommentTree(commentsWithLikes);

  return c.json({
    items: tree,
    total,
    page,
    perPage,
    totalPages,
  });
});

// ==================== POST create comment ====================
commentsRoute.post("/posts/:postId/comments", async (c) => {
  const postId = c.req.param("postId");
  const body = await c.req.json<{
    authorName: string;
    authorEmail: string;
    authorUrl?: string;
    authorAvatarUrl?: string;
    commenterId?: string;
    password?: string;
    content: string;
    parentId?: string;
  }>();

  // Sanitize input (allow plain text only, prevent XSS)
  const authorName = sanitizePlainText(body.authorName);
  const authorEmail = sanitizePlainText(body.authorEmail);
  const content = sanitizePlainText(body.content);
  const authorUrl = body.authorUrl ? sanitizeUrl(body.authorUrl) : null;
  const authorAvatarUrl = body.authorAvatarUrl ? sanitizeUrl(body.authorAvatarUrl) : null;

  const commentMode = getCommentMode();

  if (commentMode === "disabled") {
    return c.json({ error: "Comments are disabled." }, 403);
  }

  // Derive SSO commenter identity from signed HttpOnly cookie instead of trusting client body
  const verifiedCommenterId = await getVerifiedCommenterId(c);
  const authenticatedCommenter = verifiedCommenterId
    ? db.select().from(schema.commenters).where(eq(schema.commenters.id, verifiedCommenterId)).get()
    : null;

  if (commentMode === "sso_only" && !authenticatedCommenter) {
    return c.json({ error: "Social login is required to post a comment." }, 403);
  }

  // Password is required for anonymous comments (no verified commenter session)
  const isAnonymous = !authenticatedCommenter || commentMode === "anonymous_only";
  if (isAnonymous && !body.password) {
    return c.json({ error: "Password is required for anonymous comments." }, 400);
  }

  // Prefer verified OAuth profile fields for SSO comments
  const finalAuthorName = isAnonymous
    ? authorName
    : sanitizePlainText(authenticatedCommenter.displayName);
  const finalAuthorEmail = isAnonymous ? authorEmail : (authenticatedCommenter.email ?? "");
  const finalAuthorAvatarUrl = isAnonymous ? authorAvatarUrl : authenticatedCommenter.avatarUrl;
  const finalAuthorUrl = isAnonymous ? authorUrl : authenticatedCommenter.profileUrl;

  if (!finalAuthorName || !content) {
    return c.json({ error: "Name and content are required." }, 400);
  }
  if (content.length > 2000) {
    return c.json({ error: "Comment must be 2,000 characters or less." }, 400);
  }

  if (body.parentId) {
    // Verify parent comment exists, belongs to the same post, and is not soft-deleted
    const parent = db
      .select({
        id: schema.comments.id,
        postId: schema.comments.postId,
        deletedAt: schema.comments.deletedAt,
      })
      .from(schema.comments)
      .where(eq(schema.comments.id, body.parentId))
      .get();
    if (!parent) {
      return c.json({ error: "Parent comment not found." }, 404);
    }
    if (parent.postId !== postId || parent.deletedAt) {
      return c.json({ error: "Parent comment not found." }, 404);
    }

    // Batch depth check: single recursive CTE query instead of N+1 loop
    const stmt = sqlite.prepare(`
      WITH RECURSIVE ancestors(id, parent_id, lvl) AS (
        SELECT id, parent_id, 1 FROM comments WHERE id = ?
        UNION ALL
        SELECT c.id, c.parent_id, a.lvl + 1
        FROM comments c JOIN ancestors a ON c.id = a.parent_id
        WHERE a.lvl < 4
      )
      SELECT max(lvl) as depth FROM ancestors
    `);
    const ancestors = stmt.all(body.parentId) as { depth: number }[];
    const depth = ancestors[0]?.depth ?? 0;
    if (depth >= 3) {
      return c.json({ error: "Maximum reply depth (3) reached." }, 400);
    }
  }

  const admin = await isAdmin(c);
  if (!isPostAccessible(postId, admin)) {
    return c.json({ error: "Post not found." }, 404);
  }
  const post = db.select().from(schema.posts).where(eq(schema.posts.id, postId)).get();
  if (post?.status !== "published") {
    return c.json({ error: "Post not found." }, 404);
  }

  const now = new Date().toISOString();
  const id = generateId();
  const passwordHash = isAnonymous && body.password ? hashPassword(body.password) : null;

  db.insert(schema.comments)
    .values({
      id,
      postId,
      commenterId: isAnonymous ? null : authenticatedCommenter.id,
      authorName: finalAuthorName,
      authorEmail: finalAuthorEmail,
      authorUrl: finalAuthorUrl,
      authorAvatarUrl: finalAuthorAvatarUrl,
      content,
      password: passwordHash,
      parentId: body.parentId ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  // Fire-and-forget Slack notification (post is already fetched above)
  const webhookUrl = getSlackWebhook();
  if (webhookUrl) {
    void sendSlackNotification(webhookUrl, post, {
      authorName: finalAuthorName,
      content,
      parentId: body.parentId ?? null,
    }).catch(() => null);
  }

  const newComment = db.select().from(schema.comments).where(eq(schema.comments.id, id)).get();
  return c.json(newComment ? stripPassword(newComment) : null, 201);
});

// ==================== PUT update comment ====================
commentsRoute.put("/comments/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json<{
    content: string;
    commenterId?: string;
    password?: string;
  }>();

  const comment = db.select().from(schema.comments).where(eq(schema.comments.id, id)).get();
  if (!comment || comment.deletedAt) {
    return c.json({ error: "Comment not found." }, 404);
  }

  const content = sanitizePlainText(body.content);
  if (!content) {
    return c.json({ error: "Content is required." }, 400);
  }
  if (content.length > 2000) {
    return c.json({ error: "Comment must be 2,000 characters or less." }, 400);
  }

  // Authorization check: SSO comment → verify signed commenter cookie, anonymous comment → match password
  if (comment.commenterId) {
    const verifiedCommenterId = await getVerifiedCommenterId(c);
    if (!verifiedCommenterId || verifiedCommenterId !== comment.commenterId) {
      return c.json({ error: "You can only edit your own comment." }, 403);
    }
  } else {
    // Anonymous comment
    if (!body.password || !comment.password) {
      return c.json({ error: "Password is required to edit this comment." }, 403);
    }
    if (!verifyPassword(body.password, comment.password)) {
      return c.json({ error: "Incorrect password." }, 403);
    }
  }

  const now = new Date().toISOString();
  db.update(schema.comments)
    .set({ content, isEdited: true, updatedAt: now })
    .where(eq(schema.comments.id, id))
    .run();

  const updated = db.select().from(schema.comments).where(eq(schema.comments.id, id)).get();
  return c.json(updated ? stripPassword(updated) : null);
});

// ==================== DELETE comment ====================
commentsRoute.delete("/comments/:id", async (c) => {
  const id = c.req.param("id");
  const comment = db.select().from(schema.comments).where(eq(schema.comments.id, id)).get();
  if (!comment) {
    return c.json({ error: "Comment not found." }, 404);
  }

  // Admin check (JWT token)
  const admin = await isAdmin(c);
  if (admin) {
    // Admin can always delete
    const now = new Date().toISOString();
    db.update(schema.comments)
      .set({ content: "Deleted comment.", deletedAt: now, updatedAt: now })
      .where(eq(schema.comments.id, id))
      .run();
    return c.json({ message: "Comment deleted." });
  }

  // Verify ownership
  let body: { commenterId?: string; password?: string } = {};
  try {
    body = await c.req.json();
  } catch {
    // Request sent without body
  }

  if (comment.commenterId) {
    // SSO comment: verify signed commenter cookie instead of spoofable request body
    const verifiedCommenterId = await getVerifiedCommenterId(c);
    if (!verifiedCommenterId || verifiedCommenterId !== comment.commenterId) {
      return c.json({ error: "You can only delete your own comment." }, 403);
    }
  } else {
    // Anonymous comment: verify password
    if (!body.password || !comment.password) {
      return c.json({ error: "Password is required to delete this comment." }, 403);
    }
    if (!verifyPassword(body.password, comment.password)) {
      return c.json({ error: "Incorrect password." }, 403);
    }
  }

  const now = new Date().toISOString();
  db.update(schema.comments)
    .set({ content: "Deleted comment.", deletedAt: now, updatedAt: now })
    .where(eq(schema.comments.id, id))
    .run();

  return c.json({ message: "Comment deleted." });
});

// ==================== POST like ====================
commentsRoute.post("/comments/:id/like", async (c) => {
  const commentId = c.req.param("id");
  const body = await c.req.json<{ visitorId?: string }>().catch(() => null);

  if (!body?.visitorId) {
    return c.json({ error: "visitorId is required." }, 400);
  }

  // Ensure target comment exists and is not deleted before recording like
  const targetComment = db
    .select({ id: schema.comments.id, deletedAt: schema.comments.deletedAt })
    .from(schema.comments)
    .where(eq(schema.comments.id, commentId))
    .get();
  if (!targetComment || targetComment.deletedAt) {
    return c.json({ error: "Comment not found." }, 404);
  }

  const existing = db
    .select()
    .from(schema.commentLikes)
    .where(
      and(
        eq(schema.commentLikes.commentId, commentId),
        eq(schema.commentLikes.visitorId, body.visitorId),
      ),
    )
    .get();

  if (existing) {
    db.delete(schema.commentLikes).where(eq(schema.commentLikes.id, existing.id)).run();
    return c.json({ liked: false });
  } else {
    db.insert(schema.commentLikes)
      .values({
        id: generateId(),
        commentId,
        visitorId: body.visitorId,
        createdAt: new Date().toISOString(),
      })
      .run();
    return c.json({ liked: true });
  }
});

export default commentsRoute;
