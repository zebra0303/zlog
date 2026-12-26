import { Hono } from "hono";
import { db } from "../db/index.js";
import * as schema from "../db/schema.js";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  authMiddleware,
  optionalAuthMiddleware,
  createToken,
  setAuthCookie,
} from "../middleware/auth.js";
import { generateId } from "../lib/uuid.js";
import { verifyPassword, hashPassword } from "../lib/password.js";
import { startSyncWorker } from "../services/syncService.js";
import { isValidSlackWebhookUrl, sendSafeSlackWebhook } from "../lib/slack.js";
import sharp from "sharp";
import { mkdirSync, unlinkSync, readdirSync } from "fs";
import path from "path";
import type { AppVariables } from "../types/env.js";

const settingsRoute = new Hono<{ Variables: AppVariables }>();

const SHARP_LIMIT_INPUT_PIXELS = 25_000_000;
const AVATAR_FORMAT_EXTENSIONS: Partial<Record<string, string>> = {
  jpeg: "jpg",
  png: "png",
  webp: "webp",
  gif: "gif",
};

function removeAvatarFiles(avatarUrl: string | null | undefined): void {
  if (!avatarUrl) return;
  const oldUuid = avatarUrl.split("/").pop()?.replace(".webp", "");
  if (!oldUuid || !/^[a-zA-Z0-9-]+$/.test(oldUuid)) return;
  const uploadsBase = path.join(process.cwd(), "uploads", "avatar");
  for (const dir of ["original", "256", "192", "64"]) {
    try {
      for (const f of readdirSync(path.join(uploadsBase, dir))) {
        if (f.startsWith(oldUuid)) unlinkSync(path.join(uploadsBase, dir, f));
      }
    } catch {
      /* ignore */
    }
  }
}

settingsRoute.get("/profile", optionalAuthMiddleware, (c) => {
  const ownerRecord = db.select().from(schema.owner).limit(1).get();
  if (!ownerRecord) return c.json({ error: "Profile not found." }, 404);

  const isAdmin = Boolean(c.get("ownerId"));
  const { passwordHash: _, email, ...publicOwnerData } = ownerRecord;
  // Expose admin email only to authenticated admin sessions
  const ownerData = isAdmin ? { ...publicOwnerData, email } : publicOwnerData;
  const socialLinksData = db
    .select()
    .from(schema.socialLinks)
    .orderBy(schema.socialLinks.sortOrder)
    .all();

  // Exclude secret categories, drafts, and deleted posts from public profile statistics
  const publicPostCondition = and(
    eq(schema.posts.status, "published"),
    or(
      isNull(schema.posts.categoryId),
      inArray(
        schema.posts.categoryId,
        db
          .select({ id: schema.categories.id })
          .from(schema.categories)
          .where(eq(schema.categories.isPublic, true)),
      ),
    ),
  );

  const postFilter = isAdmin ? eq(schema.posts.status, "published") : publicPostCondition;

  const totalPosts = db
    .select({ count: sql<number>`count(*)` })
    .from(schema.posts)
    .where(postFilter)
    .get();
  const totalCategories = db
    .select({ count: sql<number>`count(*)` })
    .from(schema.categories)
    .where(isAdmin ? undefined : eq(schema.categories.isPublic, true))
    .get();
  const totalViews = db
    .select({ total: sql<number>`coalesce(sum(view_count), 0)` })
    .from(schema.posts)
    .where(postFilter)
    .get();

  return c.json({
    ...ownerData,
    socialLinks: socialLinksData,
    stats: {
      totalPosts: totalPosts?.count ?? 0,
      totalCategories: totalCategories?.count ?? 0,
      totalViews: totalViews?.total ?? 0,
    },
  });
});

settingsRoute.put("/profile", authMiddleware, async (c) => {
  const ownerId = c.get("ownerId");
  const body = await c.req.json<{
    displayName?: string;
    bio?: string;
    aboutMe?: string;
    jobTitle?: string;
    company?: string;
    location?: string;
    blogTitle?: string;
    blogDescription?: string;
  }>();

  const now = new Date().toISOString();
  const updateData: Record<string, unknown> = { updatedAt: now };
  if (body.displayName !== undefined) updateData.displayName = body.displayName;
  if (body.bio !== undefined) updateData.bio = body.bio;
  if (body.aboutMe !== undefined) updateData.aboutMe = body.aboutMe;
  if (body.jobTitle !== undefined) updateData.jobTitle = body.jobTitle;
  if (body.company !== undefined) updateData.company = body.company;
  if (body.location !== undefined) updateData.location = body.location;
  if (body.blogTitle !== undefined) updateData.blogTitle = body.blogTitle;
  if (body.blogDescription !== undefined) updateData.blogDescription = body.blogDescription;

  db.update(schema.owner).set(updateData).where(eq(schema.owner.id, ownerId)).run();

  // Sync siteSettings blog_title when blogTitle is changed
  if (body.blogTitle !== undefined) {
    const now2 = new Date().toISOString();
    const existing = db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, "blog_title"))
      .get();
    if (existing) {
      db.update(schema.siteSettings)
        .set({ value: body.blogTitle, updatedAt: now2 })
        .where(eq(schema.siteSettings.key, "blog_title"))
        .run();
    } else {
      db.insert(schema.siteSettings)
        .values({ id: generateId(), key: "blog_title", value: body.blogTitle, updatedAt: now2 })
        .run();
    }
  }

  const updated = db.select().from(schema.owner).where(eq(schema.owner.id, ownerId)).get();
  if (!updated) return c.json({ error: "Update failed." }, 500);
  const { passwordHash: _, ...ownerData } = updated;
  return c.json(ownerData);
});

settingsRoute.post("/profile/avatar", authMiddleware, async (c) => {
  const ownerId = c.get("ownerId");
  const formData = await c.req.formData();
  const file = formData.get("avatar") as File | null;
  if (!file) return c.json({ error: "Please select an image file." }, 400);

  const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  if (!allowedTypes.includes(file.type))
    return c.json({ error: "Only JPEG, PNG, WebP, and GIF formats are supported." }, 400);
  if (file.size > 5 * 1024 * 1024) return c.json({ error: "File size must not exceed 5MB." }, 400);

  const uploadsBase = path.join(process.cwd(), "uploads", "avatar");
  mkdirSync(path.join(uploadsBase, "original"), { recursive: true });
  mkdirSync(path.join(uploadsBase, "256"), { recursive: true });
  mkdirSync(path.join(uploadsBase, "192"), { recursive: true });
  mkdirSync(path.join(uploadsBase, "64"), { recursive: true });

  const uuid = generateId();
  const buffer = Buffer.from(await file.arrayBuffer());

  // Validate actual image bytes via sharp metadata (defends against decompression bombs and spoofed filenames/extensions)
  let ext: string;
  try {
    const metadata = await sharp(buffer, { limitInputPixels: SHARP_LIMIT_INPUT_PIXELS }).metadata();
    const mappedExt = AVATAR_FORMAT_EXTENSIONS[metadata.format];
    if (!mappedExt) {
      return c.json({ error: "Only JPEG, PNG, WebP, and GIF formats are supported." }, 400);
    }
    ext = mappedExt;
  } catch {
    return c.json({ error: "Invalid image file." }, 400);
  }

  // Decode and auto-orient once, then clone for each target variant
  const rotated = sharp(buffer, { limitInputPixels: SHARP_LIMIT_INPUT_PIXELS }).rotate();
  await Promise.all([
    rotated.clone().toFile(path.join(uploadsBase, "original", `${uuid}.${ext}`)),
    rotated
      .clone()
      .resize(256, 256, { fit: "cover" })
      .webp({ quality: 85 })
      .toFile(path.join(uploadsBase, "256", `${uuid}.webp`)),
    rotated
      .clone()
      .resize(192, 192, { fit: "cover" })
      .webp({ quality: 85 })
      .toFile(path.join(uploadsBase, "192", `${uuid}.webp`)),
    rotated
      .clone()
      .resize(64, 64, { fit: "cover" })
      .webp({ quality: 85 })
      .toFile(path.join(uploadsBase, "64", `${uuid}.webp`)),
  ]);

  const current = db.select().from(schema.owner).where(eq(schema.owner.id, ownerId)).get();
  removeAvatarFiles(current?.avatarUrl);

  const avatarUrl = `/uploads/avatar/256/${uuid}.webp`;
  db.update(schema.owner)
    .set({
      avatarUrl,
      avatarOriginalName: path.basename(file.name),
      avatarMimeType: file.type,
      avatarSizeBytes: file.size,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.owner.id, ownerId))
    .run();

  return c.json({ avatarUrl });
});

settingsRoute.delete("/profile/avatar", authMiddleware, (c) => {
  const ownerId = c.get("ownerId");
  const current = db.select().from(schema.owner).where(eq(schema.owner.id, ownerId)).get();
  // Remove orphaned avatar image files from disk when deleting avatar
  removeAvatarFiles(current?.avatarUrl);

  db.update(schema.owner)
    .set({
      avatarUrl: null,
      avatarOriginalName: null,
      avatarMimeType: null,
      avatarSizeBytes: null,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(schema.owner.id, ownerId))
    .run();
  return c.json({ message: "Avatar has been deleted." });
});

settingsRoute.get("/profile/social-links", (c) => {
  return c.json(db.select().from(schema.socialLinks).orderBy(schema.socialLinks.sortOrder).all());
});

settingsRoute.put("/profile/social-links", authMiddleware, async (c) => {
  const body = await c.req.json<{
    links: { platform: string; url: string; label?: string; sortOrder?: number }[];
  }>();

  // Validate each URL has safe protocol (http, https, or mailto)
  for (const link of body.links) {
    try {
      const parsed = new URL(link.url);
      if (
        parsed.protocol !== "http:" &&
        parsed.protocol !== "https:" &&
        parsed.protocol !== "mailto:"
      ) {
        return c.json(
          {
            error: `Invalid URL protocol for "${link.platform}". Only http, https, and mailto are allowed.`,
          },
          400,
        );
      }
    } catch {
      return c.json({ error: `Invalid URL for "${link.platform}".` }, 400);
    }
  }

  // Replace social links atomically inside a transaction
  db.transaction((tx) => {
    tx.delete(schema.socialLinks).run();
    for (const [i, link] of body.links.entries()) {
      tx.insert(schema.socialLinks)
        .values({
          id: generateId(),
          platform: link.platform,
          url: link.url,
          label: link.label ?? null,
          sortOrder: link.sortOrder ?? i,
        })
        .run();
    }
  });
  return c.json(db.select().from(schema.socialLinks).orderBy(schema.socialLinks.sortOrder).all());
});

// ============ Account (email/password) change ============
settingsRoute.put("/profile/account", authMiddleware, async (c) => {
  const ownerId = c.get("ownerId");
  const body = await c.req.json<{
    email?: string;
    currentPassword: string;
    newPassword?: string;
  }>();

  if (!body.currentPassword) {
    return c.json({ error: "Please enter your current password." }, 400);
  }

  const ownerRecord = db.select().from(schema.owner).where(eq(schema.owner.id, ownerId)).get();
  if (!ownerRecord) {
    return c.json({ error: "User not found." }, 404);
  }

  // Verify current password
  if (!verifyPassword(body.currentPassword, ownerRecord.passwordHash)) {
    return c.json({ error: "Current password is incorrect." }, 401);
  }

  // Check if new password is same as current
  if (body.newPassword && verifyPassword(body.newPassword, ownerRecord.passwordHash)) {
    return c.json({ error: "New password must be different from current password." }, 400);
  }

  const now = new Date().toISOString();
  const updateData: Record<string, unknown> = { updatedAt: now };

  let credentialsChanged = false;

  // Change email
  if (body.email !== undefined && body.email !== ownerRecord.email) {
    if (!body.email.includes("@")) {
      return c.json({ error: "Please enter a valid email address." }, 400);
    }
    updateData.email = body.email;
    credentialsChanged = true;
  }

  // Change password
  if (body.newPassword) {
    if (body.newPassword.length < 8) {
      return c.json({ error: "New password must be at least 8 characters long." }, 400);
    }
    updateData.passwordHash = hashPassword(body.newPassword);
    credentialsChanged = true;
  }

  // Bump tokenVersion to invalidate all previously issued sessions and refresh current cookie
  const nextTokenVersion = credentialsChanged
    ? ownerRecord.tokenVersion + 1
    : ownerRecord.tokenVersion;
  if (credentialsChanged) {
    updateData.tokenVersion = nextTokenVersion;
  }

  db.update(schema.owner).set(updateData).where(eq(schema.owner.id, ownerId)).run();

  if (credentialsChanged) {
    const freshToken = await createToken(ownerId, nextTokenVersion);
    setAuthCookie(c, freshToken);
  }

  const updated = db.select().from(schema.owner).where(eq(schema.owner.id, ownerId)).get();
  if (!updated) return c.json({ error: "Update failed." }, 500);
  const { passwordHash: _, ...ownerData } = updated;
  return c.json({ ...ownerData, message: "Account information has been updated." });
});

settingsRoute.get("/settings", optionalAuthMiddleware, (c) => {
  const isAdmin = Boolean(c.get("ownerId"));
  const settings = db.select().from(schema.siteSettings).all();
  const result: Record<string, string> = {};
  for (const s of settings) {
    // Never expose secret Slack webhook URL to unauthenticated callers
    if (!isAdmin && s.key === "notification_slack_webhook") continue;
    result[s.key] = s.value;
  }

  // If blog_title is not in siteSettings, get it from owner.blogTitle
  if (!result.blog_title) {
    const ownerRecord = db.select().from(schema.owner).limit(1).get();
    if (ownerRecord?.blogTitle) result.blog_title = ownerRecord.blogTitle;
  }

  return c.json(result);
});

settingsRoute.post("/settings/test-slack", authMiddleware, async (c) => {
  // Allow testing the unsaved webhook URL from the admin form, falling back to the saved DB setting
  const body = await c.req.json<{ webhookUrl?: string }>().catch(() => null);
  const bodyUrl = body?.webhookUrl?.trim();
  const savedUrl = db
    .select()
    .from(schema.siteSettings)
    .where(eq(schema.siteSettings.key, "notification_slack_webhook"))
    .get()?.value;
  const candidateUrl = bodyUrl && bodyUrl.length > 0 ? bodyUrl : (savedUrl ?? "");

  if (!candidateUrl) {
    return c.json({ error: "Slack webhook URL is not configured." }, 400);
  }

  // Restrict outbound test requests strictly to official Slack Incoming Webhook URLs
  if (!isValidSlackWebhookUrl(candidateUrl)) {
    return c.json({ error: "Invalid Slack webhook URL." }, 400);
  }

  try {
    const res = await sendSafeSlackWebhook(candidateUrl, {
      text: "✅ zlog 알림 테스트 성공! 댓글 알림이 정상적으로 설정되었습니다.",
    });
    if (!res.ok) {
      return c.json({ error: `Slack responded with ${res.status}` }, 502);
    }
    return c.json({ ok: true });
  } catch {
    return c.json({ error: "Failed to reach Slack webhook URL." }, 502);
  }
});

// Whitelist of allowed setting keys to prevent arbitrary data injection
const ALLOWED_SETTING_KEYS = new Set([
  "blog_title",
  "canonical_url",
  "seo_description",
  "seo_og_image",
  "posts_per_page",
  "comments_per_page",
  "comment_mode",
  "default_language",
  "default_theme",
  "font_family",
  "lazy_load_images",
  // Theme color customization keys used by ThemeCustomizer & AppLayout
  "primary_color",
  "accent_color",
  "surface_color_light",
  "surface_color_dark",
  "text_color_light",
  "text_color_dark",
  "header_bg_color_dark",
  "header_bg_color_light",
  "header_bg_image_dark",
  "header_bg_image_light",
  "header_image_alignment_dark",
  "header_image_alignment_light",
  "header_height",
  "footer_bg_color_dark",
  "footer_bg_color_light",
  "footer_bg_image_dark",
  "footer_bg_image_light",
  "footer_image_alignment_dark",
  "footer_image_alignment_light",
  "footer_height",
  "body_bg_color_dark",
  "body_bg_color_light",
  "body_bg_gradient_to_dark",
  "body_bg_gradient_to_light",
  "body_bg_gradient_direction_dark",
  "body_bg_gradient_direction_light",
  "body_bg_gradient_midpoint_dark",
  "body_bg_gradient_midpoint_light",
  "notification_slack_webhook",
  "webhook_sync_interval",
]);

settingsRoute.put("/settings", authMiddleware, async (c) => {
  const body = await c.req.json<Record<string, string>>();
  const now = new Date().toISOString();
  for (const [key, value] of Object.entries(body)) {
    // Skip keys not in whitelist or invalid values
    if (!ALLOWED_SETTING_KEYS.has(key)) continue;
    if (typeof value !== "string" || value.length > 2000) continue;
    if (key === "notification_slack_webhook" && value.trim() !== "") {
      if (!isValidSlackWebhookUrl(value.trim())) {
        return c.json({ error: "Invalid Slack webhook URL." }, 400);
      }
    }
    const existing = db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, key))
      .get();
    if (existing) {
      db.update(schema.siteSettings)
        .set({ value, updatedAt: now })
        .where(eq(schema.siteSettings.key, key))
        .run();
    } else {
      db.insert(schema.siteSettings).values({ id: generateId(), key, value, updatedAt: now }).run();
    }
  }
  // Reschedule background sync worker immediately when sync interval setting changes
  if (Object.prototype.hasOwnProperty.call(body, "webhook_sync_interval")) {
    startSyncWorker();
  }

  const settings = db.select().from(schema.siteSettings).all();
  const result: Record<string, string> = {};
  for (const s of settings) result[s.key] = s.value;
  return c.json(result);
});

export default settingsRoute;
