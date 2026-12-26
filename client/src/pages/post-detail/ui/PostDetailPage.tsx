import React, { useEffect, useState, useCallback, useMemo } from "react";
import { sanitizeHtml } from "@/shared/lib/security/sanitize";
import { useParams, Link, useLocation, useNavigate } from "react-router";
import {
  Calendar,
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
} from "@/shared/ui";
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
  // Reading progress bar state
  const [readingProgress, setReadingProgress] = useState(0);
  // TOC state
  const [tocItems, setTocItems] = useState<{ id: string; text: string; level: number }[]>([]);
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

  // Reading progress bar — tracks scroll position within article
  useEffect(() => {
    const article = document.querySelector("article");
    if (!article) return;
    let rafId = 0;
    const onScroll = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const rect = article.getBoundingClientRect();
        const total = rect.height - window.innerHeight;
        if (total <= 0) {
          setReadingProgress(100);
          return;
        }
        const progress = Math.min(100, Math.max(0, (-rect.top / total) * 100));
        setReadingProgress(progress);
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(rafId);
    };
  }, [htmlContent]);

  // Extract TOC from rendered HTML
  useEffect(() => {
    if (!htmlContent) return;
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlContent, "text/html");
    const headings = doc.querySelectorAll("h2, h3");
    const items: { id: string; text: string; level: number }[] = [];
    headings.forEach((h) => {
      const id = h.getAttribute("id");
      if (id) {
        items.push({ id, text: h.textContent, level: h.tagName === "H2" ? 2 : 3 });
      }
    });
    setTocItems(items);
  }, [htmlContent]);

  // IntersectionObserver for active TOC section
  useEffect(() => {
    if (tocItems.length === 0) return;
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
      <div className="flex flex-col gap-4">
        <Skeleton className="h-10 w-3/4" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  if (error || !post) {
    if (error === "Offline") {
      return <OfflineFallback />;
    }
    return <NotFoundFallback title={t("post_not_found")} message={error ?? undefined} />;
  }

  const postUrl = `${window.location.origin}/posts/${post.slug}`;

  return (
    <article className="min-w-0 overflow-x-hidden">
      {/* Reading progress bar */}
      <div
        className="fixed top-0 left-0 z-50 h-0.5 transition-[width] duration-150"
        style={{ width: `${readingProgress}%`, backgroundColor: "var(--color-primary)" }}
      />
      <SEOHead
        title={post.title}
        description={post.excerpt ?? undefined}
        type="article"
        url={`${window.location.origin}/posts/${post.slug}`}
        image={post.coverImage ?? undefined}
        publishedTime={post.createdAt}
        modifiedTime={post.updatedAt}
        tags={post.tags.map((tg) => tg.name)}
      />
      <div data-print-hide>
        <Button variant="ghost" size="sm" className="mb-4" asChild>
          <Link to={backTo}>
            <ArrowLeft className="mr-1 h-4 w-4" />
            {t("post_go_list")}
          </Link>
        </Button>
      </div>
      {post.coverImage && (
        <LazyImage
          src={post.coverImage}
          alt={post.title}
          className="mb-6 w-full rounded-xl"
          style={{
            aspectRatio:
              post.coverImageWidth && post.coverImageHeight
                ? `${post.coverImageWidth} / ${post.coverImageHeight}`
                : "16 / 9",
            height: "auto",
          }}
          objectFit="cover"
          priority={true}
        />
      )}
      <div className="mb-8">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {post.category && (
            <Link to={`/category/${post.category.slug}`}>
              <Badge variant="secondary">
                <Folder className="mr-1 h-3 w-3" />
                {post.category.name}
              </Badge>
            </Link>
          )}
          <div className="ml-auto flex items-center gap-2" data-print-hide>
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
              className="border-border text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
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
                className="border-border text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors"
              >
                <Share2 className="h-3.5 w-3.5" />
                {t("share_native")}
              </button>
            ) : (
              <>
                <a
                  href={`https://twitter.com/intent/tweet?url=${encodeURIComponent(postUrl)}&text=${encodeURIComponent(post.title)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Share on X (opens in new tab)"
                  className="border-border text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors"
                >
                  X
                </a>
                <a
                  href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(postUrl)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Share on Facebook (opens in new tab)"
                  className="border-border text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors"
                >
                  Facebook
                </a>
                <a
                  href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(postUrl)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Share on LinkedIn (opens in new tab)"
                  className="border-border text-text-secondary hover:border-primary hover:text-primary inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors"
                >
                  LinkedIn
                </a>
              </>
            )}
          </div>
        </div>
        <h1 className="mb-3 text-2xl font-bold text-[var(--color-text)] md:text-3xl">
          {post.title}
        </h1>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--color-text-secondary)]">
          <span className="flex items-center gap-1">
            <Calendar className="h-4 w-4" />
            {formatDate(post.createdAt)}
          </span>
          {new Date(post.updatedAt).getTime() - new Date(post.createdAt).getTime() > 60000 && (
            <span
              className="text-text-secondary flex items-center gap-1 text-xs"
              title={new Date(post.updatedAt).toLocaleString()}
            >
              ({t("post_updated")} {formatDate(post.updatedAt)})
            </span>
          )}
          <span className="flex items-center gap-1">
            <Eye className="h-4 w-4" />
            {post.viewCount.toLocaleString()}
          </span>
          {/* Estimated reading time */}
          <span className="flex items-center gap-1">
            {t("reading_time_min", { min: String(estimateReadingTime(post.content)) })}
          </span>
          {/* Comment count — click to scroll to comments section */}
          {localCommentCount > 0 && (
            <button
              type="button"
              onClick={() =>
                document.getElementById("comments")?.scrollIntoView({ behavior: "smooth" })
              }
              className="flex items-center gap-1 transition-colors hover:text-[var(--color-primary)]"
            >
              <MessageCircle className="h-4 w-4" />
              {localCommentCount.toLocaleString()}
            </button>
          )}
          {localLikeCount > 0 && (
            <span className="flex items-center gap-1">
              <Heart
                className={`h-4 w-4 ${isLiked ? "fill-[var(--color-highlight)] text-[var(--color-highlight)]" : ""}`}
              />
              {localLikeCount.toLocaleString()}
            </span>
          )}
          {post.tags.map((tag) => {
            const [backPath, backQuery] = backTo.split("?");
            const tagParams = new URLSearchParams(backQuery ?? "");
            tagParams.set("tag", tag.slug);
            tagParams.delete("page");
            return (
              <Link
                key={tag.id}
                to={`${backPath}?${tagParams.toString()}`}
                className="border-border text-text-secondary hover:border-primary hover:text-primary rounded-full border px-2.5 py-px text-xs font-medium transition-colors"
              >
                #{tag.name}
              </Link>
            );
          })}
        </div>
        {isAuthenticated && (
          <div className="mt-4 flex gap-2" data-print-hide>
            <Button variant="outline" size="sm" asChild>
              <Link to={`/write/${post.id}`} state={{ from: backTo }}>
                <Edit className="mr-1 h-4 w-4" />
                {t("post_edit")}
              </Link>
            </Button>
            <Button variant="destructive" size="sm" onClick={handleDelete}>
              <Trash2 className="mr-1 h-4 w-4" />
              {t("post_delete")}
            </Button>
          </div>
        )}
      </div>
      <Card>
        <CardContent className="p-8">
          <MarkdownContent html={sanitizedContent} />

          <div className="mt-8 flex justify-center border-t border-[var(--color-border)] pt-6">
            <button
              type="button"
              onClick={handleLike}
              disabled={isLikeSubmitting || isAuthenticated}
              aria-pressed={isLiked}
              aria-label={isLiked ? t("post_like_removed") : t("post_like_added")}
              title={isAuthenticated ? t("post_like_admin_forbidden") : ""}
              className={`group flex items-center gap-2 rounded-full border-2 px-4 py-1.5 transition-all ${
                isAuthenticated
                  ? "cursor-not-allowed border-[var(--color-border)] opacity-50"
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
                  : {}
              }
            >
              <Heart className={`h-5 w-5 transition-colors ${isLiked ? "fill-current" : ""}`} />
              <span className="text-sm font-bold">{localLikeCount.toLocaleString()}</span>
            </button>
          </div>
        </CardContent>
      </Card>
      {/* Prev/Next post navigation */}
      {(post.prevPost ?? post.nextPost) && (
        <div className="mt-6 grid grid-cols-2 gap-4">
          {post.prevPost ? (
            <Link
              to={`/posts/${post.prevPost.slug}`}
              className="group flex items-center gap-2 rounded-lg border border-[var(--color-border)] p-3 transition-colors hover:border-[var(--color-primary)]"
            >
              <ChevronLeft className="h-4 w-4 shrink-0 text-[var(--color-text-secondary)]" />
              <div className="min-w-0">
                <p className="text-xs text-[var(--color-text-secondary)]">{t("post_prev")}</p>
                <p className="truncate text-sm font-medium text-[var(--color-text)] group-hover:text-[var(--color-primary)]">
                  {post.prevPost.title}
                </p>
              </div>
            </Link>
          ) : (
            <div />
          )}
          {post.nextPost ? (
            <Link
              to={`/posts/${post.nextPost.slug}`}
              className="group flex items-center justify-end gap-2 rounded-lg border border-[var(--color-border)] p-3 text-right transition-colors hover:border-[var(--color-primary)]"
            >
              <div className="min-w-0">
                <p className="text-xs text-[var(--color-text-secondary)]">{t("post_next")}</p>
                <p className="truncate text-sm font-medium text-[var(--color-text)] group-hover:text-[var(--color-primary)]">
                  {post.nextPost.title}
                </p>
              </div>
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--color-text-secondary)]" />
            </Link>
          ) : (
            <div />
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
      {/* Desktop TOC sidebar */}
      {tocItems.length > 2 && (
        <nav
          className="fixed top-20 right-[max(1rem,calc((100vw-72rem)/2-14rem))] hidden max-h-[calc(100vh-6rem)] w-56 overflow-y-auto xl:block"
          aria-label="Table of contents"
        >
          <p className="mb-2 text-xs font-semibold text-[var(--color-text-secondary)] uppercase">
            {t("toc_title")}
          </p>
          <ul className="flex flex-col gap-0.5">
            {tocItems.map((item) => (
              <li key={item.id}>
                <a
                  href={`#${item.id}`}
                  className={`block truncate py-0.5 text-xs transition-colors ${item.level === 3 ? "pl-3" : ""} ${activeTocId === item.id ? "font-medium text-[var(--color-primary)]" : "text-[var(--color-text-secondary)] hover:text-[var(--color-text)]"}`}
                >
                  {item.text}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </article>
  );
}
