import { useEffect, useMemo, useState } from "react";
import { useParams, Link, useNavigate, useLocation } from "react-router";
import { Calendar, Clock, ArrowLeft, ExternalLink } from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  DefaultAvatar,
  Skeleton,
  LazyImage,
  useToast,
  OfflineFallback,
  NotFoundFallback,
  ReadingProgressBar,
  TableOfContentsSidebar,
  MobileTableOfContents,
  extractTocItems,
} from "@/shared/ui";
import type { TocItem } from "@/shared/ui";
import { SEOHead } from "@/features/site-settings/ui/SEOHead";
import { sanitizeHtml } from "@/shared/lib/security/sanitize";
import { api } from "@/shared/api/client";
import { formatDate } from "@/shared/lib/formatDate";
import { parseMarkdown } from "@/shared/lib/markdown/parser";
import { estimateReadingTime } from "@/shared/lib/readingTime";
import { useI18n } from "@/shared/i18n";
import { getErrorMessage } from "@/shared/lib/getErrorMessage";
import { RemoteCommentList } from "./RemoteCommentList";
import { getVisitorId } from "@/shared/lib/visitorId";

interface RemotePost {
  id: string;
  remoteUri: string;
  title: string;
  slug: string;
  content: string;
  excerpt: string | null;
  coverImage: string | null;
  coverImageWidth: number | null;
  coverImageHeight: number | null;
  remoteStatus: string;
  authorName: string | null;
  remoteCreatedAt: string;
  remoteUpdatedAt: string;
  localCategoryId: string | null;
  remoteBlog: {
    siteUrl: string;
    displayName: string | null;
    blogTitle: string | null;
    avatarUrl: string | null;
  } | null;
}

// Restrict external hrefs strictly to http/https to prevent javascript: URI XSS from remote blogs
function toSafeHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

// Keep hero cover natural for wide banners while preventing overly tall portrait covers
function getHeroAspectRatio(width?: number | null, height?: number | null): string {
  if (!width || !height || width <= 0 || height <= 0) {
    return "16 / 9";
  }
  const ratio = width / height;
  if (ratio < 1.6) {
    return "16 / 10";
  }
  return `${width} / ${height}`;
}

export default function RemotePostDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const { showToast } = useToast();
  const backTo = (location.state as { from?: string } | null)?.from ?? "/";
  const [post, setPost] = useState<RemotePost | null>(null);
  const [htmlContent, setHtmlContent] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tocItems, setTocItems] = useState<TocItem[]>([]);
  const [activeTocId, setActiveTocId] = useState("");

  const sanitizedContent = useMemo(() => sanitizeHtml(htmlContent), [htmlContent]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const isAborted = () => controller.signal.aborted;
    // Reset stale error and post state on route param change
    setError(null);
    setPost(null);
    setHtmlContent("");
    setIsLoading(true);
    void api
      .get<RemotePost>(`/federation/remote-posts/${id}`)
      .then(async (data) => {
        if (isAborted()) return;
        // If the original has been deleted
        if (data.remoteStatus === "deleted") {
          showToast(useI18n.getState().t("remote_post_deleted_alert"), "info");
          void navigate("/");
          return;
        }
        setPost(data);
        const parsed = await parseMarkdown(data.content);
        if (isAborted()) return;
        setHtmlContent(parsed);
        setIsLoading(false);

        // Record visit to the original blog only for validated http/https origins
        const safeSiteUrl = toSafeHttpUrl(data.remoteBlog?.siteUrl);
        if (data.remoteUri && safeSiteUrl) {
          const uriParts = data.remoteUri.split("/posts/");
          const originalPostId = uriParts.length > 1 ? uriParts[uriParts.length - 1] : null;
          if (originalPostId && /^[a-zA-Z0-9_-]+$/.test(originalPostId)) {
            const origin = safeSiteUrl.replace(/\/+$/, "");
            void fetch(`${origin}/api/federation/posts/${originalPostId}/view`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                visitorId: getVisitorId(),
                subscriberUrl: window.location.origin,
              }),
            }).catch(() => null); // Silently fail if original blog is down or doesn't support this
          }
        }
      })
      .catch((err: unknown) => {
        if (isAborted()) return;
        setError(getErrorMessage(err, "Failed to load remote post"));
        setIsLoading(false);
      });
    return () => {
      controller.abort();
    };
    // Exclude i18n `t` so language switch never refetches or re-counts federated views
  }, [id, navigate, showToast]);

  // Extract TOC headings from rendered HTML to match PostDetailPage reading UX
  useEffect(() => {
    const items = extractTocItems(htmlContent);
    setTocItems(items);
    setActiveTocId(items[0]?.id ?? "");
  }, [htmlContent]);

  // Track active heading in viewport for sticky TOC highlight
  useEffect(() => {
    if (tocItems.length < 2) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActiveTocId(entry.target.id);
          }
        }
      },
      { rootMargin: "-80px 0px -80% 0px", threshold: 0 },
    );
    for (const item of tocItems) {
      const el = document.getElementById(item.id);
      if (el) observer.observe(el);
    }
    return () => {
      observer.disconnect();
    };
  }, [tocItems]);

  if (isLoading) {
    return (
      <div className="flex w-full items-start gap-8">
        <div className="min-w-0 flex-1 space-y-5">
          <Skeleton className="h-8 w-28 rounded-lg" />
          <div className="space-y-3">
            <Skeleton className="h-9 w-4/5" />
            <Skeleton className="h-4 w-1/2" />
          </div>
          <Skeleton className="aspect-[2/1] w-full rounded-2xl" />
          <div className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6 sm:p-9">
            <Skeleton className="h-48 w-full" />
          </div>
        </div>
        <div className="hidden w-64 shrink-0 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-5 lg:block">
          <Skeleton className="mb-3 h-4 w-20" />
          <div className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !post) {
    if (error === "Offline") {
      return <OfflineFallback />;
    }
    return <NotFoundFallback title={t("post_not_found")} message={error ?? undefined} />;
  }

  const safeRemoteUri = toSafeHttpUrl(post.remoteUri);
  const safeRemoteSiteUrl = toSafeHttpUrl(post.remoteBlog?.siteUrl);
  const hasToc = tocItems.length >= 2;
  const heroAspectRatio = getHeroAspectRatio(post.coverImageWidth, post.coverImageHeight);
  const readingMinutes = estimateReadingTime(post.content);
  const scrollToComments = () => {
    document.getElementById("comments")?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <div className="w-full min-w-0">
      <ReadingProgressBar />
      <SEOHead title={post.title} description={post.excerpt ?? undefined} />

      {/* Full max-w-6xl two-column layout matching PostDetailPage */}
      <div className={hasToc ? "flex items-start gap-8" : ""}>
        <article className={hasToc ? "min-w-0 flex-1" : "mx-auto w-full max-w-4xl min-w-0"}>
          {/* Top utility bar */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2" data-print-hide>
            <Button variant="ghost" size="sm" asChild>
              <Link to={backTo}>
                <ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                {t("post_go_list")}
              </Link>
            </Button>
            {safeRemoteUri && (
              <a
                href={safeRemoteUri}
                target="_blank"
                rel="noopener noreferrer"
                className="border-border bg-surface text-primary hover:border-primary inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold shadow-xs transition-colors"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                {t("post_view_original")}
              </a>
            )}
          </div>

          {/* Plan A editorial header above cover image and prose card */}
          <header className="mb-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1">
                <h1 className="post-headline mb-3 text-2xl leading-tight font-extrabold tracking-tight text-[var(--color-text)] sm:text-3xl">
                  {post.title}
                </h1>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--color-text-secondary)] sm:text-sm">
                  {post.authorName && (
                    <>
                      <span className="font-medium text-[var(--color-text)]">
                        {post.authorName}
                      </span>
                      <span aria-hidden="true" className="opacity-50">
                        ·
                      </span>
                    </>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                    {formatDate(post.remoteCreatedAt)}
                  </span>
                  <span aria-hidden="true" className="opacity-50">
                    ·
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    {t("reading_time_min", { min: String(readingMinutes) })}
                  </span>
                </div>
              </div>

              {/* Original blog attribution card — only link validated http/https URLs */}
              {post.remoteBlog && safeRemoteSiteUrl && (
                <a
                  href={safeRemoteSiteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex shrink-0 items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 shadow-xs transition-colors hover:border-[var(--color-primary)]/50 sm:max-w-[220px]"
                  data-print-hide
                >
                  {post.remoteBlog.avatarUrl ? (
                    <img
                      src={post.remoteBlog.avatarUrl}
                      alt={post.remoteBlog.displayName ?? ""}
                      width={40}
                      height={40}
                      className="h-10 w-10 shrink-0 rounded-full object-cover"
                    />
                  ) : (
                    <DefaultAvatar size={40} />
                  )}
                  <div className="min-w-0">
                    {post.remoteBlog.blogTitle && (
                      <p className="truncate text-xs font-semibold text-[var(--color-text)]">
                        {post.remoteBlog.blogTitle}
                      </p>
                    )}
                    <p className="truncate text-xs text-[var(--color-text-secondary)]">
                      {post.remoteBlog.displayName ?? post.remoteBlog.siteUrl}
                    </p>
                    <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-[var(--color-primary)]">
                      <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                      {t("remote_post_visit_blog")}
                    </p>
                  </div>
                </a>
              )}
            </div>
          </header>

          {/* Cover image aligned cleanly inside the 768px reading rail */}
          {post.coverImage && (
            <div
              data-testid="remote-post-detail-cover"
              className="mb-6 overflow-hidden rounded-2xl border border-[var(--color-border)]/80 shadow-sm"
              style={{ aspectRatio: heroAspectRatio }}
            >
              <LazyImage
                src={post.coverImage}
                alt={post.title}
                className="h-full w-full"
                style={{ aspectRatio: heroAspectRatio, height: "100%" }}
                objectFit="cover"
                priority={true}
              />
            </div>
          )}

          {/* Mobile/tablet collapsible TOC above prose card */}
          <MobileTableOfContents items={tocItems} activeId={activeTocId} title={t("toc_title")} />

          <Card data-testid="remote-post-detail-body-card" className="rounded-2xl shadow-sm">
            <CardContent className="p-5 sm:p-9">
              <div
                className="prose dark:prose-invert md:prose-lg max-w-none"
                dangerouslySetInnerHTML={{ __html: sanitizedContent }}
              />
            </CardContent>
          </Card>

          <RemoteCommentList remotePostId={post.id} />
        </article>

        <TableOfContentsSidebar
          items={tocItems}
          activeId={activeTocId}
          title={t("toc_title")}
          commentsLabel={t("comment_title")}
          onScrollToComments={scrollToComments}
          scrollTopLabel={t("toc_scroll_top")}
        />
      </div>
    </div>
  );
}
