import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { PostCard } from "../PostCard";
import type { PostWithCategory } from "@zlog/shared";

const basePost: PostWithCategory = {
  id: "post-1",
  categoryId: "cat-1",
  title: "Sample Post Title",
  slug: "sample-post",
  content: "",
  readingTime: 4,
  excerpt: "Short excerpt",
  coverImage: null,
  coverImageWidth: null,
  coverImageHeight: null,
  status: "published",
  viewCount: 12,
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
  deletedAt: null,
  category: {
    id: "cat-1",
    name: "Tech",
    slug: "tech",
  },
  tags: [],
  commentCount: 2,
  likeCount: 5,
};

describe("PostCard", () => {
  it("renders server-computed readingTime even when content is omitted from list payload", () => {
    render(
      <MemoryRouter>
        <PostCard post={basePost} />
      </MemoryRouter>,
    );
    expect(screen.getByText("Sample Post Title")).toBeInTheDocument();
    expect(screen.getByText(/4/)).toBeInTheDocument();
  });

  it("blocks javascript: remoteUri links on federated cards", () => {
    render(
      <MemoryRouter>
        <PostCard
          post={{
            ...basePost,
            id: "remote-1",
            isRemote: true,
            remoteUri: "javascript:alert(1)",
            remoteBlog: {
              siteUrl: "javascript:alert(2)",
              displayName: "Evil",
              blogTitle: "Evil Blog",
              avatarUrl: null,
            },
          }}
        />
      </MemoryRouter>,
    );
    const links = screen.getAllByRole("link");
    for (const link of links) {
      expect(link.getAttribute("href")).not.toContain("javascript:");
    }
  });
});
