import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import {
  extractTocItems,
  TableOfContentsSidebar,
  MobileTableOfContents,
} from "@/shared/ui/TableOfContents";

describe("TableOfContents", () => {
  it("extracts h2 and h3 headings with ids and ignores headings without ids", () => {
    const html = `
      <h1>Page Title</h1>
      <h2 id="intro">Introduction</h2>
      <p>Body text</p>
      <h3 id="details">Key Details</h3>
      <h2>No ID Heading</h2>
      <h2 id="summary">Summary</h2>
    `;

    expect(extractTocItems(html)).toEqual([
      { id: "intro", text: "Introduction", level: 2 },
      { id: "details", text: "Key Details", level: 3 },
      { id: "summary", text: "Summary", level: 2 },
    ]);
  });

  it("returns empty array for empty or heading-less HTML", () => {
    expect(extractTocItems("")).toEqual([]);
    expect(extractTocItems("<p>Just a paragraph</p>")).toEqual([]);
  });

  it("renders desktop sticky TOC card from lg breakpoint with quick actions and hides when fewer than 2 items", () => {
    const onScrollToComments = vi.fn();
    const scrollToSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);

    const { container, rerender } = render(
      <TableOfContentsSidebar
        items={[{ id: "only-one", text: "Only One", level: 2 }]}
        activeId="only-one"
        title="Contents"
      />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <TableOfContentsSidebar
        items={[
          { id: "intro", text: "Introduction", level: 2 },
          { id: "details", text: "Key Details", level: 3 },
        ]}
        activeId="details"
        title="Contents"
        commentsLabel="Comments"
        onScrollToComments={onScrollToComments}
        scrollTopLabel="Top"
      />,
    );

    const aside = container.querySelector("aside");
    expect(aside).not.toBeNull();
    expect(aside).toHaveClass("lg:block");

    const activeLink = screen.getByRole("link", { name: "Key Details" });
    expect(activeLink).toHaveAttribute("href", "#details");
    expect(activeLink).toHaveAttribute("aria-current", "location");
    expect(screen.getByRole("link", { name: "Introduction" })).not.toHaveAttribute("aria-current");

    fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    expect(onScrollToComments).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Top" }));
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
    scrollToSpy.mockRestore();
  });

  it("renders native collapsible details/summary mobile TOC hidden from lg breakpoint with item count", () => {
    const { container } = render(
      <MobileTableOfContents
        items={[
          { id: "intro", text: "Introduction", level: 2 },
          { id: "summary", text: "Summary", level: 2 },
        ]}
        activeId="intro"
        title="Contents"
      />,
    );

    const details = container.querySelector("details");
    expect(details).not.toBeNull();
    expect(details).toHaveClass("lg:hidden");
    expect(screen.getByText("Contents")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Summary" })).toHaveAttribute("href", "#summary");
  });
});
