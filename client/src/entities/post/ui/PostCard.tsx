import { memo } from "react";
import { Link, useLocation } from "react-router";
import {
  Calendar,
  Clock,
  Eye,
  Folder,
  Globe,
  ExternalLink,
  MessageCircle,
  Heart,
} from "lucide-react";
import { Badge, LazyImage } from "@/shared/ui";
import { timeAgo } from "@/shared/lib/formatDate";
import { useI18n } from "@/shared/i18n";
import { estimateReadingTime } from "@/shared/lib/readingTime";
import type { PostWithCategory } from "@zlog/shared";

interface PostCardProps {
  post: PostWithCategory & {
    coverImageWidth?: number | null;
    coverImageHeight?: number | null;
    isRemote?: boolean;
    remoteUri?: string | null;
    remoteBlog?: {
      siteUrl: string;
      displayName: string | null;
      blogTitle: string | null;
      avatarUrl: string | null;
    } | null;
  };
  priority?: boolean;
  /** Apply CSS content-visibility: auto only on below-the-fold cards to preserve LCP */
  deferred?: boolean;
}

// Clamp extreme aspect ratios (portrait or 3.6:1 banners) to keep editorial rhythm with zero CLS
function getClampedAspectRatio(width?: number | null, height?: number | null): string {
  if (!width || !height || width <= 0 || height <= 0) {
    return "2 / 1";
  }
  const ratio = width / height;
  const clamped = Math.min(3, Math.max(1.85, ratio));
  return `${Number(clamped.toFixed(2))} / 1`;
}

// Memoized to prevent unnecessary re-renders in list views
export const PostCard = memo(function PostCard({
  post,
  priority = false,
  deferred = false,
}: PostCardProps) {
  const linkTo = post.isRemote ? `/remote-posts/${post.id}` : `/posts/${post.slug}`;
  const location = useLocation();
  const { t } = useI18n();

  const rawSourceUrl = post.isRemote ? (post.remoteUri ?? post.remoteBlog?.siteUrl ?? null) : null;
  // Validate protocol and parse safely to prevent render crashes or javascript: URLs
  let safeSourceUrl: string | null = null;
  let sourceHostname: string | null = null;
  if (rawSourceUrl) {
    try {
      const parsed = new URL(rawSourceUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        safeSourceUrl = parsed.href;
        sourceHostname = parsed.hostname;
      }
    } catch {
      safeSourceUrl = null;
    }
  }

  const aspectRatio = getClampedAspectRatio(post.coverImageWidth, post.coverImageHeight);
  const readingMinutes = post.readingTime ?? estimateReadingTime(post.content);

  return (
    // Semantic <article> card with card-level focus ring and elevated interactive descendants
    <article
      className={`post-card group relative overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text)] shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-[var(--color-primary)]/45 hover:shadow-lg ${
        deferred ? "post-card-deferred" : ""
      }`}
    >
      {/* Cover image frame with explicit clamped aspect ratio to prevent CLS */}
      {post.coverImage && (
        <div
          data-testid="post-card-cover"
          className="overflow-hidden border-b border-[var(--color-border)]/70"
          style={{ aspectRatio }}
        >
          <LazyImage
            src={post.coverImage}
            alt=""
            className="h-full w-full transition-transform duration-500 ease-out group-hover:scale-[1.03]"
            style={{ aspectRatio, height: "100%" }}
            objectFit="cover"
            priority={priority}
          />
        </div>
      )}

      <div className={post.coverImage ? "p-5 sm:px-7 sm:pt-6 sm:pb-7" : "p-5 sm:p-7"}>
        {/* Top editorial row: category/remote badges on left, reading time on right */}
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {post.category && (
              <Badge
                variant="secondary"
                className="bg-[var(--color-primary)]/10 text-[var(--color-primary)]"
              >
                <Folder className="mr-1 h-3 w-3" aria-hidden="true" />
                {post.category.name}
              </Badge>
            )}
            {post.isRemote && (
              <Badge
                variant="outline"
                className="border-[var(--color-primary-light)] text-[var(--color-primary)]"
              >
                <Globe className="mr-1 h-3 w-3" aria-hidden="true" />
                {post.remoteBlog?.displayName ?? t("post_external_blog")}
              </Badge>
            )}
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--color-text-secondary)]">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {t("reading_time_min", { min: String(readingMinutes) })}
          </span>
        </div>

        {/* Title with stretched link making the whole card clickable */}
        <h2 className="post-headline mb-2 line-clamp-2 text-lg leading-snug font-bold tracking-tight text-[var(--color-text)] transition-colors group-hover:text-[var(--color-primary)] sm:text-xl">
          <Link
            to={linkTo}
            state={{ from: location.pathname + location.search }}
            className="post-card-link after:absolute after:inset-0 after:z-0 focus-visible:outline-none"
          >
            {post.title}
          </Link>
        </h2>

        {post.excerpt && (
          <p className="mb-4 line-clamp-2 text-sm leading-relaxed text-[var(--color-text-secondary)]">
            {post.excerpt}
          </p>
        )}

        {/* Footer row separating metadata from interactive tag chips */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[var(--color-border)]/70 pt-3.5">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--color-text-secondary)]">
            <span className="inline-flex items-center gap-1">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              {timeAgo(post.createdAt)}
            </span>
            {!post.isRemote && (
              <>
                <span aria-hidden="true" className="opacity-50">
                  ·
                </span>
                <span className="inline-flex items-center gap-1">
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  {post.viewCount.toLocaleString()}
                </span>
              </>
            )}
            {!post.isRemote && post.commentCount > 0 && (
              <>
                <span aria-hidden="true" className="opacity-50">
                  ·
                </span>
                <span className="inline-flex items-center gap-1">
                  <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  {post.commentCount.toLocaleString()}
                </span>
              </>
            )}
            {!post.isRemote && post.likeCount > 0 && (
              <>
                <span aria-hidden="true" className="opacity-50">
                  ·
                </span>
                <span className="inline-flex items-center gap-1 font-medium text-[var(--color-highlight)]">
                  <Heart className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  {post.likeCount.toLocaleString()}
                </span>
              </>
            )}
          </div>

          {post.tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {post.tags.map((tag) => {
                const tagParams = new URLSearchParams(location.search);
                tagParams.set("tag", tag.slug);
                tagParams.delete("page");
                return (
                  <Link
                    key={tag.id}
                    to={`${location.pathname}?${tagParams.toString()}`}
                    className="rounded-full bg-[var(--color-muted)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-primary)]/10 hover:text-[var(--color-primary)]"
                  >
                    #{tag.name}
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Remote original post attribution link */}
      {post.isRemote && safeSourceUrl && sourceHostname && (
        <div className="border-t border-[var(--color-border)]/70 bg-[var(--color-muted)]/35 px-5 py-2.5 sm:px-7">
          <a
            href={safeSourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--color-primary)] hover:underline"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            {t("post_view_original")}
            <span className="max-w-[200px] truncate font-normal text-[var(--color-text-secondary)]">
              {sourceHostname}
            </span>
          </a>
        </div>
      )}
    </article>
  );
});
