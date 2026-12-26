import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { OpenAPIHono } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { except } from "hono/combine";
import { serveStatic } from "@hono/node-server/serve-static";
import { Scalar } from "@scalar/hono-api-reference";
import { errorHandler } from "../middleware/errorHandler.js";
import { rateLimit } from "../middleware/rateLimit.js";
import auth from "../routes/auth.js";
import postsRoute from "../routes/posts/index.js";
import categoriesRoute from "../routes/categories.js";
import commentsRoute from "../routes/comments.js";
import settingsRoute from "../routes/settings.js";
import federationRoute from "../routes/federation.js";
import oauthRoute from "../routes/oauth.js";
import analyticsRoute from "../routes/analytics.js";
import uploadRoute from "../routes/upload/index.js";
import templatesRoute from "../routes/templates.js";
import { db } from "../db/index.js";
import * as schema from "../db/schema.js";
import { eq } from "drizzle-orm";
import { getRssFeed, getCategoryRssFeed } from "./rss.js";
import { handleSsr, getSitemap, getSiteSettings } from "./ssr.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "../../..");
const CLIENT_DIST = path.resolve(PROJECT_ROOT, "client/dist");

const getEnv = (key: string, defaultVal = "") => process.env[key] ?? defaultVal;

// Identify public peer-to-peer federation routes vs admin-authenticated federation management routes
const PUBLIC_FEDERATION_PATTERNS = [
  /^\/api\/federation\/info$/,
  /^\/api\/federation\/categories$/,
  /^\/api\/federation\/categories\/[^/]+\/posts$/,
  /^\/api\/federation\/posts\/[^/]+$/,
  /^\/api\/federation\/posts\/[^/]+\/view$/,
  /^\/api\/federation\/subscribe$/,
  /^\/api\/federation\/unsubscribe$/,
  /^\/api\/federation\/webhook$/,
];

function isPublicFederationPath(pathname: string): boolean {
  return PUBLIC_FEDERATION_PATTERNS.some((pattern) => pattern.test(pathname));
}

export function createApp() {
  const app = new OpenAPIHono();

  // Security headers (before CORS, skip CSP/X-Frame-Options for public federation endpoints)
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

    if (!isPublicFederationPath(c.req.path)) {
      c.header("X-Frame-Options", "SAMEORIGIN");
      c.header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; img-src 'self' data: https: blob:; font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com; frame-src https://www.youtube-nocookie.com https://codepen.io https://codesandbox.io; connect-src 'self' https:; object-src 'none'; base-uri 'self'",
      );
    }

    // HSTS only when behind TLS
    if (process.env.NODE_ENV === "production") {
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
  });

  // Apply credentialed site CORS to all routes EXCEPT public peer-to-peer federation endpoints
  app.use(
    "*",
    except(
      (c) => isPublicFederationPath(c.req.path),
      cors({
        origin: getEnv("SITE_URL", "http://localhost:5173"),
        allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allowHeaders: ["Content-Type", "Authorization"],
        credentials: true,
      }),
    ),
  );

  // Public peer-to-peer federation endpoints allow wildcard cross-origin GET/POST only
  app.use(
    "/api/federation/*",
    except(
      (c) => !isPublicFederationPath(c.req.path),
      cors({
        origin: "*",
        allowMethods: ["GET", "POST", "OPTIONS"],
        allowHeaders: [
          "Content-Type",
          "X-Zlog-Subscriber-Url",
          "X-Zlog-Signature",
          "X-Zlog-Timestamp",
        ],
      }),
    ),
  );

  app.use("/uploads/*", serveStatic({ root: "./" }));
  app.use("/assets/*", serveStatic({ root: CLIENT_DIST }));
  app.use("/favicons/*", serveStatic({ root: CLIENT_DIST }));
  app.use("/images/*", serveStatic({ root: CLIENT_DIST }));

  // Dynamic PWA manifest
  app.get("/site.webmanifest", (c) => {
    const siteUrl = process.env.SITE_URL ?? "http://localhost:3000";
    const ownerRecord = db.select().from(schema.owner).get();
    const settings = getSiteSettings();
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    const blogTitle = settings.blog_title ?? ownerRecord?.blogTitle ?? "zlog";
    const blogDesc =
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      (settings.seo_description?.trim() ? settings.seo_description : null) ??
      ownerRecord?.blogDescription ??
      "A personal blog powered by zlog";

    const themeColorRow = db
      .select()
      .from(schema.siteSettings)
      .where(eq(schema.siteSettings.key, "header_bg_color_dark"))
      .get();
    const themeColor = themeColorRow?.value ?? "#6C5CE7";

    const icons: { src: string; sizes: string; type: string; purpose: string }[] = [];
    if (ownerRecord?.avatarUrl) {
      const uuid = ownerRecord.avatarUrl.split("/").pop()?.replace(".webp", "") ?? "";
      icons.push(
        {
          src: `${siteUrl}/uploads/avatar/192/${uuid}.webp`,
          sizes: "192x192",
          type: "image/webp",
          purpose: "any maskable",
        },
        {
          src: `${siteUrl}/uploads/avatar/256/${uuid}.webp`,
          sizes: "256x256",
          type: "image/webp",
          purpose: "any maskable",
        },
      );
    } else {
      icons.push({
        src: "/favicons/favicon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any maskable",
      });
    }

    const manifest = {
      name: blogTitle,
      short_name: blogTitle.length > 12 ? blogTitle.slice(0, 12) : blogTitle,
      id: "/",
      description: blogDesc,
      start_url: "/",
      scope: "/",
      display: "standalone" as const,
      display_override: ["window-controls-overlay", "standalone", "minimal-ui"],
      background_color: themeColor,
      theme_color: themeColor,
      icons,
    };

    c.header("Content-Type", "application/manifest+json");
    c.header("Cache-Control", "public, max-age=3600");
    return c.body(JSON.stringify(manifest));
  });

  app.get("/sw.js", serveStatic({ root: CLIENT_DIST, path: "sw.js" }));

  // Rate limiting per endpoint & HTTP method so read endpoints (GET comments) are never throttled by write limits
  app.post("/api/auth/login", rateLimit("auth-login", { max: 5, windowMs: 60_000 }));
  app.post(
    "/api/posts/:postId/comments",
    rateLimit("comments-create", { max: 10, windowMs: 60_000 }),
  );
  app.put("/api/comments/:id", rateLimit("comments-mutate", { max: 20, windowMs: 60_000 }));
  app.delete("/api/comments/:id", rateLimit("comments-mutate", { max: 20, windowMs: 60_000 }));
  app.post("/api/comments/:id/like", rateLimit("comment-like", { max: 30, windowMs: 60_000 }));
  app.post("/api/posts/:id/like", rateLimit("post-like", { max: 30, windowMs: 60_000 }));
  app.post("/api/analytics/visit", rateLimit("analytics-visit", { max: 30, windowMs: 60_000 }));
  app.post("/api/federation/webhook", rateLimit("fed-webhook", { max: 60, windowMs: 60_000 }));
  app.post("/api/federation/subscribe", rateLimit("fed-subscribe", { max: 10, windowMs: 60_000 }));
  app.post(
    "/api/federation/posts/:id/view",
    rateLimit("fed-post-view", { max: 60, windowMs: 60_000 }),
  );
  app.use("/api/upload/*", rateLimit("upload", { max: 20, windowMs: 60_000 }));

  // Mount Routes
  app.route("/api/auth", auth);
  app.route("/api/posts", postsRoute);
  app.route("/api/categories", categoriesRoute);
  app.route("/api", commentsRoute);
  app.route("/api", settingsRoute);
  app.route("/api/federation", federationRoute);
  app.route("/api/oauth", oauthRoute);
  app.route("/api/analytics", analyticsRoute);
  app.route("/api/upload", uploadRoute);
  app.route("/api/templates", templatesRoute);

  app.get("/api/health", (c) => {
    return c.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // Robots.txt
  app.get("/robots.txt", (c) => {
    const settings = getSiteSettings();
    /* eslint-disable @typescript-eslint/no-unnecessary-condition */
    const siteUrl = (
      settings.canonical_url ??
      process.env.SITE_URL ??
      "http://localhost:3000"
    ).replace(/\/$/, "");
    /* eslint-enable @typescript-eslint/no-unnecessary-condition */
    return c.text(`User-agent: *
Allow: /

Disallow: /api/
Disallow: /assets/
Disallow: /favicons/
Disallow: /sw.js
Disallow: /site.webmanifest

Sitemap: ${siteUrl}/sitemap.xml`);
  });

  // Sitemap
  app.get("/sitemap.xml", (c) => {
    const settings = getSiteSettings();
    /* eslint-disable @typescript-eslint/no-unnecessary-condition */
    const siteUrl = (
      settings.canonical_url ??
      process.env.SITE_URL ??
      "http://localhost:3000"
    ).replace(/\/$/, "");
    /* eslint-enable @typescript-eslint/no-unnecessary-condition */
    c.header("Content-Type", "application/xml");
    return c.body(getSitemap(siteUrl));
  });

  // RSS Feed (Full)
  app.get("/rss.xml", (c) => {
    const siteUrl = process.env.SITE_URL ?? "http://localhost:3000";
    const settings = getSiteSettings();
    const xml = getRssFeed(siteUrl, settings);
    c.header("Content-Type", "application/rss+xml; charset=utf-8");
    return c.body(xml);
  });

  // RSS Feed (Category)
  app.get("/category/:slug/rss.xml", (c) => {
    const siteUrl = process.env.SITE_URL ?? "http://localhost:3000";
    const slug = c.req.param("slug");
    const settings = getSiteSettings();
    const xml = getCategoryRssFeed(siteUrl, slug, settings);
    if (!xml) {
      c.header("Content-Type", "application/rss+xml; charset=utf-8");
      return c.body(
        `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Not Found</title></channel></rss>`,
      );
    }
    c.header("Content-Type", "application/rss+xml; charset=utf-8");
    return c.body(xml);
  });

  // OpenAPI Documentation (Dev only)
  if (process.env.NODE_ENV !== "production") {
    app.doc("/doc", {
      openapi: "3.0.0",
      info: {
        version: "1.0.0",
        title: "ZLog API",
        description: "API Documentation for ZLog Blog Platform",
      },
    });

    app.get("/reference", Scalar({ url: "/doc" }));
  }

  // SSR Fallback (Must be last; skip /api/* so unmatched API routes fall through to JSON 404 handler)
  let indexHtmlTemplate = "";
  app.get("*", async (c, next) => {
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
      return next();
    }
    if (!indexHtmlTemplate) {
      const filePath = path.join(CLIENT_DIST, "index.html");
      if (!fs.existsSync(filePath)) {
        return c.text("Not Found", 404);
      }
      indexHtmlTemplate = fs.readFileSync(filePath, "utf-8");
    }

    const settings = getSiteSettings();
    const siteUrl = process.env.SITE_URL ?? "http://localhost:3000";
    const url = new URL(c.req.url);
    const pathname = url.pathname;

    const html = handleSsr(pathname, url, indexHtmlTemplate, settings, siteUrl);
    return c.html(html);
  });

  app.onError(errorHandler);

  app.notFound((c) => {
    // If it's an API request, return JSON
    if (c.req.path === "/api" || c.req.path.startsWith("/api/")) {
      return c.json({ success: false, error: { code: "NOT_FOUND", message: "Not Found" } }, 404);
    }
    // Otherwise let the SSR handler pick it up (though wildcard handles it usually)
    return c.text("Not Found", 404);
  });

  return app;
}
