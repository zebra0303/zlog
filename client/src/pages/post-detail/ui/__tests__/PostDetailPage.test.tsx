import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { HelmetProvider } from "react-helmet-async";
import PostDetailPage from "../PostDetailPage";
import { api } from "@/shared/api/client";

vi.mock("@/features/comment/ui/CommentSection", () => ({
  CommentSection: () => <div data-testid="comment-section" />,
}));

vi.mock("@/shared/lib/markdown/parser", () => ({
  parseMarkdown: vi.fn(() =>
    Promise.resolve('<h2 id="sec-1">Section 1</h2><h2 id="sec-2">Section 2</h2>'),
  ),
}));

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

describe("PostDetailPage (Plan A editorial layout)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    globalThis.IntersectionObserver = MockIntersectionObserver;
  });

  it("renders the article header above the cover image and body card with TOC", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      id: "post-1",
      slug: "editorial-post",
      title: "Editorial First Title",
      content: "## Section 1\n\n## Section 2",
      excerpt: "Excerpt text",
      coverImage: "/uploads/hero.webp",
      coverImageWidth: 1920,
      coverImageHeight: 823,
      status: "published",
      categoryId: "cat-1",
      viewCount: 15,
      likeCount: 3,
      commentCount: 1,
      readingTime: 4,
      isLikedByMe: false,
      createdAt: "2026-12-26T00:00:00.000Z",
      updatedAt: "2026-12-26T00:00:00.000Z",
      deletedAt: null,
      category: { id: "cat-1", name: "Programming", slug: "programming" },
      tags: [{ id: "t-1", name: "AI", slug: "ai" }],
      prevPost: null,
      nextPost: null,
    });

    const { container } = render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/posts/editorial-post"]}>
          <Routes>
            <Route path="/posts/:slug" element={<PostDetailPage />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: "Editorial First Title" }),
      ).toBeVisible();
    });

    const header = container.querySelector("article > header");
    const cover = container.querySelector("[data-testid='post-detail-cover']");
    const bodyCard = container.querySelector("[data-testid='post-detail-body-card']");

    expect(header).not.toBeNull();
    expect(cover).not.toBeNull();
    expect(bodyCard).not.toBeNull();
    if (!header || !cover || !bodyCard) {
      throw new Error("Expected Plan A editorial layout elements to render");
    }

    // Plan A order: header precedes cover image, and cover image precedes prose body card
    expect(header.compareDocumentPosition(cover) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(cover.compareDocumentPosition(bodyCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Article fills the wider desktop rail alongside the lg sticky TOC card without max-w-3xl cramping
    const article = container.querySelector("article");
    expect(article).not.toBeNull();
    expect(article).not.toHaveClass("max-w-3xl");

    // TOC renders for 2+ headings
    expect(screen.getAllByRole("link", { name: "Section 1" }).length).toBeGreaterThanOrEqual(1);
  });
});
