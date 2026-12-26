import { Hono } from "hono";
import { db } from "../db/index.js";
import * as schema from "../db/schema.js";
import { eq, sql, asc, inArray, like, and } from "drizzle-orm";
import { authMiddleware, optionalAuthMiddleware } from "../middleware/auth.js";
import { generateId } from "../lib/uuid.js";
import { createSlug, createUniqueSlug } from "../lib/slug.js";
import type { AppVariables } from "../types/env.js";

const categoriesRoute = new Hono<{ Variables: AppVariables }>();

categoriesRoute.get("/", optionalAuthMiddleware, (c) => {
  const ownerId = c.get("ownerId");
  const isAdmin = !!ownerId;

  const cats = db
    .select()
    .from(schema.categories)
    .where(isAdmin ? undefined : eq(schema.categories.isPublic, true))
    .orderBy(asc(schema.categories.sortOrder), asc(schema.categories.name))
    .all();

  const catIds = cats.map((c) => c.id);

  // Batch: post counts per category (single query)
  const postCountMap = new Map<string, number>();
  if (catIds.length > 0) {
    const rows = db
      .select({
        categoryId: schema.posts.categoryId,
        count: sql<number>`count(*)`,
      })
      .from(schema.posts)
      .where(and(inArray(schema.posts.categoryId, catIds), eq(schema.posts.status, "published")))
      .groupBy(schema.posts.categoryId)
      .all();
    for (const r of rows) {
      if (r.categoryId) postCountMap.set(r.categoryId, r.count);
    }
  }

  // Batch: active follower counts per category (single query)
  const followerCountMap = new Map<string, number>();
  if (catIds.length > 0) {
    const rows = db
      .select({
        categoryId: schema.subscribers.categoryId,
        count: sql<number>`count(*)`,
      })
      .from(schema.subscribers)
      .where(
        and(inArray(schema.subscribers.categoryId, catIds), eq(schema.subscribers.isActive, true)),
      )
      .groupBy(schema.subscribers.categoryId)
      .all();
    for (const r of rows) {
      followerCountMap.set(r.categoryId, r.count);
    }
  }

  const result = cats.map((cat) => ({
    ...cat,
    postCount: postCountMap.get(cat.id) ?? 0,
    followerCount: followerCountMap.get(cat.id) ?? 0,
  }));

  return c.json(result);
});

categoriesRoute.get("/:slug", optionalAuthMiddleware, (c) => {
  const slug = c.req.param("slug") ?? "";
  const ownerId = c.get("ownerId");
  const isAdmin = !!ownerId;

  const cat = db
    .select()
    .from(schema.categories)
    .where(
      and(
        eq(schema.categories.slug, slug),
        isAdmin ? undefined : eq(schema.categories.isPublic, true),
      ),
    )
    .get();

  if (!cat) {
    return c.json({ error: "Category not found." }, 404);
  }

  const postCountResult = db
    .select({ count: sql<number>`count(*)` })
    .from(schema.posts)
    .where(and(eq(schema.posts.categoryId, cat.id), eq(schema.posts.status, "published")))
    .get();

  const followerCountResult = db
    .select({ count: sql<number>`count(*)` })
    .from(schema.subscribers)
    .where(and(eq(schema.subscribers.categoryId, cat.id), eq(schema.subscribers.isActive, true)))
    .get();

  return c.json({
    ...cat,
    postCount: postCountResult?.count ?? 0,
    followerCount: followerCountResult?.count ?? 0,
  });
});

categoriesRoute.post("/", authMiddleware, async (c) => {
  const body = await c.req.json<{
    name: string;
    description?: string;
    longDescription?: string;
    coverImage?: string;
    isPublic?: boolean;
  }>();

  if (!body.name) {
    return c.json({ error: "Category name is required." }, 400);
  }

  const baseSlug = createSlug(body.name);
  const conflicting = db
    .select({ slug: schema.categories.slug })
    .from(schema.categories)
    .where(like(schema.categories.slug, `${baseSlug}%`))
    .all()
    .map((c) => c.slug);
  const slug = createUniqueSlug(body.name, conflicting);
  const now = new Date().toISOString();
  const id = generateId();

  db.insert(schema.categories)
    .values({
      id,
      name: body.name,
      slug,
      description: body.description ?? null,
      longDescription: body.longDescription ?? null,
      coverImage: body.coverImage ?? null,
      isPublic: body.isPublic ?? true,
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const newCat = db.select().from(schema.categories).where(eq(schema.categories.id, id)).get();
  return c.json(newCat, 201);
});

categoriesRoute.put("/:id", authMiddleware, async (c) => {
  const id = c.req.param("id") ?? "";
  const body = await c.req.json<{
    name?: string;
    description?: string;
    longDescription?: string;
    coverImage?: string;
    isPublic?: boolean;
    sortOrder?: number;
  }>();

  const existing = db.select().from(schema.categories).where(eq(schema.categories.id, id)).get();
  if (!existing) {
    return c.json({ error: "Category not found." }, 404);
  }

  const now = new Date().toISOString();
  const updateData: Record<string, unknown> = { updatedAt: now };

  if (body.name !== undefined) {
    updateData.name = body.name;
    if (body.name !== existing.name) {
      const newBase = createSlug(body.name);
      const conflicting = db
        .select({ slug: schema.categories.slug })
        .from(schema.categories)
        .where(like(schema.categories.slug, `${newBase}%`))
        .all()
        .map((c) => c.slug)
        .filter((s) => s !== existing.slug);
      updateData.slug = createUniqueSlug(body.name, conflicting);
    }
  }
  if (body.description !== undefined) updateData.description = body.description;
  if (body.longDescription !== undefined) updateData.longDescription = body.longDescription;
  if (body.coverImage !== undefined) updateData.coverImage = body.coverImage;
  if (body.isPublic !== undefined) updateData.isPublic = body.isPublic;
  if (body.sortOrder !== undefined) updateData.sortOrder = body.sortOrder;

  db.transaction((tx) => {
    tx.update(schema.categories).set(updateData).where(eq(schema.categories.id, id)).run();
    // Deactivate federation subscribers immediately when a category becomes secret
    if (body.isPublic === false) {
      tx.update(schema.subscribers)
        .set({ isActive: false })
        .where(eq(schema.subscribers.categoryId, id))
        .run();
    }
  });
  const result = db.select().from(schema.categories).where(eq(schema.categories.id, id)).get();
  return c.json(result);
});

categoriesRoute.delete("/:id", authMiddleware, async (c) => {
  const id = c.req.param("id") ?? "";
  const existing = db.select().from(schema.categories).where(eq(schema.categories.id, id)).get();
  if (!existing) {
    return c.json({ error: "Category not found." }, 404);
  }

  const body = (await c.req.json().catch(() => ({}))) as { targetCategoryId?: string };

  // Validate post count, migration target, and delete atomically inside a transaction
  const outcome = db.transaction(
    (
      tx,
    ):
      | { ok: true }
      | {
          ok: false;
          status: 400 | 404 | 409;
          payload: Record<string, unknown>;
        } => {
      // Guard: cannot delete the last remaining category
      const totalCategories =
        tx
          .select({ count: sql<number>`count(*)` })
          .from(schema.categories)
          .get()?.count ?? 0;
      if (totalCategories <= 1) {
        return {
          ok: false,
          status: 400,
          payload: { error: "Cannot delete the last category.", code: "LAST_CATEGORY" },
        };
      }

      // Count posts in this category (all statuses, not just published)
      const postCount =
        tx
          .select({ count: sql<number>`count(*)` })
          .from(schema.posts)
          .where(eq(schema.posts.categoryId, id))
          .get()?.count ?? 0;

      if (postCount > 0) {
        const targetCategoryId = body.targetCategoryId;
        if (!targetCategoryId) {
          return {
            ok: false,
            status: 409,
            payload: {
              error: "Posts exist. Provide targetCategoryId.",
              code: "POSTS_EXIST",
              postCount,
            },
          };
        }

        // Prevent self-migration which would nullify categoryId on CASCADE delete
        if (targetCategoryId === id) {
          return {
            ok: false,
            status: 400,
            payload: {
              error: "Target category must be different from the category being deleted.",
            },
          };
        }

        const target = tx
          .select()
          .from(schema.categories)
          .where(eq(schema.categories.id, targetCategoryId))
          .get();
        if (!target) {
          return {
            ok: false,
            status: 404,
            payload: { error: "Target category not found." },
          };
        }

        tx.update(schema.posts)
          .set({ categoryId: targetCategoryId })
          .where(eq(schema.posts.categoryId, id))
          .run();
      }

      tx.delete(schema.categories).where(eq(schema.categories.id, id)).run();
      return { ok: true };
    },
  );

  if (!outcome.ok) {
    return c.json(outcome.payload, outcome.status);
  }

  return c.json({ message: "Category has been deleted." });
});

export default categoriesRoute;
