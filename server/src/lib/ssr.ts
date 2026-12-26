import { db } from "../db/index.js";
import * as schema from "../db/schema.js";
import { eq, desc, or, isNull, and } from "drizzle-orm";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXml(str: string): string {
  return escapeHtml(str).replace(/'/g, "&apos;");
}

/** Serialize JSON-LD safely inside <script> tags to prevent </script> breakout XSS */
function safeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function getSiteSettings(): Record<string, string> {
  const rows = db.select().from(schema.siteSettings).all();
  const map: Record<string, string> = {};
  for (const r of rows) map[r.key] = r.value;
  if (!map.blog_title) {
    const owner = db.select().from(schema.owner).limit(1).get();
    if (owner?.blogTitle) map.blog_title = owner.blogTitle;
  }
  return map;
}

// Font CDN URLs — must stay in sync with client/src/shared/lib/fonts/index.ts
const FONT_CDN_MAP: Record<string, string> = {
  // Use dynamic-subset CSS for faster LCP instead of downloading the full CJK font payload
  pretendard:
    "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css",
  "nanum-square-neo": "https://cdn.jsdelivr.net/gh/moonspam/NanumSquareNeo@1.0/nanumsquareneo.css",
  "noto-sans-kr":
    "https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@300;400;500;700&display=swap",
  "nanum-myeongjo":
    "https://fonts.googleapis.com/css2?family=Nanum+Myeongjo:wght@400;700;800&display=swap",
};

interface SsrMeta {
  title: string;
  description?: string;
  image?: string;
  canonicalUrl: string;
  ogType: string;
  jsonLd?: Record<string, unknown>;
}

function buildSsrTags(meta: SsrMeta): string {
  const lines: string[] = [];
  lines.push(`<title>${escapeHtml(meta.title)}</title>`);
  lines.push(`<link rel="canonical" href="${escapeHtml(meta.canonicalUrl)}" />`);
  if (meta.description) {
    lines.push(`<meta name="description" content="${escapeHtml(meta.description)}" />`);
  }
  lines.push(`<meta property="og:title" content="${escapeHtml(meta.title)}" />`);
  if (meta.description) {
    lines.push(`<meta property="og:description" content="${escapeHtml(meta.description)}" />`);
  }
  if (meta.image) {
    lines.push(`<meta property="og:image" content="${escapeHtml(meta.image)}" />`);
  }
  lines.push(`<meta property="og:type" content="${escapeHtml(meta.ogType)}" />`);
  lines.push(`<meta property="og:url" content="${escapeHtml(meta.canonicalUrl)}" />`);
  lines.push(`<meta name="twitter:card" content="summary_large_image" />`);
  lines.push(`<meta name="twitter:title" content="${escapeHtml(meta.title)}" />`);
  if (meta.description) {
    lines.push(`<meta name="twitter:description" content="${escapeHtml(meta.description)}" />`);
  }
  if (meta.image) {
    lines.push(`<meta name="twitter:image" content="${escapeHtml(meta.image)}" />`);
  }
  if (meta.jsonLd) {
    lines.push(`<script type="application/ld+json">${safeJsonLd(meta.jsonLd)}</script>`);
  }
  return lines.join("\n    ");
}

function toAbsoluteUrl(url: string | undefined, base: string): string | undefined {
  if (!url) return url;
  if (url.startsWith("/")) return base + url;
  return url;
}

function buildCategoryMeta(
  cat: { name: string; slug: string; description: string | null; isPublic: boolean },
  blogTitle: string,
  seoDesc: string | undefined,
  seoImage: string | undefined,
  canonicalBase: string,
): SsrMeta {
  const catDesc = cat.description ?? seoDesc;
  const encodedCatSlug = encodeURIComponent(cat.slug);
  return {
    title: `${blogTitle} - ${cat.name}`,
    description: catDesc,
    image: toAbsoluteUrl(seoImage, canonicalBase),
    canonicalUrl: `${canonicalBase}/category/${encodedCatSlug}`,
    ogType: "website",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: cat.name,
      ...(catDesc && { description: catDesc }),
      url: `${canonicalBase}/category/${encodedCatSlug}`,
      isPartOf: { "@type": "WebSite", name: blogTitle, url: canonicalBase },
    },
  };
}

function buildPageMeta(
  pathname: string,
  url: URL,
  blogTitle: string,
  seoDesc: string | undefined,
  seoImage: string | undefined,
  canonicalBase: string,
): SsrMeta {
  const defaultMeta: SsrMeta = {
    title: blogTitle,
    description: seoDesc,
    image: toAbsoluteUrl(seoImage, canonicalBase),
    canonicalUrl: `${canonicalBase}${pathname}`,
    ogType: "website",
  };

  const postMatch = /^\/posts\/([^/]+)$/.exec(pathname);
  if (postMatch?.[1]) {
    // Decode percent-encoded slugs (e.g. Korean slugs) before DB lookup
    const slug = safeDecodeSegment(postMatch[1]);
    const post = db.select().from(schema.posts).where(eq(schema.posts.slug, slug)).get();
    if (post?.status === "published") {
      const category = post.categoryId
        ? db
            .select({
              name: schema.categories.name,
              slug: schema.categories.slug,
              isPublic: schema.categories.isPublic,
            })
            .from(schema.categories)
            .where(eq(schema.categories.id, post.categoryId))
            .get()
        : null;

      if (category && !category.isPublic) {
        return defaultMeta;
      }

      const tagRows = db
        .select({ name: schema.tags.name })
        .from(schema.postTags)
        .innerJoin(schema.tags, eq(schema.postTags.tagId, schema.tags.id))
        .where(eq(schema.postTags.postId, post.id))
        .all();
      const ownerRecord = db
        .select({ displayName: schema.owner.displayName })
        .from(schema.owner)
        .limit(1)
        .get();
      const authorName = ownerRecord?.displayName ?? blogTitle;
      const encodedPostSlug = encodeURIComponent(post.slug);
      const postCanonical = `${canonicalBase}/posts/${encodedPostSlug}`;
      const postDesc = post.excerpt ?? seoDesc;
      const postImage = toAbsoluteUrl(post.coverImage ?? seoImage, canonicalBase);
      return {
        title: `${blogTitle} - ${post.title}`,
        description: postDesc,
        image: postImage,
        canonicalUrl: postCanonical,
        ogType: "article",
        jsonLd: {
          "@context": "https://schema.org",
          "@type": "BlogPosting",
          headline: post.title,
          ...(postDesc && { description: postDesc }),
          ...(postImage && { image: postImage }),
          datePublished: post.createdAt,
          dateModified: post.updatedAt,
          author: { "@type": "Person", name: authorName, url: `${canonicalBase}/profile` },
          publisher: {
            "@type": "Organization",
            name: blogTitle,
            logo: { "@type": "ImageObject", url: `${canonicalBase}/favicons/favicon.svg` },
          },
          mainEntityOfPage: { "@type": "WebPage", "@id": postCanonical },
          ...(category && { articleSection: category.name }),
          ...(tagRows.length > 0 && { keywords: tagRows.map((t) => t.name) }),
        },
      };
    }
    return defaultMeta;
  }

  const catMatch = /^\/category\/([^/]+)$/.exec(pathname);
  if (catMatch?.[1]) {
    const catSlug = safeDecodeSegment(catMatch[1]);
    const cat = db
      .select()
      .from(schema.categories)
      .where(eq(schema.categories.slug, catSlug))
      .get();
    if (cat?.isPublic) return buildCategoryMeta(cat, blogTitle, seoDesc, seoImage, canonicalBase);
    return defaultMeta;
  }

  const queryCat = url.searchParams.get("category");
  if (pathname === "/" && queryCat) {
    const cat = db
      .select()
      .from(schema.categories)
      .where(eq(schema.categories.slug, queryCat))
      .get();
    if (cat?.isPublic) return buildCategoryMeta(cat, blogTitle, seoDesc, seoImage, canonicalBase);
    return { ...defaultMeta, canonicalUrl: canonicalBase };
  }

  if (pathname === "/") {
    const absoluteSeoImage = toAbsoluteUrl(seoImage, canonicalBase);
    return {
      title: blogTitle,
      description: seoDesc,
      image: absoluteSeoImage,
      canonicalUrl: canonicalBase,
      ogType: "website",
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: blogTitle,
        url: canonicalBase,
        ...(seoDesc && { description: seoDesc }),
        ...(absoluteSeoImage && { image: absoluteSeoImage }),
        potentialAction: {
          "@type": "SearchAction",
          target: {
            "@type": "EntryPoint",
            urlTemplate: `${canonicalBase}/?search={search_term_string}`,
          },
          "query-input": "required name=search_term_string",
        },
      },
    };
  }

  return defaultMeta;
}

export function handleSsr(
  pathname: string,
  url: URL,
  indexHtmlTemplate: string,
  settings: Record<string, string>,
  siteUrl: string,
) {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  const blogTitle = settings.blog_title ?? "zlog";
  const seoDesc = settings.seo_description;
  const seoImage = settings.seo_og_image;
  // Fall back to siteUrl when canonical_url is empty/whitespace
  const rawCanonical = (settings.canonical_url as string | undefined)?.trim();
  const fallbackBase = siteUrl.trim().length > 0 ? siteUrl : "http://localhost:3000";
  const canonicalBase = (
    rawCanonical && rawCanonical.length > 0 ? rawCanonical : fallbackBase
  ).replace(/\/$/, "");

  const meta = buildPageMeta(pathname, url, blogTitle, seoDesc, seoImage, canonicalBase);

  // Preload font CSS to break JS→API→font dependency chain
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  const fontKey = settings.font_family ?? "";
  const fontCdn = FONT_CDN_MAP[fontKey];
  // Match client id="font-{key}" so client applyFont() never injects a duplicate stylesheet
  const fontPreload = fontCdn
    ? `\n    <link rel="preload" as="style" href="${escapeHtml(fontCdn)}" crossorigin />\n    <link rel="stylesheet" id="font-${escapeHtml(fontKey)}" href="${escapeHtml(fontCdn)}" crossorigin />`
    : "";

  return indexHtmlTemplate.replace("<!--SSR_META-->", buildSsrTags(meta) + fontPreload);
}

export function getSitemap(siteUrl: string) {
  const posts = db
    .select({ slug: schema.posts.slug, updatedAt: schema.posts.updatedAt })
    .from(schema.posts)
    .leftJoin(schema.categories, eq(schema.posts.categoryId, schema.categories.id))
    .where(
      and(
        eq(schema.posts.status, "published"),
        or(isNull(schema.posts.categoryId), eq(schema.categories.isPublic, true)),
      ),
    )
    .orderBy(desc(schema.posts.createdAt))
    .limit(49000)
    .all();

  const categories = db
    .select({ slug: schema.categories.slug })
    .from(schema.categories)
    .where(eq(schema.categories.isPublic, true))
    .all();

  const safeSiteUrl = escapeXml(siteUrl);
  const urls = [
    `<url><loc>${safeSiteUrl}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
    `<url><loc>${safeSiteUrl}/profile</loc><changefreq>weekly</changefreq><priority>0.7</priority></url>`,
    ...categories.map(
      (cat) =>
        `<url><loc>${safeSiteUrl}/category/${escapeXml(encodeURIComponent(cat.slug))}</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>`,
    ),
    ...posts.map(
      (post) =>
        `<url><loc>${safeSiteUrl}/posts/${escapeXml(encodeURIComponent(post.slug))}</loc><lastmod>${escapeXml(post.updatedAt)}</lastmod><changefreq>weekly</changefreq><priority>0.9</priority></url>`,
    ),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>`;
}
