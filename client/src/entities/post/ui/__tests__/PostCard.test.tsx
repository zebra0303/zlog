import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { PostCard } from "@/entities/post/ui/PostCard";
import type { PostWithCategory } from "@zlog/shared";

// Minimal IntersectionObserver stub for LazyImage inside jsdom
class MockIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly scrollMargin = "";
  readonly thresholds = [];
  observe() {
    // noop
  }
  unobserve() {
    // noop
  }
  disconnect() {
    // noop
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

beforeEach(() => {
  globalThis.IntersectionObserver = MockIntersectionObserver;
});

function createPost(overrides: Partial<PostWithCategory> = {}): PostWithCategory {
  return {
    id: "post-1",
    slug: "future-ai-os",
    title: "AI-Native OS from First Principles",
    content: "Sample markdown content",
    excerpt: "Exploring fileless state streams and cognitive compilation.",
    coverImage: "/uploads/os-banner.webp",
    coverImageWidth: 1920,
    coverImageHeight: 823,
    status: "published",
    categoryId: "cat-1",
    viewCount: 42,
    likeCount: 5,
    commentCount: 3,
    readingTime: 5,
    createdAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
    deletedAt: null,
    category: {
      id: "cat-1",
      name: "Programming",
      slug: "programming",
    },
    tags: [
      { id: "tag-1", name: "AI", slug: "ai" },
      { id: "tag-2", name: "OS", slug: "os" },
    ],
    ...overrides,
  };
}

describe("PostCard", () => {
  it("renders server-computed readingTime even when content is omitted from list payload", () => {
    render(
      <MemoryRouter>
        <PostCard
          post={createPost({
            title: "Sample Post Title",
            content: "",
            readingTime: 4,
            viewCount: 12,
            coverImage: null,
            tags: [],
          })}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("Sample Post Title")).toBeInTheDocument();
    expect(screen.getByText(/4/)).toBeInTheDocument();
  });

  it("renders a semantic article card with stretched primary link and separate tag links", () => {
    render(
      <MemoryRouter>
        <PostCard post={createPost()} priority={true} />
      </MemoryRouter>,
    );

    const article = screen.getByRole("article");
    expect(article).toHaveClass("post-card");
    expect(article).not.toHaveClass("post-card-deferred");

    const titleLink = screen.getByRole("link", { name: "AI-Native OS from First Principles" });
    expect(titleLink).toHaveClass("post-card-link");
    expect(titleLink).toHaveAttribute("href", "/posts/future-ai-os");

    expect(screen.getByRole("link", { name: "#AI" })).toHaveAttribute("href", "/?tag=ai");
    expect(screen.getByRole("link", { name: "#OS" })).toHaveAttribute("href", "/?tag=os");
  });

  it("applies content-visibility deferral class only when deferred is true", () => {
    render(
      <MemoryRouter>
        <PostCard post={createPost()} deferred={true} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("article")).toHaveClass("post-card-deferred");
  });

  it("clamps extreme cover aspect ratios to keep visual rhythm without layout shift", () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <PostCard
          post={createPost({ coverImageWidth: 1080, coverImageHeight: 301 })}
          priority={true}
        />
      </MemoryRouter>,
    );

    // Ultra-wide 3.59:1 banner should be clamped to at most 3 / 1
    const coverWrapper = container.querySelector<HTMLElement>("[data-testid='post-card-cover']");
    expect(coverWrapper).not.toBeNull();
    expect(coverWrapper?.style.aspectRatio).toBe("3 / 1");

    // Portrait 800x1000 image should be clamped to at least 1.85 / 1
    rerender(
      <MemoryRouter>
        <PostCard
          post={createPost({ coverImageWidth: 800, coverImageHeight: 1000 })}
          priority={true}
        />
      </MemoryRouter>,
    );
    const portraitWrapper = container.querySelector<HTMLElement>("[data-testid='post-card-cover']");
    expect(portraitWrapper?.style.aspectRatio).toBe("1.85 / 1");
  });

  it("blocks javascript: remoteUri links on federated cards and handles missing optional fields", () => {
    render(
      <MemoryRouter>
        <PostCard
          post={{
            ...createPost({
              id: "remote-1",
              coverImage: null,
              excerpt: null,
              category: null,
              tags: [],
            }),
            isRemote: true,
            remoteUri: "javascript:alert(1)",
            remoteBlog: {
              siteUrl: "javascript:alert(2)",
              displayName: "Remote Author",
              blogTitle: "Remote Blog",
              avatarUrl: null,
            },
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Remote Author")).toBeInTheDocument();
    const links = screen.getAllByRole("link");
    for (const link of links) {
      expect(link.getAttribute("href")).not.toContain("javascript:");
    }
  });
});
