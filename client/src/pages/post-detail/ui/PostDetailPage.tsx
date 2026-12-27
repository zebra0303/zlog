import React, { useEffect, useState, useCallback, useMemo } from "react";
import { sanitizeHtml } from "@/shared/lib/security/sanitize";
import { useParams, Link, useLocation, useNavigate } from "react-router";
import {
  Calendar,
  Clock,
  Eye,
  Folder,
  ArrowLeft,
  Edit,
  Trash2,
  Share2,
  Link2,
  Check,
  MessageCircle,
  Heart,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { getErrorMessage } from "@/shared/lib/getErrorMessage";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Skeleton,
  LazyImage,
  useToast,
  useConfirm,
  OfflineFallback,
  NotFoundFallback,
  ReadingProgressBar,
  TableOfContentsSidebar,
  MobileTableOfContents,
  extractTocItems,
} from "@/shared/ui";
import type { TocItem } from "@/shared/ui";
import { SEOHead } from "@/features/site-settings/ui/SEOHead";
import { useSiteSettingsStore } from "@/features/site-settings/model/store";
import { api, queryClient } from "@/shared/api/client";
import { queryKeys } from "@/shared/api/queryKeys";
import { formatDate } from "@/shared/lib/formatDate";
import { getVisitorId } from "@/shared/lib/visitorId";
import { parseMarkdown } from "@/shared/lib/markdown/parser";
import { useAuthStore } from "@/features/auth/model/store";
import { CommentSection } from "@/features/comment/ui/CommentSection";
import { useI18n } from "@/shared/i18n";
import { estimateReadingTime } from "@/shared/lib/readingTime";
import type { PostWithCategory } from "@zlog/shared";

const MarkdownContent = React.memo(({ html }: { html: string }) => (
  <div
    className="prose dark:prose-invert md:prose-lg max-w-none"
    dangerouslySetInnerHTML={{ __html: html }}
  />
));
MarkdownContent.displayName = "MarkdownContent";

// Extended post type with prev/next navigation from server
interface PostNav {
  id: string;
  title: string;
  slug: string;
}
type PostWithNav = PostWithCategory & {
  prevPost?: PostNav | null;
  nextPost?: PostNav | null;
};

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

export default function PostDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const location = useLocation();
  const backTo = (location.state as { from?: string } | null)?.from ?? "/";
  const { isAuthenticated } = useAuthStore();
  const commentMode = useSiteSettingsStore((s) => s.settings.comment_mode);
  const { t } = useI18n();
  const { showToast } = useToast();
  const { confirm } = useConfirm();
  const [post, setPost] = useState<PostWithNav | null>(null);
  const [localCommentCount, setLocalCommentCount] = useState(0);
  const [localLikeCount, setLocalLikeCount] = useState(0);
  const [isLiked, setIsLiked] = useState(false);
  const [htmlContent, setHtmlContent] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isLikeSubmitting, setIsLikeSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  // TOC state
  const [tocItems, setTocItems] = useState<TocItem[]>([]);
  const [activeTocId, setActiveTocId] = useState("");

  const sanitizedContent = useMemo(() => sanitizeHtml(htmlContent), [htmlContent]);

  const navigate = useNavigate();

  useEffect(() => {
    if (!slug) return;
    const controller = new AbortController();
    const isAborted = () => controller.signal.aborted;
    // Reset stale error and previous post state when navigating between slugs
    setError(null);
    setPost(null);
    setHtmlContent("");
    setIsLoading(true);
    const referrer = document.referrer;
    void api
      .get<PostWithNav>(
        `/posts/${slug}?visitorId=${getVisitorId()}`,
        referrer ? { "X-Referrer": referrer } : undefined,
      )
      .then(async (data) => {
        if (isAborted()) return;
        setPost(data);
        setLocalCommentCount(data.commentCount);
        setLocalLikeCount(data.likeCount);
        setIsLiked(!!data.isLikedByMe);
        const parsed = await parseMarkdown(data.content);
        if (isAborted()) return;
        setHtmlContent(parsed);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (isAborted()) return;
        setError(getErrorMessage(err, "Failed to load post"));
        setIsLoading(false);
      });
    return () => {
      controller.abort();
    };
    // Exclude i18n `t` so switching UI language does not re-fetch the post and inflate views
  }, [slug]);

  // Extract TOC headings from rendered HTML
  useEffect(() => {
    const items = extractTocItems(htmlContent);
    setTocItems(items);
    setActiveTocId(items[0]?.id ?? "");
  }, [htmlContent]);

  // IntersectionObserver for active TOC section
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

  const handleDelete = async () => {
    if (!post) return;
    const isConfirmed = await confirm(t("post_confirm_delete"));
    if (!isConfirmed) return;

    try {
      await api.delete(`/posts/${post.id}`);
      // Invalidate post list cache so HomePage shows fresh data
      void queryClient.invalidateQueries({ queryKey: queryKeys.posts.all });
      showToast(t("post_deleted_success"), "success");
      void navigate("/");
    } catch {
      showToast(t("post_delete_failed"), "error");
    }
  };

  const handleCommentCountChange = useCallback((delta: number) => {
    setLocalCommentCount((prev) => Math.max(0, prev + delta));
  }, []);

  const handleLike = async () => {
    if (!post || isLikeSubmitting) return;
    setIsLikeSubmitting(true);

    // Optimistic update
    const prevLiked = isLiked;
    setIsLiked(!prevLiked);
    setLocalLikeCount((prev) => (prevLiked ? prev - 1 : prev + 1));

    try {
      const res = await api.post<{ liked: boolean }>(`/posts/${post.id}/like`, {
        visitorId: getVisitorId(),
      });
      setIsLiked(res.liked);
      showToast(res.liked ? t("post_like_added") : t("post_like_removed"), "success");
    } catch {
      // Revert on error
      setIsLiked(prevLiked);
      setLocalLikeCount((prev) => (prevLiked ? prev + 1 : prev - 1));
      showToast(t("post_like_failed"), "error");
    } finally {
      setIsLikeSubmitting(false);
    }
  };

  if (isLoading)
    return (
      <div className="flex w-full items-start gap-8">
        <div className="min-w-0 flex-1 space-y-5">
          <Skeleton className="h-8 w-28 rounded-lg" />
          <div className="space-y-3">
            <Skeleton className="h-6 w-24 rounded-full" />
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
            <Skeleton className="h-4 w-4/5" />
          </div>
        </div>
      </div>
    );
  if (error || !post) {
    if (error === "Offline") {
      return <OfflineFallback />;
    }
    return <NotFoundFallback title={t("post_not_found")} message={error ?? undefined} />;
  }

  const postUrl = `${window.location.origin}/posts/${post.slug}`;
  const hasToc = tocItems.length >= 2;
  const heroAspectRatio = getHeroAspectRatio(post.coverImageWidth, post.coverImageHeight);
  const readingMinutes = post.readingTime ?? estimateReadingTime(post.content);
  const scrollToComments = () => {
    document.getElementById("comments")?.scrollIntoView({ behavior: "smooth" });
  };
  const tocCommentsLabel =
    localCommentCount > 0 ? `${t("comment_title")} ${localCommentCount}` : t("comment_title");

  return (
    <div className="w-full min-w-0">
      {/* Compositor-driven reading progress bar */}
      <ReadingProgressBar />
      <SEOHead
        title={post.title}
        description={post.excerpt ?? undefined}
        type="article"
        url={postUrl}
        image={post.coverImage ?? undefined}
        publishedTime={post.createdAt}
        modifiedTime={post.updatedAt}
        tags={post.tags.map((tg) => tg.name)}
      />

      {/* Full max-w-6xl two-column layout: wide reading rail (~830px) + lg card TOC (256px), or centered 4xl when no TOC */}
      <div className={hasToc ? "flex items-start gap-8" : ""}>
        <article className={hasToc ? "min-w-0 flex-1" : "mx-auto w-full max-w-4xl min-w-0"}>
          {/* Top utility bar: back navigation, share actions, and admin actions */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2" data-print-hide>
            <Button variant="ghost" size="sm" asChild>
              <Link to={backTo}>
                <ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" />
                {t("post_go_list")}
              </Link>
            </Button>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(postUrl).then(() => {
                    setCopied(true);
                    setTimeout(() => {
                      setCopied(false);
                    }, 2000);
                  });
                }}
                className="border-border bg-surface text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold shadow-xs transition-colors"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {copied ? t("share_copied") : t("share_copy_link")}
              </button>
              {typeof navigator.share === "function" ? (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.share({
                      title: post.title,
                      text: post.excerpt ?? post.title,
                      url: postUrl,
                    });
                  }}
                  className="border-border bg-surface text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold shadow-xs transition-colors"
                >
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("share_native")}
                </button>
              ) : (
                <>
                  <a
                    href={`https://twitter.com/intent/tweet?url=${encodeURIComponent(postUrl)}&text=${encodeURIComponent(post.title)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("share_on_x")}
                    className="border-border bg-surface text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-xs transition-colors"
                  >
                    X
                  </a>
                  <a
                    href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(postUrl)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("share_on_facebook")}
                    className="border-border bg-surface text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-xs transition-colors"
                  >
                    Facebook
                  </a>
                  <a
                    href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(postUrl)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("share_on_linkedin")}
                    className="border-border bg-surface text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold shadow-xs transition-colors"
                  >
                    LinkedIn
                  </a>
                </>
              )}
              {isAuthenticated && (
                <>
                  <Button variant="outline" size="sm" asChild>
                    <Link to={`/write/${post.id}`} state={{ from: backTo }}>
                      <Edit className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                      {t("post_edit")}
                    </Link>
                  </Button>
                  <Button variant="destructive" size="sm" onClick={handleDelete}>
                    <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                    {t("post_delete")}
                  </Button>
                </>
              )}
            </div>
          </div>

          {/* Plan A editorial header placed cleanly above cover image and body card */}
          <header className="mb-6">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              {post.category && (
                <Link to={`/category/${post.category.slug}`}>
                  <Badge
                    variant="secondary"
                    className="bg-[var(--color-primary)]/10 text-[var(--color-primary)] transition-colors hover:bg-[var(--color-primary)]/20"
                  >
                    <Folder className="mr-1 h-3 w-3" aria-hidden="true" />
                    {post.category.name}
                  </Badge>
                </Link>
              )}
              <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-text-secondary)]">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {t("reading_time_min", { min: String(readingMinutes) })}
              </span>
            </div>

            <h1 className="post-headline mb-3.5 text-2xl leading-tight font-extrabold tracking-tight text-[var(--color-text)] sm:text-3xl md:text-[2rem]">
              {post.title}
            </h1>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-[var(--color-text-secondary)] sm:text-sm">
              <span className="inline-flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                {formatDate(post.createdAt)}
              </span>
              {new Date(post.updatedAt).getTime() - new Date(post.createdAt).getTime() > 60000 && (
                <span
                  className="inline-flex items-center gap-1 text-xs"
                  title={new Date(post.updatedAt).toLocaleString()}
                >
                  ({t("post_updated")} {formatDate(post.updatedAt)})
                </span>
              )}
              <span aria-hidden="true" className="opacity-50">
                ·
              </span>
              <span className="inline-flex items-center gap-1">
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                {post.viewCount.toLocaleString()}
              </span>
              {localCommentCount > 0 && (
                <>
                  <span aria-hidden="true" className="opacity-50">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      document.getElementById("comments")?.scrollIntoView({
                        behavior: "smooth",
                      })
                    }
                    className="inline-flex items-center gap-1 transition-colors hover:text-[var(--color-primary)]"
                  >
                    <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    {localCommentCount.toLocaleString()}
                  </button>
                </>
              )}
              {localLikeCount > 0 && (
                <>
                  <span aria-hidden="true" className="opacity-50">
                    ·
                  </span>
                  {/* Use high-contrast --color-highlight token instead of translucent --color-accent */}
                  <span
                    className={`inline-flex items-center gap-1 ${isLiked ? "font-semibold text-[var(--color-highlight)]" : ""}`}
                  >
                    <Heart
                      className={`h-3.5 w-3.5 ${isLiked ? "fill-current" : ""}`}
                      aria-hidden="true"
                    />
                    {localLikeCount.toLocaleString()}
                  </span>
                </>
              )}
            </div>

            {post.tags.length > 0 && (
              <div className="mt-3.5 flex flex-wrap items-center gap-1.5">
                {post.tags.map((tag) => {
                  const [backPath, backQuery] = backTo.split("?");
                  const tagParams = new URLSearchParams(backQuery ?? "");
                  tagParams.set("tag", tag.slug);
                  tagParams.delete("page");
                  return (
                    <Link
                      key={tag.id}
                      to={`${backPath}?${tagParams.toString()}`}
                      className="rounded-full bg-[var(--color-muted)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-primary)]/10 hover:text-[var(--color-primary)]"
                    >
                      #{tag.name}
                    </Link>
                  );
                })}
              </div>
            )}
          </header>

          {/* Cover image aligned cleanly inside the 768px editorial reading column */}
          {post.coverImage && (
            <div
              data-testid="post-detail-cover"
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

          {/* Mobile/tablet collapsible TOC positioned above the prose card */}
          <MobileTableOfContents items={tocItems} activeId={activeTocId} title={t("toc_title")} />

          <Card data-testid="post-detail-body-card" className="rounded-2xl shadow-sm">
            <CardContent className="p-5 sm:p-9">
              <MarkdownContent html={sanitizedContent} />

              {/* High-contrast like reaction bar using --color-highlight */}
              <div
                className="mt-10 flex justify-center border-t border-[var(--color-border)]/80 pt-7"
                data-print-hide
              >
                <button
                  type="button"
                  onClick={handleLike}
                  disabled={isLikeSubmitting || isAuthenticated}
                  aria-pressed={isLiked}
                  aria-label={isLiked ? t("post_like_removed") : t("post_like_added")}
                  title={isAuthenticated ? t("post_like_admin_forbidden") : ""}
                  className={`group inline-flex items-center gap-2 rounded-full border-2 px-5 py-2 transition-all ${
                    isAuthenticated
                      ? "cursor-not-allowed border-[var(--color-border)] text-[var(--color-text-secondary)] opacity-50"
                      : isLiked
                        ? "border-[var(--color-highlight)] text-[var(--color-highlight)] shadow-sm active:scale-95"
                        : "border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:border-[var(--color-highlight)] hover:text-[var(--color-highlight)] active:scale-95"
                  }`}
                  style={
                    !isAuthenticated && isLiked
                      ? {
                          backgroundColor:
                            "color-mix(in srgb, var(--color-highlight), transparent 90%)",
                        }
                      : undefined
                  }
                >
                  <Heart
                    className={`h-5 w-5 transition-transform duration-200 group-hover:scale-110 ${isLiked ? "fill-current" : ""}`}
                    aria-hidden="true"
                  />
                  <span className="text-sm font-bold">{localLikeCount.toLocaleString()}</span>
                </button>
              </div>
            </CardContent>
          </Card>

          {/* Prev/Next post navigation cards */}
          {(post.prevPost ?? post.nextPost) && (
            <div className="mt-6 grid grid-cols-1 gap-3.5 sm:grid-cols-2" data-print-hide>
              {post.prevPost ? (
                <Link
                  to={`/posts/${post.prevPost.slug}`}
                  className="group flex items-center gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--color-primary)]/50 hover:shadow-md"
                >
                  <ChevronLeft
                    className="h-4 w-4 shrink-0 text-[var(--color-text-secondary)] transition-transform group-hover:-translate-x-0.5 group-hover:text-[var(--color-primary)]"
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[var(--color-text-secondary)]">
                      {t("post_prev")}
                    </p>
                    <p className="mt-0.5 truncate text-sm font-semibold text-[var(--color-text)] group-hover:text-[var(--color-primary)]">
                      {post.prevPost.title}
                    </p>
                  </div>
                </Link>
              ) : (
                <div className="hidden sm:block" />
              )}
              {post.nextPost ? (
                <Link
                  to={`/posts/${post.nextPost.slug}`}
                  className="group flex items-center justify-end gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 text-right shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--color-primary)]/50 hover:shadow-md"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[var(--color-text-secondary)]">
                      {t("post_next")}
                    </p>
                    <p className="mt-0.5 truncate text-sm font-semibold text-[var(--color-text)] group-hover:text-[var(--color-primary)]">
                      {post.nextPost.title}
                    </p>
                  </div>
                  <ChevronRight
                    className="h-4 w-4 shrink-0 text-[var(--color-text-secondary)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--color-primary)]"
                    aria-hidden="true"
                  />
                </Link>
              ) : (
                <div className="hidden sm:block" />
              )}
            </div>
          )}

          {/* CommentSection already owns id="comments"; avoid duplicate DOM IDs */}
          <div className="mt-8" data-print-hide>
            <CommentSection
              postId={post.id}
              commentMode={commentMode}
              isAdmin={isAuthenticated}
              onCountChange={handleCommentCountChange}
            />
          </div>
        </article>

        {/* Desktop sticky right-hand TOC card (lg+) with quick navigation actions */}
        <TableOfContentsSidebar
          items={tocItems}
          activeId={activeTocId}
          title={t("toc_title")}
          commentsLabel={tocCommentsLabel}
          onScrollToComments={scrollToComments}
          scrollTopLabel={t("toc_scroll_top")}
        />
      </div>
    </div>
  );
}
