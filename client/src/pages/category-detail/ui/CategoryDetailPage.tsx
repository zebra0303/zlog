import { useEffect, useRef, useState } from "react";
import { sanitizeHtml } from "@/shared/lib/security/sanitize";
import { useParams, useSearchParams, useNavigate } from "react-router";
import { Rss, X, Tag, ArrowLeft, Search } from "lucide-react";
import { PostCard } from "@/entities/post/ui/PostCard";
import { SubscribeDialog } from "@/features/federation/ui/SubscribeDialog";
import { SEOHead } from "@/features/site-settings/ui/SEOHead";
import {
  Pagination,
  Skeleton,
  Card,
  CardContent,
  Badge,
  Button,
  Input,
  ZlogLogo,
} from "@/shared/ui";
import { api } from "@/shared/api/client";
import { parseMarkdown } from "@/shared/lib/markdown/parser";
import { useSiteSettingsStore } from "@/features/site-settings/model/store";
import { useI18n } from "@/shared/i18n";
import type { CategoryWithStats, PostWithCategory, PaginatedResponse } from "@zlog/shared";

// ============ Main Page ============
export default function CategoryDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const currentPage = Number(searchParams.get("page")) || 1;
  const currentTag = searchParams.get("tag") ?? "";
  const currentSearch = searchParams.get("search") ?? "";
  const [searchInput, setSearchInput] = useState(currentSearch);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [category, setCategory] = useState<CategoryWithStats | null>(null);
  const [posts, setPosts] = useState<PaginatedResponse<PostWithCategory> | null>(null);
  const [descHtml, setDescHtml] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [showSubscribe, setShowSubscribe] = useState(false);
  const navigate = useNavigate();
  const { lazy_load_images } = useSiteSettingsStore((s) => s.settings);
  const { t } = useI18n();

  useEffect(() => {
    if (!slug) return;
    const controller = new AbortController();
    const isAborted = () => controller.signal.aborted;
    // Clear previous category description before loading new slug
    setCategory(null);
    setDescHtml("");
    void api
      .get<CategoryWithStats>(`/categories/${slug}`)
      .then(async (c) => {
        if (isAborted()) return;
        setCategory(c);
        if (c.longDescription) {
          const parsed = await parseMarkdown(c.longDescription);
          if (!isAborted()) setDescHtml(parsed);
        }
      })
      .catch(() => {
        if (!isAborted()) setCategory(null);
      });
    return () => {
      controller.abort();
    };
  }, [slug]);

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    setIsLoading(true);
    const params = new URLSearchParams();
    params.set("category", slug);
    params.set("page", String(currentPage));
    if (currentTag) params.set("tag", currentTag);
    if (currentSearch) params.set("search", currentSearch);
    void api
      .get<PaginatedResponse<PostWithCategory>>(`/posts?${params.toString()}`)
      .then((d) => {
        if (cancelled) return;
        setPosts(d);
        setIsLoading(false);
      })
      .catch(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, currentPage, currentTag, currentSearch]);

  // Sync searchInput when URL search param changes externally
  useEffect(() => {
    setSearchInput(currentSearch);
  }, [currentSearch]);

  const updateSearch = (value: string) => {
    const ps = new URLSearchParams(searchParams);
    if (value) {
      ps.set("search", value);
    } else {
      ps.delete("search");
    }
    ps.set("page", "1");
    setSearchParams(ps);
  };

  const handleSearchChange = (value: string) => {
    setSearchInput(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      updateSearch(value);
    }, 300);
  };

  const clearSearch = () => {
    setSearchInput("");
    updateSearch("");
  };

  if (!category && !isLoading)
    return <p className="text-text-secondary py-20 text-center">{t("cat_not_found")}</p>;

  return (
    <div className="min-w-0 overflow-x-hidden">
      {category && (
        <>
          <SEOHead
            title={category.name}
            description={category.description ?? undefined}
            type="collectionpage"
            url={`${window.location.origin}/category/${category.slug}`}
          />
          <Card className="mb-6 rounded-2xl">
            <CardContent className="p-6 sm:p-8">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex-1">
                  <h1 className="post-headline text-text mb-2 text-2xl font-extrabold tracking-tight sm:text-3xl">
                    {category.name}
                  </h1>
                  {category.description && (
                    <p className="text-text-secondary mb-3.5 text-sm leading-relaxed sm:text-base">
                      {category.description}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Badge
                      variant="secondary"
                      className="bg-[var(--color-primary)]/10 text-[var(--color-primary)]"
                    >
                      {category.postCount.toLocaleString()} {t("cat_posts_count")}
                    </Badge>
                    <Badge variant="outline">
                      {category.followerCount.toLocaleString()} {t("cat_followers_count")}
                    </Badge>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <a
                    href={`/category/${category.slug}/rss.xml`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="border-border bg-surface text-text-secondary hover:border-primary hover:text-primary flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold shadow-xs transition-colors"
                    title="RSS Feed"
                  >
                    <Rss className="h-3.5 w-3.5" aria-hidden="true" />
                    RSS
                  </a>
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => {
                      setShowSubscribe(true);
                    }}
                  >
                    <Rss className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                    {t("cat_subscribe")}
                  </Button>
                </div>
              </div>
              {descHtml && (
                <div
                  className="prose dark:prose-invert mt-5 max-w-none border-t border-[var(--color-border)]/70 pt-4"
                  dangerouslySetInnerHTML={{ __html: sanitizeHtml(descHtml) }}
                />
              )}
            </CardContent>
          </Card>
        </>
      )}

      {/* Search — only shown when posts exist or search is active */}
      {(!isLoading && posts && posts.items.length > 0) || currentSearch ? (
        <div className="relative mb-6">
          <Search
            className="text-text-secondary pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2"
            aria-hidden="true"
          />
          <Input
            value={searchInput}
            onChange={(e) => {
              handleSearchChange(e.target.value);
            }}
            placeholder={t("home_search_placeholder")}
            aria-label={t("home_search_placeholder")}
            className="bg-surface rounded-xl py-2.5 pr-9 pl-10 shadow-xs"
          />
          {searchInput && (
            <button
              type="button"
              onClick={clearSearch}
              className="text-text-secondary hover:text-text absolute top-1/2 right-3 -translate-y-1/2 rounded-full p-0.5 transition-colors"
              aria-label={t("home_search_clear")}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      ) : null}

      {currentTag && (
        <div className="mb-5 flex items-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-primary)]/30 bg-[var(--color-primary)]/10 px-3 py-1 text-xs font-semibold text-[var(--color-primary)]">
            <Tag className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("home_tag_filter", { tag: currentTag })}</span>
            <button
              type="button"
              onClick={() => {
                const ps = new URLSearchParams(searchParams);
                ps.delete("tag");
                ps.set("page", "1");
                setSearchParams(ps);
              }}
              className="ml-0.5 rounded-full p-0.5 transition-colors hover:bg-[var(--color-primary)]/20"
              aria-label={t("home_tag_clear")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        </div>
      )}

      {isLoading ? (
        <div className="flex flex-col gap-6">
          {Array.from({ length: 3 }).map((_, i) => (
            <div
              key={i}
              className="border-border bg-surface overflow-hidden rounded-2xl border shadow-sm"
            >
              <Skeleton className="aspect-[2/1] w-full rounded-none" />
              <div className="p-5 sm:p-7">
                <Skeleton className="mb-3 h-5 w-24 rounded-full" />
                <Skeleton className="mb-2 h-6 w-3/4" />
                <Skeleton className="mb-4 h-4 w-5/6" />
              </div>
            </div>
          ))}
        </div>
      ) : posts && posts.items.length > 0 ? (
        <>
          {/* Align card vertical gap with HomePage for consistent editorial rhythm */}
          <div className="flex flex-col gap-6">
            {posts.items.map((p, index) => (
              <PostCard
                key={p.id}
                post={p}
                priority={lazy_load_images === "false" || index === 0}
                deferred={index >= 2}
              />
            ))}
          </div>
          <div className="mt-8">
            <Pagination
              currentPage={posts.page}
              totalPages={posts.totalPages}
              onPageChange={(p) => {
                const ps = new URLSearchParams(searchParams);
                ps.set("page", String(p));
                setSearchParams(ps);
              }}
              buttonClassName="cursor-pointer"
              activeButtonClassName="!bg-[var(--color-primary)] !text-white"
            />
          </div>
        </>
      ) : currentSearch ? (
        <div className="py-20 text-center">
          <p className="text-text-secondary text-lg">
            {t("home_no_search_results", { query: currentSearch })}
          </p>
          <button
            type="button"
            onClick={clearSearch}
            className="text-primary mt-3 text-sm hover:underline"
          >
            {t("home_search_clear")}
          </button>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4 py-16">
          {/* Empty state illustration */}
          <div className="relative mb-2 h-40 w-40 drop-shadow-lg md:h-52 md:w-52">
            <img
              src="/images/empty.webp"
              alt="Quzi mascot"
              className="h-full w-full rounded-2xl object-contain drop-shadow-md"
            />
            <div className="absolute -right-3 -bottom-3 rounded-full bg-[var(--color-surface)] p-1.5 shadow-md">
              <ZlogLogo size={28} />
            </div>
          </div>
          <p className="text-text-secondary text-lg font-medium">{t("cat_no_posts")}</p>
          <Button onClick={() => navigate(-1)} className="mt-2 fill-white stroke-white text-white">
            <ArrowLeft className="mr-2 h-4 w-4" />
            {t("home_go_back")}
          </Button>
        </div>
      )}

      {showSubscribe && category && (
        <SubscribeDialog
          category={category}
          onClose={() => {
            setShowSubscribe(false);
          }}
        />
      )}
    </div>
  );
}
