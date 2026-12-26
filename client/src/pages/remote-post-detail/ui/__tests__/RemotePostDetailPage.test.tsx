import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { HelmetProvider } from "react-helmet-async";
import RemotePostDetailPage from "../RemotePostDetailPage";
import { api } from "@/shared/api/client";

vi.mock("../RemoteCommentList", () => ({
  RemoteCommentList: () => <div data-testid="remote-comments" />,
}));

describe("RemotePostDetailPage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("blocks javascript: URLs on remoteUri and remoteBlog.siteUrl", async () => {
    vi.spyOn(api, "get").mockResolvedValue({
      id: "rp-1",
      remoteUri: "javascript:alert(1)",
      title: "Untrusted Remote Post",
      slug: "untrusted",
      content: "Safe body text",
      excerpt: "Safe excerpt",
      coverImage: null,
      coverImageWidth: null,
      coverImageHeight: null,
      remoteStatus: "published",
      authorName: "Author",
      remoteCreatedAt: "2026-12-20T00:00:00.000Z",
      remoteUpdatedAt: "2026-12-20T00:00:00.000Z",
      localCategoryId: "cat-1",
      remoteBlog: {
        siteUrl: "javascript:alert(2)",
        displayName: "Bad Blog",
        blogTitle: "Bad Blog",
        avatarUrl: null,
      },
    });

    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/remote-posts/rp-1"]}>
          <Routes>
            <Route path="/remote-posts/:id" element={<RemotePostDetailPage />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Untrusted Remote Post")).toBeInTheDocument();
    });

    const links = screen.getAllByRole("link");
    for (const link of links) {
      expect(link.getAttribute("href")).not.toContain("javascript:");
    }
  });
});
